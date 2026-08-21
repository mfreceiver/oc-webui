<script setup lang="ts">
/**
 * 聊天输入区（redesign §3.7 ChatComposer，自 MessageInput 迁移）：
 *  - 处理中状态条（RunningPill，§3.6 自 StatusSlot 移入）与 Agent / Model
 *    chip 同行：chips 居左、「运行中」居右，仅 running 时占行；
 *  - Agent / Model chip + 共享键盘弹出层；catalog 已在数据层过滤；
 *  - textarea 自动增高，max 3 行；Enter 发送 / Shift+Enter 换行；
 *  - v4.5.2：/command 自动补全建议面板（对照 ocdroid ComposerStateInputs
 *    匹配算法）——输入以 / 开头且无空格时在输入行上方渲染建议；↑↓ 移动
 *    高亮、Enter 选中回填（不发送）、Esc 关闭面板；选中回填 `/name `（尾随
 *    空格进入参数输入态，面板自然隐藏）；清单只来自服务端 catalog（不做
 *    本地命令合并）；rev-sgpt 门控修复：高亮索引随清单缩短 clamp 防越界、
 *    IME 组合期建议分支不接管（方向键/Esc 归输入法）、与 agent/model
 *    picker 弹层互斥单开；
 *  - Send / Stop 切换（streaming 时显示 Stop）；Stop 经 StopConfirmDialog
 *    确认后 emit abort（abortError 存在时跳过确认直接重试——语义自
 *    MessageInput 保留）；占位文本随 disabled/streaming 状态变化。
 *  - F6 受控组件：文本所有权在父级（modelValue），发送不自清空。
 */
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type { ProviderEntry } from '../../api/protocol'
import type { AgentEntry, CommandEntry } from '../../composables/useCatalogs'
import type { SelectedModel } from '../../composables/useModelCatalog'
import StopConfirmDialog from './StopConfirmDialog.vue'
import RunningPill from './RunningPill.vue'
import { IconCheck, IconExpandMore, IconMemory, IconSend, IconSmartToy, IconStop } from './icons'

const props = defineProps<{
  /** 受控草稿（F6：所有权在父级；缺省视为空串）。 */
  modelValue?: string
  /** 禁用输入与发送（如初始加载中/权威恢复中）。 */
  disabled?: boolean
  /** 流式进行中：显示 Stop 按钮、隐藏发送按钮。 */
  streaming?: boolean
  /** 处理中（busy 或流式）：chip 行右端渲染 RunningPill（§3.6 自 StatusSlot
   *  移入同行；仅处理中占位，空闲不占行，窄屏随行折行）。 */
  running?: boolean
  /** 子代理忙碌数量：不依赖当前会话是否同时运行。 */
  busyChildCount?: number
  /** 中止请求在途。 */
  aborting?: boolean
  /** 中止失败时允许直接重试，跳过确认对话框。 */
  abortError?: string
  /** 会话边界，用于清理旧会话的停止确认态。 */
  sessionId?: string
  /** 当前选中 agent 名（null/undefined = 未选）。 */
  agentName?: string | null
  /** agent catalog（弹出层数据源；已按会话目录加载）。 */
  agents?: AgentEntry[]
  /** catalog 加载中。 */
  agentsLoading?: boolean
  /** v4.5.2：command catalog（/command 补全建议数据源；已按会话目录加载）。 */
  commands?: CommandEntry[]
  /** 当前选中模型（null/undefined = provider 自动选择）。 */
  selectedModel?: SelectedModel | null
  /** 目录级 provider/model catalog。 */
  providers?: ProviderEntry[]
  /** model catalog 加载中。 */
  modelsLoading?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  send: [text: string]
  abort: []
  selectAgent: [name: string | null]
  selectModel: [model: SelectedModel | null]
}>()

/** 受控代理：textarea 的 v-model 直连父级草稿。 */
const text = computed({
  get: () => props.modelValue ?? '',
  set: (v: string) => emit('update:modelValue', v),
})

/** 空白输入不可发送（streaming 期允许排队发送，不在此门控）。 */
function canSend(): boolean {
  return !props.disabled && text.value.trim() !== ''
}

/** F6：受控——发送不清空（清空/恢复由父级所有权决定）。 */
function send(): void {
  if (!canSend()) return
  emit('send', text.value)
}

/* ---- Stop → StopConfirmDialog（确认后 abort；abortError 直发重试） ---- */
const confirming = ref(false)

function requestAbort(): void {
  if (props.aborting || (!props.streaming && !props.running) || props.disabled) return
  if (props.abortError?.trim()) {
    emit('abort')
    return
  }
  confirming.value = true
}

function closeConfirm(): void {
  confirming.value = false
}

watch(
  () => props.streaming,
  (streaming, previousStreaming) => {
    if (previousStreaming === true && streaming === false) closeConfirm()
  },
)
watch(
  () => props.abortError,
  (abortError, previousAbortError) => {
    if (abortError?.trim() && abortError !== previousAbortError) closeConfirm()
  },
)
watch(() => props.sessionId, closeConfirm)

/* ---- Agent / Model 共享弹出层键盘协议 ---- */
type PickerKind = 'agent' | 'model'
interface ModelOption extends SelectedModel {
  name: string
}

const openPicker = ref<PickerKind | null>(null)
const activeOptionIndex = ref(0)
const agentTriggerEl = ref<HTMLButtonElement | null>(null)
const modelTriggerEl = ref<HTMLButtonElement | null>(null)
const agentPanelEl = ref<HTMLDivElement | null>(null)
const modelPanelEl = ref<HTMLDivElement | null>(null)
// agent 已由 useCatalogs 按 allowlist 过滤；这里不重复解释 wire 字段。
const visibleAgents = computed(() => props.agents ?? [])
const modelOptions = computed<ModelOption[]>(() =>
  (props.providers ?? []).flatMap((provider) =>
    provider.models.map((model) => ({
      providerID: provider.id,
      modelID: model.id,
      name: model.name || model.id,
    })),
  ),
)
const agentOpen = computed(() => openPicker.value === 'agent')
const modelOpen = computed(() => openPicker.value === 'model')
const modelLabel = computed(() => {
  const selected = props.selectedModel
  return selected == null ? '默认' : `${selected.providerID}/${selected.modelID}`
})

function optionCount(kind: PickerKind): number {
  return 1 + (kind === 'agent' ? visibleAgents.value.length : modelOptions.value.length)
}

function selectedIndex(kind: PickerKind): number {
  if (kind === 'agent') {
    if (props.agentName == null) return 0
    const index = visibleAgents.value.findIndex((agent) => agent.name === props.agentName)
    return index < 0 ? 0 : index + 1
  }
  if (props.selectedModel == null) return 0
  const index = modelOptions.value.findIndex(
    (model) =>
      model.providerID === props.selectedModel?.providerID &&
      model.modelID === props.selectedModel?.modelID,
  )
  return index < 0 ? 0 : index + 1
}

function focusOption(kind: PickerKind): void {
  const panel = kind === 'agent' ? agentPanelEl.value : modelPanelEl.value
  panel
    ?.querySelector<HTMLButtonElement>(`[data-picker-index="${activeOptionIndex.value}"]`)
    ?.focus()
}

function open(kind: PickerKind, index = selectedIndex(kind)): void {
  if (props.disabled) return
  // 应修4 互斥：打开 picker 时关命令建议层（两个 listbox 单开）。
  resetCommandPanel()
  openPicker.value = kind
  activeOptionIndex.value = Math.min(Math.max(index, 0), optionCount(kind) - 1)
  void nextTick(() => focusOption(kind))
}

function closePicker(restoreFocus: boolean): void {
  const previous = openPicker.value
  openPicker.value = null
  if (!restoreFocus || previous === null) return
  void nextTick(() => {
    ;(previous === 'agent' ? agentTriggerEl.value : modelTriggerEl.value)?.focus()
  })
}

function togglePicker(kind: PickerKind): void {
  if (openPicker.value === kind) closePicker(false)
  else open(kind)
}

function onTriggerKeydown(kind: PickerKind, event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    open(kind)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    open(kind, optionCount(kind) - 1)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    togglePicker(kind)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closePicker(true)
  }
}

function pickAgent(name: string | null): void {
  emit('selectAgent', name)
  closePicker(true)
}

function pickModel(model: SelectedModel | null): void {
  emit('selectModel', model)
  closePicker(true)
}

function chooseActive(kind: PickerKind): void {
  const index = activeOptionIndex.value
  if (kind === 'agent') pickAgent(index === 0 ? null : (visibleAgents.value[index - 1]?.name ?? null))
  else {
    const model = modelOptions.value[index - 1]
    pickModel(
      index === 0 || model === undefined
        ? null
        : { providerID: model.providerID, modelID: model.modelID },
    )
  }
}

function onPanelKeydown(kind: PickerKind, event: KeyboardEvent): void {
  const count = optionCount(kind)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const delta = event.key === 'ArrowDown' ? 1 : -1
    activeOptionIndex.value = (activeOptionIndex.value + delta + count) % count
    focusOption(kind)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    activeOptionIndex.value = event.key === 'Home' ? 0 : count - 1
    focusOption(kind)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    chooseActive(kind)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    closePicker(true)
  } else if (event.key === 'Tab') {
    closePicker(false)
  }
}

watch(() => props.sessionId, () => closePicker(false))

/* ---- v4.5.2：/command 自动补全建议（对照 ocdroid ComposerStateInputs.kt） ---- */
/** 可见条数封顶（ocdroid 模式：长清单截断 + 计数提示）。 */
const COMMAND_SUGGESTION_CAP = 8

/** 用户已 Esc 关闭（仅对当前输入态生效——继续输入即重新出现）。 */
const commandPanelDismissed = ref(false)
/** 键盘高亮索引（焦点留在 textarea，roving 高亮而非 DOM focus）。 */
const activeCommandIndex = ref(0)

/**
 * 正在输入命令名的 token：输入以 / 开头且不含空格（含空格 = 已在输参数，
 * 面板隐藏）。token = 斜杠后、首个空格前的小写化文本（'/' 单字符 → ''，匹配
 * 全部）。非命令输入态为 null。
 */
const commandToken = computed<string | null>(() => {
  const value = text.value
  if (!value.startsWith('/') || value.includes(' ')) return null
  return value.slice(1).toLowerCase()
})

/** 前缀匹配 + 排除完全匹配（已输完整不再打扰，Enter 直接发送）。 */
const commandMatches = computed<CommandEntry[]>(() => {
  const token = commandToken.value
  if (token === null) return []
  return (props.commands ?? []).filter((command) => {
    const name = command.name.toLowerCase()
    return name.startsWith(token) && name !== token
  })
})

const visibleCommandMatches = computed(() => commandMatches.value.slice(0, COMMAND_SUGGESTION_CAP))
const suggestionsOpen = computed(
  () => !commandPanelDismissed.value && visibleCommandMatches.value.length > 0,
)

/** 输入变化 → 高亮复位 + Esc 关闭态解除（继续输入即重新出现）。 */
watch(commandToken, () => {
  commandPanelDismissed.value = false
  activeCommandIndex.value = 0
})

/**
 * 匹配清单缩短（catalog 刷新/落地后同 token 匹配骤减）→ 高亮索引 clamp
 * 防越界（rev-sgpt 门控 BLOCKER：索引 7 + 清单缩为 1 → Enter 取值越界）。
 * 空清单归零；watch 在渲染前触发，Enter 取值时索引恒有效。
 */
watch(visibleCommandMatches, (list) => {
  if (activeCommandIndex.value >= list.length) {
    activeCommandIndex.value = list.length === 0 ? 0 : list.length - 1
  }
})

/** 关闭命令建议层（互斥/sessionId 边界共用：dismiss 对当前输入态生效，
 *  继续输入即重新出现）。 */
function resetCommandPanel(): void {
  commandPanelDismissed.value = true
  activeCommandIndex.value = 0
}

/**
 * 应修4 互斥（rev-sgpt 门控）：命令建议层出现时关 agent/model picker——
 * 两个 listbox 同 z-index 叠放互相覆盖，任一时刻只单开一个。
 */
watch(suggestionsOpen, (open) => {
  if (open) closePicker(false)
})

/** 会话边界关层（对齐 agent picker；draft 通常随会话切换，状态不复用）。 */
watch(() => props.sessionId, () => {
  resetCommandPanel()
})

/** 选中回填 `/name `（尾随空格：进入参数输入态，含空格 → 面板自然隐藏）。 */
function chooseCommand(command: CommandEntry): void {
  commandPanelDismissed.value = false
  activeCommandIndex.value = 0
  emit('update:modelValue', `/${command.name} `)
  void nextTick(() => textareaEl.value?.focus())
}

/* ---- textarea 高度三态（ux-batch-d #7，v3 评审修正版） ---- */
const textareaEl = ref<HTMLTextAreaElement | null>(null)

/** 基准高度（单行）；> THRESHOLD 视为「内容已超高」并显示 toggle。 */
const BASE_HEIGHT = 36
const COLLAPSE_THRESHOLD = 84
const EXPANDED_CAP = 360
const AUTO_MIN = 120
const AUTO_VIEWPORT_RESERVE = 260

/**
 * heightMode：auto（缺省）=内容超基准自动长高，视口内 cap
 * min(360, max(120, viewport-260))，超出内滚；collapsed=用户折叠至 84px cap；
 * expanded=用户展开至 360px cap。text 清空复位 auto。
 */
const heightMode = ref<'auto' | 'collapsed' | 'expanded'>('auto')
const heightToggleVisible = ref(false)

function capFor(mode: 'auto' | 'collapsed' | 'expanded'): number {
  if (mode === 'collapsed') return COLLAPSE_THRESHOLD
  if (mode === 'expanded') return EXPANDED_CAP
  return Math.min(EXPANDED_CAP, Math.max(AUTO_MIN, window.innerHeight - AUTO_VIEWPORT_RESERVE))
}

function autogrow(): void {
  const el = textareaEl.value
  if (el === null) return
  el.style.height = 'auto'
  const cap = capFor(heightMode.value)
  const scrollHeight = el.scrollHeight
  el.style.height = `${Math.max(BASE_HEIGHT, Math.min(scrollHeight, cap))}px`
  // 内容超过 cap 时 textarea 自身内滚（否则隐藏滚动条避免双层滚动）。
  el.style.overflowY = scrollHeight > cap ? 'auto' : 'hidden'
  heightToggleVisible.value = scrollHeight > COLLAPSE_THRESHOLD
}

function toggleHeight(): void {
  heightMode.value = heightMode.value === 'collapsed' ? 'expanded' : 'collapsed'
  void nextTick(autogrow)
}

watch(text, (value) => {
  // 清空 → 复位 auto（36px 基准 + toggle 隐藏由 autogrow 自然得出）。
  if (value === '') heightMode.value = 'auto'
  void nextTick(autogrow)
})
watch(() => props.sessionId, () => {
  heightMode.value = 'auto'
  void nextTick(autogrow)
})
onScopeDispose(() => {
  // 无外部资源；显式占位（确认态/弹出层皆为本地 ref，随组件销毁）。
})

/**
 * 键盘协议（需求⑧）：裸 Enter 发送（空闲即时、streaming 排队）；
 * Shift+Enter 换行（默认行为）；Ctrl/Cmd+Enter 不再是发送键——纯忽略
 * （不拦截默认行为、不插入换行）；IME 组字中（isComposing）不发送。
 * v4.5.2：建议面板打开时 ↑↓ 移动高亮、Enter 选中回填（不发送）、Esc 只关
 * 面板不清输入；面板未开（无匹配/已输完整/已输参数）维持既有发送行为。
 * rev-sgpt 应修3：IME 组合期（isComposing）**整个建议分支不接管**——
 * 方向键归 IME 选候选、Esc 归关候选层（不 preventDefault、不导航）。
 */
function onKeydown(e: KeyboardEvent): void {
  if (suggestionsOpen.value && !e.isComposing) {
    const count = visibleCommandMatches.value.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const delta = e.key === 'ArrowDown' ? 1 : -1
      activeCommandIndex.value = (activeCommandIndex.value + delta + count) % count
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      commandPanelDismissed.value = true
      return
    }
    if (e.key === 'Enter') {
      if (e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey) return
      // 越界防御（正常路径由 visibleCommandMatches watch clamp 保证）：
      // 取不到条目时不动作（面板声称打开时不意外走发送路径）。
      const command = visibleCommandMatches.value[activeCommandIndex.value]
      if (command !== undefined) {
        e.preventDefault()
        chooseCommand(command)
      }
      return
    }
  }
  if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey) return
  e.preventDefault()
  send()
}

/** 占位文本随状态变化（§3.7）。 */
const placeholder = computed(() => {
  if (props.disabled) return '会话数据加载中…'
  if (props.streaming) return '生成中…Enter 发送将排队'
  return '输入消息，Enter 发送'
})
</script>

<template>
  <div class="composer" data-testid="message-input">
    <!-- Agent / Model chips 与处理中状态条同行：chips 居左常驻、「运行中」
         RunningPill 居右仅 running 时渲染（§3.6 自 StatusSlot 移入，空闲不
         占行）；chips 尺寸规格对齐 RunningPill（小号胶囊）；单开弹层共享
         键盘协议；窄屏整行 flex-wrap 折行。 -->
    <div
      class="composer__pickers"
      :class="{ 'composer__pickers--running': running || (busyChildCount ?? 0) > 0 }"
    >
      <div class="composer__chips">
      <div class="composer__picker">
      <button
        ref="agentTriggerEl"
        type="button"
        class="composer__picker-btn"
        data-testid="composer-agent-btn"
        :disabled="disabled"
        :aria-expanded="agentOpen"
        aria-haspopup="listbox"
        aria-controls="composer-agent-listbox"
        @click="togglePicker('agent')"
        @keydown="onTriggerKeydown('agent', $event)"
      >
        <IconSmartToy :size="14" />
        <span data-testid="composer-agent-label">{{ agentName ?? 'Agent' }}</span>
      </button>
      <div
        v-if="openPicker !== null"
        class="composer__picker-overlay"
        data-testid="composer-picker-overlay"
        @click="closePicker(false)"
      ></div>
      <div
        v-if="agentOpen"
        id="composer-agent-listbox"
        ref="agentPanelEl"
        class="composer__picker-panel"
        data-testid="composer-agent-panel"
        role="listbox"
        aria-label="Agent"
        @keydown="onPanelKeydown('agent', $event)"
      >
        <button
          type="button"
          class="composer__picker-option"
          :class="{ 'composer__picker-option--active': agentName == null }"
          data-testid="composer-agent-default"
          data-picker-index="0"
          role="option"
          :aria-selected="agentName == null"
          @focus="activeOptionIndex = 0"
          @click="pickAgent(null)"
        >
          默认（不指定）
        </button>
        <p v-if="agentsLoading" class="composer__picker-message">加载中…</p>
        <button
          v-for="(a, index) in visibleAgents"
          :key="a.name"
          type="button"
          class="composer__picker-option"
          :class="{ 'composer__picker-option--active': agentName === a.name }"
          :data-testid="`composer-agent-option-${a.name}`"
          :data-picker-index="index + 1"
          role="option"
          :aria-selected="agentName === a.name"
          @focus="activeOptionIndex = index + 1"
          @click="pickAgent(a.name)"
        >
          <span>{{ a.name }}</span><IconCheck v-if="agentName === a.name" :size="14" />
        </button>
        <p v-if="!agentsLoading && visibleAgents.length === 0" class="composer__picker-message">
          无可用 agent
        </p>
      </div>
      </div>

      <div class="composer__picker">
        <button
          ref="modelTriggerEl"
          type="button"
          class="composer__picker-btn"
          data-testid="composer-model-btn"
          :disabled="disabled"
          :aria-expanded="modelOpen"
          aria-haspopup="listbox"
          aria-controls="composer-model-listbox"
          @click="togglePicker('model')"
          @keydown="onTriggerKeydown('model', $event)"
        >
          <!-- Wave 3 F4：模型触发器前缀 Material `memory`（Outlined，顶栏组）。 -->
          <IconMemory :size="14" />
          <span data-testid="composer-model-label">{{ modelLabel }}</span>
        </button>
        <div
          v-if="modelOpen"
          id="composer-model-listbox"
          ref="modelPanelEl"
          class="composer__picker-panel composer__picker-panel--model"
          data-testid="composer-model-panel"
          role="listbox"
          aria-label="模型"
          @keydown="onPanelKeydown('model', $event)"
        >
          <button
            type="button"
            class="composer__picker-option"
            :class="{ 'composer__picker-option--active': selectedModel == null }"
            data-testid="composer-model-default"
            data-picker-index="0"
            role="option"
            :aria-selected="selectedModel == null"
            @focus="activeOptionIndex = 0"
            @click="pickModel(null)"
          >
            <span>默认（自动）</span><IconCheck v-if="selectedModel == null" :size="14" />
          </button>
          <template v-for="provider in providers ?? []" :key="provider.id">
            <p
              class="composer__picker-group"
              :data-testid="`composer-model-provider-${provider.id}`"
            >
              {{ provider.name || provider.id }}
            </p>
            <button
              v-for="model in provider.models"
              :key="`${provider.id}/${model.id}`"
              type="button"
              class="composer__picker-option"
              :class="{
                'composer__picker-option--active':
                  selectedModel?.providerID === provider.id && selectedModel?.modelID === model.id,
              }"
              :data-testid="`composer-model-option-${provider.id}-${model.id}`"
              :data-picker-index="modelOptions.findIndex((item) => item.providerID === provider.id && item.modelID === model.id) + 1"
              role="option"
              :aria-selected="selectedModel?.providerID === provider.id && selectedModel?.modelID === model.id"
              @focus="activeOptionIndex = modelOptions.findIndex((item) => item.providerID === provider.id && item.modelID === model.id) + 1"
              @click="pickModel({ providerID: provider.id, modelID: model.id })"
            >
              <span>{{ model.name || model.id }}</span>
              <IconCheck
                v-if="selectedModel?.providerID === provider.id && selectedModel?.modelID === model.id"
                :size="14"
              />
            </button>
          </template>
          <p v-if="modelsLoading" class="composer__picker-message">加载中…</p>
          <p v-else-if="modelOptions.length === 0" class="composer__picker-message">无可用模型</p>
        </div>
      </div>
      </div>
      <div
        v-if="(busyChildCount ?? 0) > 0"
        class="composer__subagents-pill"
        data-testid="subagents-pill"
        role="status"
      >
        <span class="composer__subagents-dot" aria-hidden="true"></span>
        subagent {{ busyChildCount }}
      </div>
      <!-- 运行组：RunningPill 与其停止按钮绑定为同一 inline 组（margin-left:auto
           居右），避免 space-between 三子元素把 pill 挤到中间。 -->
      <div v-if="running" class="composer__running">
        <RunningPill />
        <button
          type="button"
          class="composer__running-stop"
          data-testid="running-pill-abort"
          :disabled="disabled || aborting || !running"
          aria-label="停止生成"
          title="停止生成"
          @click="requestAbort"
        >
          <IconStop :size="14" />
        </button>
      </div>
    </div>

    <div class="composer__row">
      <!-- v4.5.2：命令建议面板——渲染在输入行上方（视觉/结构对齐 agent/model
           picker 弹层）；listbox 语义 + roving 高亮（↑↓ 移动 aria-selected，
           焦点留在 textarea）；点击条目回填 `/name `（@mousedown.prevent 保住
           textarea 焦点，光标随受控回填落于末尾）。 -->
      <div
        v-if="suggestionsOpen"
        class="composer__picker-panel composer__commands"
        data-testid="composer-command-suggestions"
        role="listbox"
        aria-label="命令建议"
      >
        <button
          v-for="(command, index) in visibleCommandMatches"
          :key="command.name"
          type="button"
          class="composer__picker-option"
          :class="{ 'composer__picker-option--active': index === activeCommandIndex }"
          data-testid="composer-command-item"
          role="option"
          :aria-selected="index === activeCommandIndex"
          @mousedown.prevent
          @click="chooseCommand(command)"
        >
          <span class="composer__commands-name">/{{ command.name }}</span>
          <span v-if="command.description" class="composer__commands-desc">
            {{ command.description }}
          </span>
        </button>
        <p
          v-if="commandMatches.length > visibleCommandMatches.length"
          class="composer__picker-message"
          data-testid="composer-command-count"
        >
          共 {{ commandMatches.length }} 条，仅显示前 {{ visibleCommandMatches.length }} 条
        </p>
      </div>
      <!-- 焦点稳定性（UI 修复）：textarea 不绑 disabled——持有焦点的元素一旦
           变 disabled，浏览器会强制把焦点丢给 body（HTML 规范行为；jsdom 不
           模拟，仅真实浏览器可见）。authority 在途（refreshing/recovering——
           新消息 digest 权威刷新的常态）只禁发送/chip 切换（canSend/open 守
           卫），不得锁输入：草稿是纯本地状态，刷新不碰它；loading 态下本组
           件经 ChatView v-if 整体不在 DOM，故输入框恒不禁用。 -->
      <textarea
        ref="textareaEl"
        v-model="text"
        class="composer__textarea"
        data-testid="message-input-text"
        rows="1"
        :placeholder="placeholder"
        @keydown="onKeydown"
      ></textarea>
      <!-- T8（ux-batch-d #7）：高度 toggle——仅内容超高（scrollHeight>84）时显示。 -->
      <button
        v-if="heightToggleVisible"
        type="button"
        class="composer__height-toggle"
        data-testid="composer-height-toggle"
        :aria-expanded="heightMode === 'expanded' ? 'true' : 'false'"
        :aria-label="heightMode === 'collapsed' ? '展开输入框' : '折叠输入框'"
        :title="heightMode === 'collapsed' ? '展开输入框' : '折叠输入框'"
        @click="toggleHeight"
      >
        <IconExpandMore :size="16" :class="{ 'composer__height-toggle--up': heightMode !== 'collapsed' }" />
      </button>
      <!-- streaming：Stop 与 Send 并存（Send 排队发送，恒居最右）。 -->
      <button
        v-if="streaming"
        type="button"
        class="composer__btn composer__btn--stop"
        data-testid="message-input-abort"
        :disabled="disabled || aborting"
        aria-label="停止生成"
        @click="requestAbort"
      >
        <IconStop :size="16" />
      </button>
      <button
        type="button"
        class="composer__btn composer__btn--send"
        data-testid="message-input-send"
        :disabled="!canSend()"
        aria-label="发送"
        @click="send"
      >
        <IconSend :size="16" />
      </button>
    </div>

    <StopConfirmDialog
      :open="confirming"
      :aborting="aborting"
      @confirm="closeConfirm(); emit('abort')"
      @cancel="closeConfirm"
    />
  </div>
</template>

<style scoped>
.composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4) var(--sp-3);
}

/* Agent / Model chips 常驻左侧；处理中「运行中」RunningPill 居右（同一行） */
.composer__pickers {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  align-self: flex-start;
  max-width: 100%;
  flex-wrap: wrap; /* 窄屏：chips 与「运行中」允许折行 */
}

/* 处理中：行撑满宽度，左 chips、右「运行中」分列。 */
.composer__pickers--running {
  align-self: stretch;
  justify-content: space-between;
}

/* 运行组：pill 与停止按钮绑定为整体，居右；窄屏折行时整组一起换行。 */
.composer__running {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  margin-left: auto;
}

/* 与 RunningPill 共享相同的尺寸、底色、阴影与动效语言。独立出现时贴右；
 * 与 RunningPill 共存时两者保持相邻。 */
.composer__subagents-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  margin-left: auto;
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface);
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  box-shadow: var(--elev-1);
}

.composer__subagents-pill + .composer__running {
  margin-left: 0;
}

.composer__subagents-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--state-success-fg);
  animation: composer-subagents-pulse 1.2s ease-in-out infinite;
}

@keyframes composer-subagents-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

/* 运行时间旁的停止入口复用输入行 Stop 的确认链；仅活跃流可操作。 */
.composer__running-stop {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-pill);
  background: var(--error);
  color: var(--on-error);
}

.composer__running-stop:not(:disabled):hover {
  filter: brightness(1.08);
}

.composer__running-stop:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.composer__chips {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  flex-wrap: wrap;
}

.composer__picker {
  position: relative;
}

/*
 * chip 尺寸规格对齐 RunningPill（用户要求两者样式/大小一致）：同字号
 * （--fs-small）、同 padding（--sp-1 × --sp-3）、同圆角（--r-pill）、
 * 同底色（--surface-c-high）与 --elev-1 投影；仅保留可点击的 hover 反馈，
 * 交互与键盘协议不受影响。
 */
.composer__picker-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface);
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  box-shadow: var(--elev-1);
}

.composer__picker-btn:not(:disabled):hover {
  background: var(--surface-c-highest);
}

.composer__picker-btn:focus-visible {
  box-shadow: var(--elev-1), 0 0 0 2px var(--focus-ring-color);
}

.composer__picker-overlay {
  position: fixed;
  inset: 0;
  z-index: 40;
}

.composer__picker-panel {
  position: absolute;
  bottom: calc(100% + var(--sp-1));
  left: 0;
  z-index: 41;
  min-width: 200px;
  max-width: min(360px, calc(100vw - 32px));
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: var(--sp-1);
  background: var(--surface-c-high);
  border-radius: var(--r-lg);
  box-shadow: var(--elev-2);
}

.composer__picker-panel--model {
  min-width: 260px;
}

.composer__picker-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  width: 100%;
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface);
  text-align: left;
  border-radius: var(--r-md);
}

.composer__picker-option:hover,
.composer__picker-option:focus-visible {
  background: var(--surface-c-highest);
}

.composer__picker-option--active {
  color: var(--primary);
  font-weight: 600;
}

.composer__picker-message,
.composer__picker-group {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.composer__picker-group {
  padding-bottom: var(--sp-1);
  color: var(--primary);
  font-weight: 600;
}

/* 输入行（命令建议面板的定位锚：面板 absolute 于行上方） */
.composer__row {
  position: relative;
  display: flex;
  align-items: flex-end;
  gap: var(--sp-2);
  background: var(--surface-c);
  border-radius: var(--r-lg);
  padding: var(--sp-2);
}

/* v4.5.2：命令建议面板——视觉复用 picker 弹层，锚定输入行上方。 */
.composer__commands {
  min-width: 260px;
}

.composer__commands-name {
  flex: none;
  font-weight: 600;
}

.composer__commands-desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
}

/* 焦点态：背景升档 + focus-ring（批次 A3 §四.1） */
.composer__row:focus-within {
  background: var(--surface-c-high);
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}

/* 输入行的父环是唯一焦点指示；避免 textarea / send / stop 叠加全局焦点阴影。
   picker 与其他独立控件仍使用各自的可见焦点态。 */
.composer__row .composer__textarea:focus-visible,
.composer__row .composer__btn:focus-visible {
  box-shadow: none;
}

.composer__textarea {
  flex: 1;
  min-height: 36px;
  padding: 9px var(--sp-3);
  font-size: var(--fs-body);
  color: var(--on-surface);
  background: transparent;
  border: none;
  outline: none;
  resize: none;
  line-height: 1.45;
}

.composer__textarea::placeholder {
  color: var(--on-surface-variant);
}

/* T8（ux-batch-d #7）：高度 toggle（折叠/展开输入框）。 */
.composer__height-toggle {
  flex: none;
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin-bottom: 4px;
  border: 0;
  border-radius: var(--r-sm);
  color: var(--on-surface-variant);
  background: transparent;
  cursor: pointer;
}

.composer__height-toggle:hover,
.composer__height-toggle:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.composer__height-toggle--up {
  transform: rotate(180deg);
}

/* Send / Stop 圆形按钮 */
.composer__btn {
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-pill);
  flex: none;
}

.composer__btn--send {
  background: var(--primary);
  color: var(--on-primary);
}

.composer__btn--send:not(:disabled):hover {
  filter: brightness(1.08);
}

.composer__btn--send:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.composer__btn--stop {
  background: var(--error);
  color: var(--on-primary);
}

.composer__btn--stop:not(:disabled):hover {
  filter: brightness(1.08);
}

.composer__btn--stop:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>

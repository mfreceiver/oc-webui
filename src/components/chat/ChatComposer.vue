<script setup lang="ts">
/**
 * 聊天输入区（redesign §3.7 ChatComposer，自 MessageInput 迁移）：
 *  - 处理中状态条（RunningPill，§3.6 自 StatusSlot 移入）与 Agent / Model
 *    chip 同行：chips 居左、「运行中」居右，仅 running 时占行；
 *  - Agent / Model chip + 共享键盘弹出层；catalog 已在数据层过滤；
 *  - textarea 自动增高，max 3 行；Enter 发送 / Shift+Enter 换行；
 *  - Send / Stop 切换（streaming 时显示 Stop）；Stop 经 StopConfirmDialog
 *    确认后 emit abort（abortError 存在时跳过确认直接重试——语义自
 *    MessageInput 保留）；占位文本随 disabled/streaming 状态变化。
 *  - F6 受控组件：文本所有权在父级（modelValue），发送不自清空。
 */
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type { ProviderEntry } from '../../api/protocol'
import type { AgentEntry } from '../../composables/useCatalogs'
import type { SelectedModel } from '../../composables/useModelCatalog'
import StopConfirmDialog from './StopConfirmDialog.vue'
import RunningPill from './RunningPill.vue'
import { IconCheck, IconMemory, IconSend, IconSmartToy, IconStop } from './icons'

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
  if (props.aborting || !props.streaming || props.disabled) return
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

/* ---- textarea 自动增高（max 3 行） ---- */
const textareaEl = ref<HTMLTextAreaElement | null>(null)

function autogrow(): void {
  const el = textareaEl.value
  if (el === null) return
  el.style.height = 'auto'
  // 3 行上限：line-height × 3 + 上下 padding（getComputedStyle，happy-dom 兜底）。
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  const lineHeight = style ? Number.parseFloat(style.lineHeight) || 22 : 22
  const padY = style
    ? (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
    : 18
  const maxHeight = lineHeight * 3 + padY
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
}

watch(text, () => {
  void nextTick(autogrow)
})
watch(() => props.sessionId, () => {
  void nextTick(autogrow)
})
onScopeDispose(() => {
  // 无外部资源；显式占位（确认态/弹出层皆为本地 ref，随组件销毁）。
})

/**
 * 键盘协议（需求⑧）：裸 Enter 发送（空闲即时、streaming 排队）；
 * Shift+Enter 换行（默认行为）；Ctrl/Cmd+Enter 不再是发送键——纯忽略
 * （不拦截默认行为、不插入换行）；IME 组字中（isComposing）不发送。
 */
function onKeydown(e: KeyboardEvent): void {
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
      :class="{ 'composer__pickers--running': running }"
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
      <RunningPill v-if="running" />
    </div>

    <div class="composer__row">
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
  gap: var(--sp-1);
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

/* 输入行 */
.composer__row {
  display: flex;
  align-items: flex-end;
  gap: var(--sp-2);
  background: var(--surface-c);
  border-radius: var(--r-lg);
  padding: var(--sp-2);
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

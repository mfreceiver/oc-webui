<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCatalogs, useModelCatalog } from '../../../composables/useResourceQueries'
import ConfirmDialog from '../../../ui/overlays/ConfirmDialog.vue'
import MenuItem from '../../../ui/overlays/MenuItem.vue'
import MenuRoot from '../../../ui/overlays/MenuRoot.vue'
import { CHAT_SESSION_CONTROLLER } from '../controllers/useChatSessionController'
import type { ComposerModelSelection } from './useComposerPreferences'

const props = defineProps<{
  mutation: 'idle' | 'sending' | 'reverting' | 'forking' | 'aborting'
  agentName: string | null
  selectedModel: ComposerModelSelection | null
}>()
const emit = defineEmits<{
  submit: []
  abort: []
  'select-agent': [agent: string | null]
  'select-model': [model: ComposerModelSelection | null]
}>()
const model = defineModel<string>({ required: true })
const catalogs = useCatalogs()
const modelCatalog = useModelCatalog()
const agentOpen = ref(false)
const modelOpen = ref(false)
const commandOpen = ref(false)
const commandIndex = ref(0)
const commandMenuEl = ref<HTMLDivElement | null>(null)
const textareaEl = ref<HTMLTextAreaElement | null>(null)
// ChatSessionView provide 的会话控制器：busy 指示（子代理计数/自身运行）数据源。
// 未注入（单测/独立挂载）时回退为「无 busy」，行为与旧调用方完全一致。
const session = inject(CHAT_SESSION_CONTROLLER, null)

const selfBusy = computed(() => session?.selfBusy.value === true)
const busyChildCount = computed(() => session?.busyChildCount.value ?? 0)
const subagentBusy = computed(() => busyChildCount.value > 0)
const confirming = ref(false)

const busy = computed(() => props.mutation !== 'idle' || selfBusy.value)
// 发送钮与停止钮互斥：自身 busy 时停止取代发送；idle root + busy children 时并列（可继续输入、也可强制中止）。
const showSend = computed(() => props.mutation !== 'aborting')
const showStop = computed(() =>
  props.mutation !== 'aborting' && (props.mutation !== 'idle' || selfBusy.value || subagentBusy.value))
const commandQuery = computed(() => /^\/([^\s]*)$/.exec(model.value)?.[1]?.toLowerCase() ?? null)
const commandMatches = computed(() => commandQuery.value === null ? [] : catalogs.commands.value
  .filter((command) => command.name.toLowerCase().includes(commandQuery.value ?? ''))
  .slice(0, 8))
const selectedModelLabel = computed(() => {
  if (props.selectedModel === null) return 'Model'
  const provider = modelCatalog.providers.value.find((candidate) => candidate.id === props.selectedModel?.providerID)
  return provider?.models.find((candidate) => candidate.id === props.selectedModel?.modelID)?.name ?? props.selectedModel.modelID
})
const sessionModelFallback = computed(() => {
  const sel = props.selectedModel
  if (sel === null) return null
  const inCatalog = modelCatalog.providers.value.some(
    (p) => p.id === sel.providerID && p.models.some((m) => m.id === sel.modelID),
  )
  return inCatalog ? null : sel
})

const highlightedCommand = computed(() => commandMatches.value[commandIndex.value] ?? null)

watch([commandQuery, commandMatches], ([query, matches]) => {
  commandOpen.value = query !== null && matches.length > 0
}, { immediate: true })
// 过滤结果变化时高亮回到首项（对齐旧版 MenuRoot 的 focusFirst 语义，但不抢 textarea 焦点）
watch(commandMatches, () => { commandIndex.value = 0 })
// 高亮越出菜单可视区时跟随滚动
watch(commandIndex, async () => {
  await nextTick()
  const highlighted = highlightedCommand.value
  if (highlighted === null) return
  const item = commandMenuEl.value?.querySelector<HTMLElement>(`[data-testid="command-option-${highlighted.name}"]`) ?? null
  if (item !== null && typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'nearest' })
})

function onDocPointerdown(event: PointerEvent): void {
  if (!commandOpen.value) return
  const target = event.target
  if (!(target instanceof Node)) return
  const menu = commandMenuEl.value
  const field = textareaEl.value
  if ((menu !== null && menu.contains(target)) || (field !== null && field.contains(target))) return
  commandOpen.value = false
}

onMounted(() => {
  void catalogs.load(); void modelCatalog.ensure()
  document.addEventListener('pointerdown', onDocPointerdown, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerdown, true)
})

function chooseCommand(name: string): void {
  model.value = `/${name} `
  commandOpen.value = false
  commandIndex.value = 0
}
function submit(): void {
  // busy 不拦截：prompt 由服务端排队到下一 turn 自动消费（对齐 ocdroid/原版 opencode）
  if (model.value.trim() === '') return
  emit('submit')
}
/** 停止（强制中止）一律经确认弹窗：子代理运行时将中止当前会话及运行中的子任务。 */
function requestAbort(): void {
  if (props.mutation === 'aborting') return
  confirming.value = true
}
// abort 已在途（mutation 进入 aborting）时收敛确认弹窗，避免残留。
watch(() => props.mutation, (value) => {
  if (value === 'aborting') confirming.value = false
})

function onTextareaKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    commandOpen.value = false
    return
  }
  const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
  // 命令面板开启时：Arrow 循环移动高亮、Enter 激活高亮项（不提交）
  if (commandOpen.value && highlightedCommand.value !== null && plain) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const count = commandMatches.value.length
      commandIndex.value = event.key === 'ArrowDown'
        ? (commandIndex.value + 1) % count
        : (commandIndex.value - 1 + count) % count
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      chooseCommand(highlightedCommand.value.name)
      return
    }
  }
  if (event.key !== 'Enter' || !plain) return
  event.preventDefault()
  submit()
}
</script>

<template>
  <form class="composer" :class="{ 'composer--busy': mutation !== 'idle' || selfBusy || subagentBusy }" @submit.prevent="submit">
    <div class="composer__meta">
      <MenuRoot :open="agentOpen" @update:open="agentOpen = $event">
        <template #trigger>
          <button
            type="button"
            class="composer__selector"
            :class="{ 'composer__selector--open': agentOpen, 'composer__selector--active': agentName !== null }"
            data-testid="agent-trigger"
            :aria-expanded="agentOpen"
            :title="agentName || '默认 Agent'"
            @click="agentOpen = !agentOpen"
          >
            <svg class="composer__selector-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z" />
            </svg>
            <span class="composer__selector-label">{{ agentName || 'Agent' }}</span>
            <svg class="composer__selector-chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
            </svg>
          </button>
        </template>
        <MenuItem v-if="agentName === null" data-testid="agent-option-default" @select="emit('select-agent', null); agentOpen = false">
          <span class="composer__menu-option">
            <span>默认 Agent</span>
            <svg class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
          </span>
        </MenuItem>
        <MenuItem v-for="agent in catalogs.agents.value" :key="agent.name" :data-testid="`agent-option-${agent.name}`" @select="emit('select-agent', agent.name); agentOpen = false">
          <span class="composer__menu-option">
            <span>{{ agent.name }}</span>
            <svg v-if="agentName === agent.name" class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
          </span>
        </MenuItem>
        <MenuItem v-if="agentName !== null && !catalogs.agents.value.some(a => a.name === agentName)" :key="`session-${agentName}`" :data-testid="`agent-option-${agentName}`" @select="emit('select-agent', agentName); agentOpen = false">
          <span class="composer__menu-option">
            <span>{{ agentName }}</span>
            <svg class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
          </span>
        </MenuItem>
      </MenuRoot>
      <MenuRoot :open="modelOpen" @update:open="modelOpen = $event">
        <template #trigger>
          <button
            type="button"
            class="composer__selector"
            :class="{ 'composer__selector--open': modelOpen, 'composer__selector--active': selectedModel !== null }"
            data-testid="model-trigger"
            :aria-expanded="modelOpen"
            :title="selectedModelLabel"
            @click="modelOpen = !modelOpen"
          >
            <svg class="composer__selector-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 9H9v6h6V9zm-2 4h-2v-2h2v2zm8-2V9h-2V7c0-1.1-.9-2-2-2h-2V3h-2v2h-2V3H9v2H7c-1.1 0-2 .9-2 2v2H3v2h2v2H3v2h2v2c0 1.1.9 2 2 2h2v2h2v-2h2v2h2v-2h2c1.1 0 2-.9 2-2v-2h2v-2h-2v-2h2zm-4 6H7V7h10v10z" />
            </svg>
            <span class="composer__selector-label">{{ selectedModelLabel }}</span>
            <svg class="composer__selector-chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z" />
            </svg>
          </button>
        </template>
        <MenuItem v-if="selectedModel === null" data-testid="model-option-default" @select="emit('select-model', null); modelOpen = false">
          <span class="composer__menu-option">
            <span>默认 Model</span>
            <svg class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
          </span>
        </MenuItem>
        <template v-for="provider in modelCatalog.providers.value" :key="provider.id">
          <span class="composer__menu-group" role="presentation">{{ provider.name }}</span>
          <MenuItem v-for="entry in provider.models" :key="`${provider.id}:${entry.id}`" :data-testid="`model-option-${provider.id}-${entry.id}`" @select="emit('select-model', { providerID: provider.id, modelID: entry.id }); modelOpen = false">
            <span class="composer__menu-option">
              <span>{{ entry.name }}</span>
              <svg v-if="selectedModel?.providerID === provider.id && selectedModel?.modelID === entry.id" class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
            </span>
          </MenuItem>
        </template>
        <MenuItem v-if="sessionModelFallback !== null" :key="`session-${sessionModelFallback.providerID}-${sessionModelFallback.modelID}`" :data-testid="`model-option-${sessionModelFallback.providerID}-${sessionModelFallback.modelID}`" @select="emit('select-model', sessionModelFallback); modelOpen = false">
          <span class="composer__menu-option">
            <span>{{ sessionModelFallback.modelID }}</span>
            <svg class="composer__menu-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" /></svg>
          </span>
        </MenuItem>
      </MenuRoot>

      <div class="composer__live">
        <span v-if="subagentBusy" class="composer__subagents-pill" data-testid="subagents-pill" role="status">
          <span class="composer__subagents-dot" aria-hidden="true" />
          {{ busyChildCount }} 个子任务运行中
        </span>
        <span v-if="busy" class="composer__activity" aria-live="polite">
          <span class="composer__activity-dot" aria-hidden="true" />
          {{ mutation === 'aborting' ? '正在停止' : mutation !== 'idle' ? '正在生成' : '运行中' }}
        </span>
        <!-- 停止钮为 live 行内小钮（输入框 actions 区只保留发送） -->
        <button
          v-if="showStop"
          type="button"
          class="composer__stop"
          data-testid="composer-stop"
          aria-label="Stop generation"
          title="Stop generation"
          @click="requestAbort"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h12v12H6z" /></svg>
        </button>
        <span v-if="mutation === 'aborting'" class="composer__stopping-indicator" aria-hidden="true" />
      </div>
    </div>

    <div class="composer__input-zone">
      <!-- 命令面板保持裸 div（不回包 MenuRoot）：MenuRoot 仍硬编码 bottom-start，
           anchor span 会包住 textarea 破坏单一输入表面，且其 focusFirst 打开即把
           焦点从 textarea 抢到菜单项、打断 / 前缀连续输入。故沿用 MenuItem 原语，
           键盘循环导航/高亮/外点关闭由本组件自管（listbox 语义 + 高亮索引）。 -->
      <div
        v-if="commandOpen"
        id="composer-command-menu"
        ref="commandMenuEl"
        class="composer__command-menu"
        role="listbox"
        aria-label="Commands"
      >
        <MenuItem
          v-for="(command, index) in commandMatches"
          :key="command.name"
          :id="`command-option-${command.name}`"
          :class="{ 'composer__command-item--highlighted': index === commandIndex }"
          :data-testid="`command-option-${command.name}`"
          role="option"
          :aria-selected="index === commandIndex"
          @select="chooseCommand(command.name)"
        >
          <span class="composer__menu-option">
            <span class="composer__menu-copy">
              <span>/{{ command.name }}</span><small v-if="command.description">{{ command.description }}</small>
            </span>
          </span>
        </MenuItem>
      </div>

      <div class="composer__input-shell">
        <textarea
          ref="textareaEl"
          v-model="model"
          class="composer__textarea"
          rows="1"
          :placeholder="mutation === 'aborting' ? '正在停止生成…' : busy ? '正在生成…' : 'Message…'"
          aria-label="Message"
          :disabled="mutation === 'aborting'"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls="composer-command-menu"
          :aria-expanded="commandOpen"
          :aria-activedescendant="highlightedCommand === null ? undefined : `command-option-${highlightedCommand.name}`"
          @keydown="onTextareaKeydown"
        />

        <div class="composer__actions">
          <button
            v-if="showSend"
            type="submit"
            class="composer__action composer__action--send"
            data-testid="composer-send"
            :disabled="model.trim() === ''"
            aria-label="Send message"
            title="Send message"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" /></svg>
          </button>
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="confirming"
      title="停止生成"
      body="确认停止？将中止当前会话及运行中的子任务，已输出的内容会保留。"
      confirm-text="停止"
      cancel-text="取消"
      danger
      @update:open="confirming = $event"
      @confirm="emit('abort')"
      @cancel="confirming = false"
    />
  </form>
</template>

<style scoped>
.composer {
  --composer-accent: var(--directory-accent, var(--composer-accent-default, var(--primary)));
  --composer-accent-foreground: var(--directory-accent-foreground, var(--on-primary));

  width: min(860px, calc(100% - var(--sp-6)));
  margin: 0 auto var(--sp-3);
}

.composer__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-2);
  min-height: var(--control-height);
  padding: 0 var(--sp-1) var(--sp-1);
}

.composer__selector {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  min-width: 0;
  max-width: min(100%, 18rem);
  min-height: var(--control-height);
  padding: 0 var(--sp-2);
  border: 1px solid transparent;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface-variant);
  font: inherit;
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  line-height: var(--lh-body);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.composer__selector:hover,
.composer__selector--open {
  background: var(--surface-c-low);
  color: var(--on-surface);
}

.composer__selector--active {
  background: color-mix(in srgb, var(--composer-accent) 10%, transparent);
  color: var(--composer-accent);
}

.composer__selector--active:hover,
.composer__selector--active.composer__selector--open {
  background: color-mix(in srgb, var(--composer-accent) 16%, var(--surface-c-low));
  color: var(--composer-accent);
}

.composer--busy .composer__selector:not(.composer__selector--open) {
  opacity: 0.68;
}

.composer__selector:active { transform: scale(0.97); }

.composer__selector:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}

.composer__selector-label {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: var(--lh-body);
}

.composer__selector-icon,
.composer__selector-chevron {
  flex: none;
  width: var(--icon-xs);
  height: var(--icon-xs);
  fill: currentColor;
  transition: transform var(--dur-fast) var(--ease-out);
}

.composer__selector--open .composer__selector-chevron { transform: rotate(180deg); }

/* 运行时指示组（子任务计数 pill + busy 活动），统一右对齐。 */
.composer__live {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: var(--control-height);
  margin-left: auto;
}

.composer__subagents-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  white-space: nowrap;
}

.composer__subagents-dot {
  flex: none;
  width: var(--sp-2);
  height: var(--sp-2);
  border-radius: var(--r-pill);
  background: var(--state-success-fg);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--state-success-fg) 16%, transparent);
  animation: composer-activity 1400ms var(--ease-out) infinite;
}

.composer__activity {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  min-height: var(--control-height);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  white-space: nowrap;
}

.composer__activity-dot {
  width: var(--sp-2);
  height: var(--sp-2);
  border-radius: var(--r-pill);
  background: var(--composer-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--composer-accent) 16%, transparent);
  animation: composer-activity 1400ms var(--ease-out) infinite;
}

/* 停止：live 行内的小图标钮（28px，对齐 user-timeline-row__actions 小钮先例）；
   输入框 actions 区只保留发送。静默态融入文案，hover 才显 error 语义。 */
.composer__stop {
  display: grid;
  flex: none;
  width: 28px;
  height: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.composer__stop svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: currentColor;
}

.composer__stop:hover {
  background: color-mix(in srgb, var(--error) 12%, transparent);
  color: var(--error);
}

.composer__stop:active { transform: scale(0.92); }

.composer__stop:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}

/* 仅命令面板（/ 补全）仍在用：主行 + 描述副行的两行布局。
   agent/model 菜单项已简化为纯名称（无副行）。 */
.composer__menu-copy {
  display: grid;
  min-width: 0;
  gap: var(--sp-0);
}

.composer__menu-copy small {
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  line-height: var(--lh-tight);
}

.composer__menu-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-width: 0;
  gap: var(--sp-3);
}

.composer__menu-check {
  flex: none;
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: var(--composer-accent);
}

.composer__menu-group {
  display: block;
  padding: var(--sp-2) var(--sp-2) 0;
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  font-weight: var(--fw-semibold);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.composer__input-zone {
  position: relative;
  min-width: 0;
}

.composer__input-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  column-gap: var(--sp-1);
  min-width: 0;
  padding: var(--sp-0) var(--sp-0) var(--sp-0) var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-lg);
  background: var(--surface-c);
  transition:
    background-color var(--dur-quick) var(--ease-out),
    border-color var(--dur-quick) var(--ease-out),
    box-shadow var(--dur-quick) var(--ease-out);
}

.composer__input-shell:hover { border-color: var(--outline); }

.composer__input-shell:focus-within {
  border-color: var(--outline-variant);
  background: var(--surface);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--composer-accent) 32%, transparent);
}

.composer--busy .composer__input-shell { background: var(--surface-c-low); }

.composer__command-menu {
  position: absolute;
  z-index: var(--z-composer-pop);
  inset-inline-start: 0;
  inset-block-end: calc(100% + var(--sp-2));
  display: grid;
  gap: var(--sp-1);
  width: min(360px, calc(100vw - var(--sp-6)));
  max-height: min(240px, 40vh);
  overflow-y: auto;
  padding: var(--sp-1);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-popover);
}

.composer__command-menu :deep(.menu-item) { width: 100%; }

.composer__command-menu :deep(.composer__command-item--highlighted) {
  background: var(--surface-hover);
}

.composer__textarea {
  box-sizing: border-box;
  field-sizing: content;
  display: block;
  width: 100%;
  min-height: var(--control-height);
  max-height: 84px;
  padding: var(--sp-2) 0;
  resize: none;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--on-surface);
  font: inherit;
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  overflow-y: auto;
}

.composer__textarea::placeholder {
  color: var(--on-surface-variant);
  opacity: 0.78;
}

.composer__textarea:disabled {
  color: var(--on-surface-variant);
  cursor: wait;
}

.composer__textarea:focus,
.composer__textarea:focus-visible {
  border: 0;
  outline: 0;
  box-shadow: none;
}

.composer__actions {
  display: flex;
  flex: none;
  align-items: center;
  align-self: center;
  padding: var(--sp-0);
}

.composer__action {
  display: grid;
  width: var(--control-height);
  height: var(--control-height);
  place-items: center;
  border: 0;
  border-radius: var(--r-pill);
  box-shadow: var(--elev-1);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}

.composer__action svg {
  width: var(--icon-sm);
  height: var(--icon-sm);
  fill: currentColor;
}

.composer__action--send {
  background: var(--composer-accent);
  color: var(--composer-accent-foreground);
}

.composer__action--send svg { transform: rotate(0deg); }

.composer__action--send:not(:disabled):hover {
  background: color-mix(in srgb, var(--composer-accent) 86%, black);
  box-shadow: var(--elev-2);
  transform: translateY(-1px);
}

.composer__action--send:not(:disabled):active {
  transform: scale(0.92);
}

.composer__action:focus-visible {
  outline: none;
  box-shadow: var(--elev-1), 0 0 0 2px var(--focus-ring-color);
}

.composer__action:disabled {
  background: var(--surface-c-high);
  color: var(--on-surface-variant);
  box-shadow: none;
  cursor: default;
}

/* aborting 时替代停止钮的内联旋转指示（live 行内）。 */
.composer__stopping-indicator {
  flex: none;
  width: var(--icon-sm);
  height: var(--icon-sm);
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--r-pill);
  animation: composer-stopping 800ms linear infinite;
}

@keyframes composer-stopping { to { transform: rotate(360deg); } }
@keyframes composer-activity {
  50% { transform: scale(0.7); opacity: 0.55; }
}

@media (max-width: 560px) {
  .composer {
    width: min(860px, calc(100% - var(--sp-4)));
  }

  .composer__meta {
    gap: var(--sp-1);
    padding-inline: 0;
  }

  /* 390px 取证：.composer__meta 的 flex 项是 PopoverRoot 的锚 span（flex:0 1
     auto、min-width:auto=内容宽），不是按钮本身——旧规则把 flex/max-width 写在
     按钮上，百分比落在内容尺寸的锚上（50%×锚内容宽），按钮塌到 ~50px、label
     被挤成 0px（只剩图标）。宽窄控制上移到锚：等分半行、允许收缩；按钮填满锚，
     label 拿到真实截断宽度（icon + ellipsis 文本 + chevron，与桌面同构）。 */
  .composer__meta :deep(.popover-root__anchor) {
    flex: 1 1 auto;
    min-width: 0;
    max-width: calc(50% - var(--sp-1));
  }

  .composer__selector {
    width: 100%;
    justify-content: space-between;
  }

  .composer__live {
    flex-basis: 100%;
    min-height: 0;
    margin: 0 var(--sp-2) var(--sp-1);
    justify-content: flex-start;
  }

  .composer__activity {
    min-height: 0;
  }

  .composer__input-shell { padding-left: var(--sp-2); }
}
</style>

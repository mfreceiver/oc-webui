<script setup lang="ts">
/**
 * 聊天输入区（redesign §3.7 ChatComposer，自 MessageInput 迁移）：
 *  - Agent 按钮 + 弹出层（AgentCommandPicker 的 catalog 过滤逻辑保留：
 *    hidden !== true 才列出；「默认（不指定）」= null）；
 *  - textarea 自动增高，max 3 行；Enter 换行 / Ctrl(Cmd)+Enter 发送；
 *  - Send / Stop 切换（streaming 时显示 Stop）；Stop 经 StopConfirmDialog
 *    确认后 emit abort（abortError 存在时跳过确认直接重试——语义自
 *    MessageInput 保留）；占位文本随 disabled/streaming 状态变化。
 *  - F6 受控组件：文本所有权在父级（modelValue），发送不自清空。
 */
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import type { AgentEntry } from '../../composables/useCatalogs'
import StopConfirmDialog from './StopConfirmDialog.vue'
import { IconAgent, IconSend, IconStop } from './icons'

const props = defineProps<{
  /** 受控草稿（F6：所有权在父级；缺省视为空串）。 */
  modelValue?: string
  /** 禁用输入与发送（如初始加载中/权威恢复中）。 */
  disabled?: boolean
  /** 流式进行中：显示 Stop 按钮、隐藏发送按钮。 */
  streaming?: boolean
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
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  send: [text: string]
  abort: []
  selectAgent: [name: string | null]
}>()

/** 受控代理：textarea 的 v-model 直连父级草稿。 */
const text = computed({
  get: () => props.modelValue ?? '',
  set: (v: string) => emit('update:modelValue', v),
})

/** 空白输入不可发送。 */
function canSend(): boolean {
  return !props.disabled && !props.streaming && text.value.trim() !== ''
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

/* ---- Agent 弹出层（AgentCommandPicker 过滤逻辑保留：hidden !== true） ---- */
const agentOpen = ref(false)
const visibleAgents = computed(() => (props.agents ?? []).filter((a) => a.hidden !== true))

function toggleAgentPanel(): void {
  if (props.disabled) return
  agentOpen.value = !agentOpen.value
}

function pickAgent(name: string | null): void {
  emit('selectAgent', name)
  agentOpen.value = false
}

watch(() => props.sessionId, () => {
  agentOpen.value = false
})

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

/** Ctrl/Cmd+Enter 发送；裸 Enter 和 Shift+Enter 保留 textarea 默认换行。 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
    e.preventDefault()
    send()
  }
}

/** 占位文本随状态变化（§3.7）。 */
const placeholder = computed(() => {
  if (props.disabled) return '会话数据加载中…'
  if (props.streaming) return '生成中…可继续输入，发送将排队'
  return '输入消息，Ctrl+Enter 发送'
})
</script>

<template>
  <div class="composer" data-testid="message-input">
    <!-- Agent 按钮 + 弹出层（§3.7） -->
    <div class="composer__agent">
      <button
        type="button"
        class="composer__agent-btn"
        data-testid="composer-agent-btn"
        :disabled="disabled"
        :aria-expanded="agentOpen"
        @click="toggleAgentPanel"
      >
        <IconAgent :size="14" />
        <span data-testid="composer-agent-label">{{ agentName ?? 'Agent' }}</span>
      </button>
      <div v-if="agentOpen" class="composer__agent-overlay" @click="agentOpen = false"></div>
      <div v-if="agentOpen" class="composer__agent-panel" data-testid="composer-agent-panel" role="listbox">
        <button
          type="button"
          class="composer__agent-option"
          :class="{ 'composer__agent-option--active': agentName == null }"
          data-testid="composer-agent-default"
          @click="pickAgent(null)"
        >
          默认（不指定）
        </button>
        <p v-if="agentsLoading" class="composer__agent-loading">加载中…</p>
        <button
          v-for="a in visibleAgents"
          :key="a.name"
          type="button"
          class="composer__agent-option"
          :class="{ 'composer__agent-option--active': agentName === a.name }"
          :data-testid="`composer-agent-option-${a.name}`"
          @click="pickAgent(a.name)"
        >
          {{ a.name }}
        </button>
        <p v-if="!agentsLoading && visibleAgents.length === 0" class="composer__agent-loading">
          无可用 agent
        </p>
      </div>
    </div>

    <div class="composer__row">
      <textarea
        ref="textareaEl"
        v-model="text"
        class="composer__textarea"
        data-testid="message-input-text"
        rows="1"
        :placeholder="placeholder"
        :disabled="disabled"
        @keydown="onKeydown"
      ></textarea>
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
        v-else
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

/* Agent 按钮 + 弹出层 */
.composer__agent {
  position: relative;
  align-self: flex-start;
}

.composer__agent-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  padding: 2px var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-pill);
  background: var(--surface);
}

.composer__agent-btn:not(:disabled):hover {
  background: var(--surface-c);
  color: var(--on-surface);
}

.composer__agent-overlay {
  position: fixed;
  inset: 0;
  z-index: 40;
}

.composer__agent-panel {
  position: absolute;
  bottom: calc(100% + var(--sp-1));
  left: 0;
  z-index: 41;
  min-width: 200px;
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: var(--sp-1);
  background: var(--surface-c-high);
  border-radius: var(--r-lg);
  box-shadow: var(--elev-2);
}

.composer__agent-option {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface);
  text-align: left;
  border-radius: var(--r-md);
}

.composer__agent-option:hover {
  background: var(--surface-c-highest);
}

.composer__agent-option--active {
  color: var(--primary);
  font-weight: 600;
}

.composer__agent-loading {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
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
  opacity: 0.4;
}

.composer__btn--stop {
  background: var(--error);
  color: var(--on-primary);
}

.composer__btn--stop:not(:disabled):hover {
  filter: brightness(1.08);
}

.composer__btn--stop:disabled {
  opacity: 0.6;
}
</style>

<script setup lang="ts">
/**
 * 消息输入框（mvp-plan §4 屏 2，M2）：textarea + 发送（Enter）/换行（Shift+Enter）
 * + abort（流式进行时显示）。纯展示组件——发送/中止语义全部上抛父级。
 *
 * F6（rev-3）受控组件：文本所有权在父级（modelValue + update:modelValue）。
 * 发送只 emit('send', 当前文本)，不自清空——乐观清空/失败恢复由父级决定
 * （发送失败不丢稿）。
 *
 * M3（Wave 1）：agentName 受控展示——选中 agent 的徽章 chip 显示在输入框
 * 上方（选中态所有权在 MessageView，本组件只展示）；点击 chip = emit
 * ('clear-agent')，清除由父级决定。其余受控语义不变。
 */
import { computed } from 'vue'

const props = defineProps<{
  /** 受控草稿（F6：所有权在父级；缺省视为空串）。 */
  modelValue?: string
  /** 禁用输入与发送（如初始加载中/权威恢复中）。 */
  disabled?: boolean
  /** 流式进行中：显示 abort 按钮、隐藏发送按钮。 */
  streaming?: boolean
  /** M3：当前选中 agent 名（受控展示；null/undefined = 未选，不显示 chip）。 */
  agentName?: string | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  send: [text: string]
  abort: []
  'clear-agent': []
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

/** F6（rev-3）：受控——发送不清空（清空/恢复由父级所有权决定）。 */
function send(): void {
  if (!canSend()) return
  emit('send', text.value)
}

/** Enter 发送 / Shift+Enter 换行（默认行为，仅拦截裸 Enter）。 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}
</script>

<template>
  <div class="message-input" data-testid="message-input">
    <!-- M3：选中 agent 徽章（受控展示；点击清除 → 上抛父级）。 -->
    <div v-if="agentName" class="message-input__agent-row">
      <button
        type="button"
        class="message-input__agent-chip"
        data-testid="message-input-agent-chip"
        :title="`agent：${agentName}（点击清除）`"
        @click="emit('clear-agent')"
      >
        agent：{{ agentName }} ✕
      </button>
    </div>
    <div class="message-input__row">
      <textarea
        v-model="text"
        class="message-input__textarea"
        data-testid="message-input-text"
        rows="3"
        placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
        :disabled="disabled"
        @keydown="onKeydown"
      ></textarea>
      <button
        v-if="streaming"
        type="button"
        class="message-input__abort"
        data-testid="message-input-abort"
        :disabled="disabled"
        @click="emit('abort')"
      >
        中止生成
      </button>
      <button
        v-else
        type="button"
        class="message-input__send"
        data-testid="message-input-send"
        :disabled="!canSend()"
        @click="send"
      >
        发送
      </button>
    </div>
  </div>
</template>

<style scoped>
.message-input {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding-top: 0.5rem;
  border-top: 1px solid var(--border);
}

.message-input__agent-row {
  display: flex;
  align-items: center;
}

.message-input__agent-chip {
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.75rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--code-bg);
  cursor: pointer;
}

.message-input__agent-chip:hover {
  background: var(--panel-bg);
}

.message-input__row {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
}

.message-input__textarea {
  flex: 1;
  padding: 0.5rem;
  font: inherit;
  color: var(--text);
  resize: vertical;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.message-input__textarea:focus-visible {
  outline: 1px solid var(--border);
}

.message-input__send,
.message-input__abort {
  padding: 0.5rem 0.9rem;
  font: inherit;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-input__send:not(:disabled):hover,
.message-input__abort:not(:disabled):hover {
  background: var(--code-bg);
}

.message-input__send:disabled,
.message-input__abort:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.message-input__abort {
  color: var(--warn);
}
</style>

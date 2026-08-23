<script setup lang="ts">
// v5 原语：确认对话框（后续替换 window.confirm 的统一落点）。
// 基于 DialogRoot：Escape/遮罩关闭 → cancel + update:open(false)；
// 确认/取消按钮各自 emit 后同样收敛为 update:open(false)，由父层收口状态。
// 视觉：主按钮实底（primary / danger 时 error），取消为文本钮——
// 对齐 action-cards.css .qa-btn-primary / .qa-btn-danger 与 FolderPicker 底部动作区。
import DialogRoot from './DialogRoot.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    /** 正文纯文本插值（模板转义，不渲染 HTML）。 */
    body?: string
    confirmText?: string
    cancelText?: string
    /** 危险确认：主按钮换 error 实底。 */
    danger?: boolean
  }>(),
  { body: undefined, confirmText: '确认', cancelText: '取消', danger: false },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
  cancel: []
}>()

function close(): void {
  emit('update:open', false)
}

/** DialogRoot 的 cancel/Escape/遮罩关闭请求。 */
function onRequestClose(): void {
  if (!props.open) return
  emit('cancel')
  close()
}

function onCancelClick(): void {
  emit('cancel')
  close()
}

function onConfirmClick(): void {
  emit('confirm')
  close()
}
</script>

<template>
  <DialogRoot
    :open="open"
    :title="title"
    role="alertdialog"
    @update:open="onRequestClose"
  >
    <p class="confirm-dialog__body" data-testid="confirm-dialog-body">{{ body }}</p>
    <template #footer>
      <button
        type="button"
        class="confirm-dialog__button confirm-dialog__button--cancel"
        data-testid="confirm-dialog-cancel"
        @click="onCancelClick"
      >
        {{ cancelText }}
      </button>
      <button
        type="button"
        class="confirm-dialog__button confirm-dialog__button--confirm"
        :class="{ 'confirm-dialog__button--danger': danger }"
        data-testid="confirm-dialog-confirm"
        @click="onConfirmClick"
      >
        {{ confirmText }}
      </button>
    </template>
  </DialogRoot>
</template>

<style scoped>
.confirm-dialog__body {
  margin: 0;
  font-size: var(--fs-body);
  line-height: var(--lh-body);
  color: var(--on-surface);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.confirm-dialog__button {
  height: var(--control-height);
  padding: 0 var(--sp-4);
  border: none;
  border-radius: var(--r-md);
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
  cursor: pointer;
  transition: filter var(--dur-fast) var(--ease-out);
}

.confirm-dialog__button--cancel {
  padding: 0 var(--sp-3);
  background: transparent;
  color: var(--on-surface);
}

.confirm-dialog__button--cancel:hover {
  background: var(--surface-c);
}

.confirm-dialog__button--confirm {
  background: var(--primary);
  color: var(--on-primary);
}

.confirm-dialog__button--danger {
  background: var(--error);
  color: var(--on-error);
}

.confirm-dialog__button:hover {
  filter: brightness(1.08);
}

.confirm-dialog__button:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}
</style>

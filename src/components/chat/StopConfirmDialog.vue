<script setup lang="ts">
/**
 * 停止确认对话框（redesign §3.7 StopConfirmDialog）：Stop 点击后的模态确认——
 * 「确认停止？」，确认 → emit confirm（父级 abortSession），取消/遮罩/
 * Esc → emit cancel。surfaceContainerHigh 容器、12px 圆角、遮罩 var(--scrim)。
 * F-027（B5）：遮罩/面板/圆角/Tab 焦点圈闭/z-index 迁入 DialogShell 共享壳；
 * 本组件保留 Esc 语义、开闭焦点管理与危险按钮样式。
 */
import { nextTick, onUnmounted, ref, watch } from 'vue'
import DialogShell from '../DialogShell.vue'
import { IconWarning } from './icons'

const props = defineProps<{
  open: boolean
  /** 中止请求在途：确认按钮显示「停止中…」并禁用。 */
  aborting?: boolean
}>()

const emit = defineEmits<{
  confirm: []
  cancel: []
}>()

/* ---- 焦点管理（§四.1b：完整模态行为；Tab 圈闭由 DialogShell 提供） ---- */
const cancelBtn = ref<HTMLButtonElement | null>(null)
/** 打开对话框时记录的触发元素，关闭后还焦。 */
let previousFocus: Element | null = null
let listening = false

/** 统一安全还焦：仅当 HTMLElement 且仍在 DOM 时还焦，避免重复还焦。 */
function safeRestoreFocus(): void {
  if (previousFocus instanceof HTMLElement && document.body.contains(previousFocus)) {
    previousFocus.focus()
  }
  previousFocus = null
}

function addKeydownListener(): void {
  if (!listening) {
    window.addEventListener('keydown', onKeydown)
    listening = true
  }
}

function removeKeydownListener(): void {
  if (listening) {
    window.removeEventListener('keydown', onKeydown)
    listening = false
  }
}

/** 聚焦首个安全操作（取消按钮）。 */
function focusFirstSafe(): void {
  cancelBtn.value?.focus()
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.open) {
    emit('cancel')
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) {
      /* 打开时记录触发元素并聚焦取消按钮 */
      if (!previousFocus) previousFocus = document.activeElement
      void nextTick(() => focusFirstSafe())
      addKeydownListener()
    } else {
      removeKeydownListener()
      safeRestoreFocus()
    }
  },
  { immediate: true },
)
onUnmounted(() => {
  removeKeydownListener()
  safeRestoreFocus()
})
</script>

<template>
  <DialogShell
    :open="open"
    role="alertdialog"
    labelled-by="stop-confirm-title"
    testid="stop-confirm"
    :max-width="480"
    @request-close="emit('cancel')"
  >
    <!-- Wave 3 F4：Material `warning` 前缀（警示色）。 -->
    <h3 id="stop-confirm-title" class="stop-confirm__title">
      <IconWarning :size="18" />停止生成
    </h3>
    <p class="stop-confirm__body">确认停止？将中止当前会话及运行中的子任务，已输出的内容会保留。</p>
    <div class="stop-confirm__actions">
      <button
        ref="cancelBtn"
        type="button"
        class="stop-confirm__btn"
        data-testid="stop-confirm-cancel"
        @click="emit('cancel')"
      >
        取消
      </button>
      <button
        type="button"
        class="stop-confirm__btn stop-confirm__btn--danger"
        data-testid="stop-confirm-ok"
        :disabled="aborting"
        @click="emit('confirm')"
      >
        {{ aborting ? '停止中…' : '确认停止' }}
      </button>
    </div>
  </DialogShell>
</template>

<style scoped>
.stop-confirm__title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  color: var(--state-warning-fg);
  margin: 0 0 var(--sp-2);
}

.stop-confirm__body {
  font-size: var(--fs-body);
  color: var(--on-surface-variant);
  margin: 0 0 var(--sp-4);
}

.stop-confirm__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
}

.stop-confirm__btn {
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--r-pill);
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.stop-confirm__btn:hover {
  background: var(--surface-c-highest);
}

.stop-confirm__btn--danger {
  background: var(--error);
  color: var(--on-error);
}

.stop-confirm__btn--danger:not(:disabled):hover {
  background: var(--error);
  filter: brightness(1.08);
}

.stop-confirm__btn--danger:disabled {
  opacity: var(--opacity-disabled);
}
</style>

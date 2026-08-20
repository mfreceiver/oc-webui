<script setup lang="ts">
/**
 * 停止确认对话框（redesign §3.7 StopConfirmDialog）：Stop 点击后的模态确认——
 * 「确认停止当前生成？」，确认 → emit confirm（父级 abortSession），取消/遮罩/
 * Esc → emit cancel。surfaceContainerHigh 容器、12px 圆角、遮罩 rgba(0,0,0,.32)。
 */
import { nextTick, onUnmounted, ref, watch } from 'vue'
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

/* ---- 焦点管理（§四.1b：完整模态行为） ---- */
const cancelBtn = ref<HTMLButtonElement | null>(null)
const confirmBtn = ref<HTMLButtonElement | null>(null)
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

/** 返回当前可用（非 disabled）的焦点控制列表。 */
function getFocusableControls(): HTMLButtonElement[] {
  const controls: HTMLButtonElement[] = []
  if (cancelBtn.value) controls.push(cancelBtn.value)
  if (confirmBtn.value && !confirmBtn.value.disabled) controls.push(confirmBtn.value)
  return controls
}

/** 聚焦首个安全操作（取消按钮）。 */
function focusFirstSafe(): void {
  getFocusableControls()[0]?.focus()
}

/** Tab/Shift+Tab 动态圈闭：仅圈闭当前可用控件。
 *  - 仅 1 个控件：Tab/Shift+Tab 保持焦点在其上。
 *  - 2 个控件：前向/后向循环。 */
function trapTab(e: KeyboardEvent): void {
  const controls = getFocusableControls()
  if (controls.length === 0) {
    e.preventDefault()
    return
  }
  if (controls.length === 1) {
    e.preventDefault()
    controls[0].focus()
    return
  }

  e.preventDefault()
  const first = controls[0]
  const last = controls[controls.length - 1]

  if (e.shiftKey) {
    if (document.activeElement === first) last.focus()
    else first.focus()
  } else {
    if (document.activeElement === last) first.focus()
    else last.focus()
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.open) {
    emit('cancel')
    return
  }
  if (e.key === 'Tab') trapTab(e)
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
  <Teleport to="body">
    <div
      v-if="open"
      class="stop-confirm__overlay"
      data-testid="stop-confirm-overlay"
      @click.self="emit('cancel')"
    >
      <div
        class="stop-confirm"
        data-testid="stop-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="stop-confirm-title"
      >
        <!-- Wave 3 F4：Material `warning` 前缀（警示色）。 -->
        <h3 id="stop-confirm-title" class="stop-confirm__title">
          <IconWarning :size="18" />停止生成
        </h3>
        <p class="stop-confirm__body">确认停止当前生成？已输出的内容会保留，未完成的回复将被中止。</p>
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
            ref="confirmBtn"
            type="button"
            class="stop-confirm__btn stop-confirm__btn--danger"
            data-testid="stop-confirm-ok"
            :disabled="aborting"
            @click="emit('confirm')"
          >
            {{ aborting ? '停止中…' : '确认停止' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.stop-confirm__overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: var(--scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-4);
}

.stop-confirm {
  width: 100%;
  max-width: 480px;
  background: var(--surface-raised);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-modal);
  padding: var(--sp-6);
}

/* 焦点环：组合 modal 阴影 + focus-ring（批次 A3） */
.stop-confirm:focus-visible {
  box-shadow: var(--shadow-modal), 0 0 0 2px var(--focus-ring-color);
}

.stop-confirm__title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-title);
  font-weight: 600;
  color: var(--warning);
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
  color: var(--on-primary);
}

.stop-confirm__btn--danger:not(:disabled):hover {
  background: var(--error);
  filter: brightness(1.08);
}

.stop-confirm__btn--danger:disabled {
  opacity: 0.6;
}
</style>

<script setup lang="ts">
/**
 * F-027（审计整改 B5）：四模态共享壳——遮罩/面板/圆角/焦点圈闭/z-index 统一。
 * 迁移自 RenameDialog / StopConfirmDialog / SessionConfirmDialog / FolderPickerDialog
 * 各自内联的同构实现（fixed 遮罩 + var(--z-modal) + scrim + surface-raised 面板 +
 * var(--r-xl) 圆角 + Tab/Shift+Tab 焦点圈闭）。
 * 边界：Esc 语义与「关闭是否受 pending/busy 门控」仍由各对话框自身处理；
 * 遮罩语义统一为 mousedown.self 触发 request-close（原 Stop 用 click.self、
 * 其余用 mousedown.self，语义等价——按下遮罩空白即取消，无测试依赖此差异）。
 */
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  /** aria 角色：dialog（普通表单型）或 alertdialog（警示确认型）。 */
  role?: 'dialog' | 'alertdialog'
  /** 面板标题元素 id（aria-labelledby）。 */
  labelledBy?: string
  /** 遮罩层 data-testid——沿用各对话框原 testid，迁移零测试改动。 */
  testid?: string
  /** 面板宽度上限（px），默认 420。 */
  maxWidth?: number
  /** 附加到面板上的类名（如 FolderPicker 的滚动/布局覆盖）。 */
  panelClass?: string
}>()

const emit = defineEmits<{ 'request-close': [] }>()

const panelEl = ref<HTMLElement | null>(null)

/** 返回面板内当前可用（非 disabled）的焦点元素，序=DOM 序。 */
function focusables(): HTMLElement[] {
  if (panelEl.value === null) return []
  return Array.from(
    panelEl.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open || event.key !== 'Tab') return
  const items = focusables()
  if (items.length === 0) {
    event.preventDefault()
    return
  }
  // 主动步进式圈闭：每次 Tab/Shift+Tab 都接管并显式移焦（带回绕）。
  // 等价于迁移前 StopConfirmDialog 的实现（原生顺序下行为一致，且不依赖
  // 浏览器默认 Tab 移焦，语义确定）。
  event.preventDefault()
  const current = items.indexOf(document.activeElement as HTMLElement)
  if (current === -1) {
    const target = items[event.shiftKey ? items.length - 1 : 0]
    target?.focus()
    return
  }
  const delta = event.shiftKey ? -1 : 1
  const next = (current + delta + items.length) % items.length
  items[next]?.focus()
}

watch(
  () => props.open,
  (open) => {
    window.removeEventListener('keydown', onKeydown)
    if (open) window.addEventListener('keydown', onKeydown)
  },
  { immediate: true },
)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="dialog-shell"
      :data-testid="testid"
      @mousedown.self="emit('request-close')"
    >
      <section
        ref="panelEl"
        class="dialog-shell__panel"
        :class="panelClass"
        :role="role ?? 'dialog'"
        aria-modal="true"
        :aria-labelledby="labelledBy"
        :style="maxWidth !== undefined ? { maxWidth: `${maxWidth}px` } : undefined"
      >
        <slot />
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.dialog-shell {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: var(--sp-5);
  background: var(--scrim);
  /* B3：scrim 淡入（仅入场；v-if 立即卸载无退场） */
  animation: dialog-scrim-in var(--dur-base) var(--ease-out);
}

.dialog-shell__panel {
  width: 100%;
  max-width: 420px;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  padding: var(--sp-5);
  background: var(--surface-raised);
  color: var(--on-surface);
  box-shadow: var(--shadow-modal);
  /* B3：面板入场（上升 8px + 微放大） */
  animation: dialog-panel-in var(--dur-base) var(--ease-out);
}

/* 焦点环：组合 modal 阴影 + focus-ring（沿用批次 A3 模态规范） */
.dialog-shell__panel:focus-visible {
  box-shadow: var(--shadow-modal), 0 0 0 2px var(--focus-ring-color);
}

@keyframes dialog-scrim-in {
  from {
    opacity: 0;
  }
}

@keyframes dialog-panel-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
}
</style>

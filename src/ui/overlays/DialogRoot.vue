<script setup lang="ts">
// v5 原语：原生 <dialog> + showModal() 模态壳（Edge 151 基线，无旧引擎回退）。
// - v-model:open 驱动显隐：open → showModal()；false → close() 并把焦点还原给 opener。
// - Escape 在浏览器中表现为 dialog 的原生 cancel 事件：拦截默认关闭，统一走
//   emit('update:open', false)，由父层状态机收敛（避免双源真相）。
// - 遮罩点击关闭：内容 padding 放在内层 panel，点击目标为 dialog 本体即遮罩。
// - 标题自动 id + aria-labelledby（title prop 或 header 具名槽二选一）。
// - 视觉对齐 src/components/DialogShell.vue：max-width 420 / --r-xl /
//   --surface-raised / --shadow-modal / --scrim / --dur-base + --ease-out。
import { onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    /** 标题文本；与 header 槽互斥，header 槽优先。 */
    title?: string
    /** 面板最大宽（px），默认 420 与 DialogShell 现状一致。 */
    maxWidth?: number
    /** 语义角色：普通对话框或警告框（ConfirmDialog 等用 alertdialog）。 */
    role?: 'dialog' | 'alertdialog'
  }>(),
  { title: undefined, maxWidth: 420, role: 'dialog' },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const titleId = `dialog-root-title-${useId()}`
const dialogEl = ref<HTMLDialogElement | null>(null)

/** 打开前的焦点元素（opener），关闭后还原。 */
let opener: HTMLElement | null = null

function show(): void {
  // 先存 opener 再 showModal（showModal 会把焦点移入对话框）。
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const el = dialogEl.value
  if (!el) return
  if (typeof el.showModal === 'function') {
    el.showModal()
  } else {
    // happy-dom 测试环境容差（非浏览器引擎回退）：仅让 open 属性可断言。
    el.setAttribute('open', '')
  }
}

function hide(): void {
  const el = dialogEl.value
  if (el) {
    if (typeof el.close === 'function') {
      if (el.open) el.close()
    } else if (el.hasAttribute('open')) {
      el.removeAttribute('open')
    }
  }
  const target = opener
  opener = null
  target?.focus()
}

watch(
  () => props.open,
  (open) => {
    if (open) show()
    else hide()
  },
)

onMounted(() => {
  if (props.open) show()
})

onBeforeUnmount(() => {
  if (props.open) {
    const target = opener
    opener = null
    target?.focus()
  }
})

function requestClose(): void {
  emit('update:open', false)
}

/** Escape → 原生 cancel：preventDefault 后交由 v-model 关闭。 */
function onCancel(event: Event): void {
  event.preventDefault()
  requestClose()
}

/** 事件目标为 dialog 本体 = 内容区之外（遮罩被点击）。 */
function onClick(event: MouseEvent): void {
  if (event.target === dialogEl.value) requestClose()
}
</script>

<template>
  <dialog
    ref="dialogEl"
    class="dialog-root"
    :role="role"
    :aria-labelledby="title || $slots.header ? titleId : undefined"
    :style="{ maxWidth: `${maxWidth}px` }"
    data-testid="dialog-root"
    @cancel="onCancel"
    @click="onClick"
  >
    <article class="dialog-root__panel">
      <header v-if="title || $slots.header" class="dialog-root__header">
        <!-- 内部标题自动 id：aria-labelledby 指向此处 -->
        <h2 :id="titleId" class="dialog-root__title" data-testid="dialog-root-title">
          <slot name="header">{{ title }}</slot>
        </h2>
      </header>
      <div class="dialog-root__body">
        <slot />
      </div>
      <footer v-if="$slots.footer" class="dialog-root__footer">
        <slot name="footer" />
      </footer>
    </article>
  </dialog>
</template>

<style scoped>
.dialog-root {
  /* padding 归零：点击落在 dialog 本体即视为遮罩点击（内容区由 panel 接管）。 */
  padding: 0;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  background: var(--surface-raised);
  color: var(--on-surface);
  box-shadow: var(--shadow-modal);
  overflow: visible;
}

/* 原生模态定位收敛为显式写法（Chromium UA 同义，幂等）。 */
.dialog-root:modal {
  position: fixed;
  inset: 0;
  width: fit-content;
  height: fit-content;
  margin: auto;
}

.dialog-root::backdrop {
  background: var(--scrim);
  opacity: 1;
  transition: opacity var(--dur-base) var(--ease-out);
}

.dialog-root__panel {
  display: grid;
  gap: var(--sp-4);
  padding: var(--sp-5);
}

.dialog-root__title {
  margin: 0;
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
}

.dialog-root__body {
  font-size: var(--fs-body);
  line-height: var(--lh-body);
}

.dialog-root__footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
}

/* 开合过渡：@starting-style + allow-discrete（Edge 151）。 */
.dialog-root {
  opacity: 1;
  transform: none;
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out),
    overlay var(--dur-base) var(--ease-out) allow-discrete,
    display var(--dur-base) var(--ease-out) allow-discrete;
}

.dialog-root:modal:not([open]) {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}

@starting-style {
  .dialog-root:modal {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }

  .dialog-root::backdrop {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dialog-root,
  .dialog-root::backdrop {
    transition: none;
  }
}
</style>

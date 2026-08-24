<script lang="ts">
// 类型导出放常规 script 块（<script setup> 不承载模块导出）。
/** 浮层定位：物理方向 + 对齐。start/end 为行逻辑方向（LTR 下 start=左）。 */
export type PopoverPlacement =
  | 'top'
  | 'top-start'
  | 'top-end'
  | 'bottom'
  | 'bottom-start'
  | 'bottom-end'
  | 'left'
  | 'left-start'
  | 'left-end'
  | 'right'
  | 'right-start'
  | 'right-end'
</script>

<script setup lang="ts">
// v5 原语：popover=manual + CSS anchor positioning（Edge 151 基线）。
// - 结构：trigger 包裹元素携带 anchor-name（每实例 useId 唯一），panel 携带
//   position-anchor 同名锚定 + position-try-fallbacks 翻转回退链；
//   placement → position-area 类映射（左/右向的第二轴是物理 top/bottom）。
// - 显隐由 v-model:open 驱动：true → showPopover()（原生顶层，无需 z-index），
//   false → hidePopover() 并还原 opener 焦点。
// - manual 模式无轻关闭：自行实现 Escape（document keydown）与外点关闭
//   （document pointerdown 捕获阶段；panel 与 trigger 包裹元素命中则豁免，
//   trigger 的开合由消费方 toggle）。
// - 视觉对齐 ConnectionPopover：--outline-variant / --r-md / --surface /
//   --shadow-popover；margin 作为与锚的间隙（position-area 外扩）。
// - happy-dom 无 Popover API：showPopover/hidePopover 为可选调用容差
//   （测试环境容差，非浏览器引擎回退）；panel 恒在 DOM，浏览器由 UA
//   :popover-open 样式控制显隐。
import { onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    placement?: PopoverPlacement
  }>(),
  { placement: 'bottom-start' },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

const anchorName = `--oc-popover-anchor-${useId()}`
const anchorEl = ref<HTMLSpanElement | null>(null)
const panelEl = ref<HTMLDivElement | null>(null)

let opener: HTMLElement | null = null

function close(): void {
  emit('update:open', false)
}

function onDocKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

function onDocPointerdown(event: PointerEvent): void {
  const panel = panelEl.value
  const anchor = anchorEl.value
  const path = event.composedPath?.()
  if (path !== undefined && ((panel !== null && path.includes(panel)) || (anchor !== null && path.includes(anchor)))) return
  const target = event.target
  if (!(target instanceof Node)) return
  if (panel?.contains(target)) return
  if (anchor?.contains(target)) return
  close()
}

function addGlobalListeners(): void {
  document.addEventListener('keydown', onDocKeydown)
  document.addEventListener('pointerdown', onDocPointerdown, true)
}

function removeGlobalListeners(): void {
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('pointerdown', onDocPointerdown, true)
}

function show(): void {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const el = panelEl.value
  if (el && typeof el.showPopover === 'function') el.showPopover()
  addGlobalListeners()
}

function hide(): void {
  const el = panelEl.value
  if (el && typeof el.hidePopover === 'function') el.hidePopover()
  removeGlobalListeners()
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
    removeGlobalListeners()
    const target = opener
    opener = null
    target?.focus()
  }
})

defineOptions({ inheritAttrs: false })
</script>

<template>
  <!-- trigger 锚：anchor-name 由此侧声明，panel 侧 position-anchor 消费 -->
  <span ref="anchorEl" class="popover-root__anchor" :style="{ 'anchor-name': anchorName }">
    <slot name="trigger" />
  </span>
  <div
    ref="panelEl"
    class="popover-root__panel"
    :class="`popover-root__panel--${placement}`"
    popover="manual"
    :style="{ 'position-anchor': anchorName }"
    data-testid="popover-root-panel"
  >
    <slot />
  </div>
</template>

<style scoped>
.popover-root__anchor {
  display: inline-flex;
  max-width: 100%;
}

.popover-root__panel {
  position: fixed;
  inset: auto;
  margin: var(--sp-2); /* 与锚的间隙（position-area 向外顶开） */
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--on-surface);
  box-shadow: var(--shadow-popover);
  padding: var(--sp-2);
  max-height: calc(100vh - var(--sp-4));
  overflow: auto;
  /* 翻转回退链：块轴/行轴翻转后仍容纳不下则收缩 */
  position-try-fallbacks: flip-block, flip-inline;
}

.popover-root__panel--top {
  position-area: top center;
}

.popover-root__panel--top-start {
  position-area: top start;
}

.popover-root__panel--top-end {
  position-area: top end;
}

.popover-root__panel--bottom {
  position-area: bottom center;
}

.popover-root__panel--bottom-start {
  position-area: bottom start;
}

.popover-root__panel--bottom-end {
  position-area: bottom end;
}

/* 左/右向：第二轴用物理 top/bottom（start/end 是行逻辑轴，会与 left/right 冲突） */
.popover-root__panel--left {
  position-area: left center;
}

.popover-root__panel--left-start {
  position-area: left top;
}

.popover-root__panel--left-end {
  position-area: left bottom;
}

.popover-root__panel--right {
  position-area: right center;
}

.popover-root__panel--right-start {
  position-area: right top;
}

.popover-root__panel--right-end {
  position-area: right bottom;
}
</style>

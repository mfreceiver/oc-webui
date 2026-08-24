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

/** CSS anchor positioning 不可用时的锚间距（等值 tokens.css --sp-2，即 panel 的 margin）。
 *  回退模式下间隙并入 JS 偏移并把内联 margin 置 0，避免与 CSS margin 叠加。 */
const FALLBACK_GAP_PX = 8

/** 原生 CSS anchor positioning 判定：当前恒 false（禁用原生路径，强制 JS 回退）。
 *  2026-08 真机（Chrome 151）取证：anchor-name/position-anchor 解析正常，但
 *  position-area 的网格 cell 语义与本组件 12 种 placement 的 flush 语义系统性
 *  不符——cell 以「containing block 边缘到锚边缘」划分且起点对齐，如
 *  `bottom left` 的左列是从视口左缘到锚左缘，panel 落在视口左缘而非锚左缘；
 *  `bottom end`（右缘贴锚右缘）在纯 position-area 中无法表达（span-left 仅起点
 *  对齐）。且 position-area 会覆盖 inset，与回退的内联定位互相打架。正确性优先
 *  于技术优雅：走已被 40+ 测试验证的 JS 回退（computeFallbackOffset，含
 *  flip-block 与行轴夹紧）。原生声明保留在样式中待语义成熟后再启用，探测逻辑
 *  留作启用时的首道防线（见 supportsAnchorSyntax）。 */
function supportsAnchorSyntax(): boolean {
  try {
    const css = typeof CSS === 'undefined' ? undefined : CSS
    if (typeof css?.supports !== 'function') return false
    return css.supports('anchor-name: --a') === true && css.supports('position-area', 'bottom left') === true
  } catch {
    return false
  }
}
void supportsAnchorSyntax

interface RectLike {
  top: number
  right: number
  bottom: number
  left: number
  width: number
  height: number
}

/** 回退定位几何：按 placement 把 panel 矩形贴到 anchor 矩形对应边/角。
 *  left/right 向的第二轴用物理 top/bottom（与 CSS position-area: left top 一致）。 */
function computeFallbackOffset(
  placement: PopoverPlacement,
  anchor: RectLike,
  panel: RectLike,
  gap: number,
): { top: number; left: number } {
  const dash = placement.indexOf('-')
  const side = (dash === -1 ? placement : placement.slice(0, dash)) as 'top' | 'bottom' | 'left' | 'right'
  const align = (dash === -1 ? 'center' : placement.slice(dash + 1)) as 'start' | 'center' | 'end'
  let top: number
  let left: number
  if (side === 'top' || side === 'bottom') {
    top = side === 'bottom' ? anchor.bottom + gap : anchor.top - panel.height - gap
    left =
      align === 'start'
        ? anchor.left
        : align === 'end'
          ? anchor.right - panel.width
          : anchor.left + anchor.width / 2 - panel.width / 2
  } else {
    left = side === 'right' ? anchor.right + gap : anchor.left - panel.width - gap
    top =
      align === 'start'
        ? anchor.top
        : align === 'end'
          ? anchor.bottom - panel.height
          : anchor.top + anchor.height / 2 - panel.height / 2
  }
  return { top: Math.round(top), left: Math.round(left) }
}
</script>

<script setup lang="ts">
// v5 原语：popover=manual + CSS anchor positioning（Edge 151 基线）。
// ⚠ 2026-08：原生 CSS 锚定已禁用（useNativeAnchor 恒 false，见
//   supportsAnchorSyntax 注释的真机取证），全部 placement 走 JS 回退
//   （computeFallbackOffset + flip-block + 行轴夹紧）。position-area 类与
//   position-anchor 绑定仅在原生模式注入——position-area 会覆盖 inset，
//   回退模式必须彻底脱开才能让内联定位生效。
// - 结构：trigger 包裹元素携带 anchor-name（每实例 useId 唯一），panel 携带
//   position-anchor 同名锚定 + position-try-fallbacks 翻转回退链；
//   placement → position-area 类映射（第二轴统一物理关键字，见样式注释）。
// - 显隐由 v-model:open 驱动：true → showPopover()（原生顶层，无需 z-index），
//   false → hidePopover() 并还原 opener 焦点。
// - manual 模式无轻关闭：自行实现 Escape（document keydown）与外点关闭
//   （document pointerdown 捕获阶段；panel 与 trigger 包裹元素命中则豁免，
//   trigger 的开合由消费方 toggle）。
// - 浏览器不支持 CSS anchor positioning 时（position:fixed; inset:auto 会把
//   panel 丢到视口左上角）走 JS 回退：showPopover 后 nextTick 用
//   anchorEl/panel 的 getBoundingClientRect 按 placement 计算 top/left 内联
//   覆盖；期间先 visibility:hidden 防闪烁（定位与揭示同帧完成，用户不可见）。
//   scroll（capture，覆盖内部滚动容器）/resize 重定位，关闭时清理样式与监听。
// - 视觉对齐 ConnectionPopover：--outline-variant / --r-md / --surface /
//   --shadow-popover；margin 作为与锚的间隙（position-area 外扩）。
// - happy-dom 无 Popover API：showPopover/hidePopover 为可选调用容差
//   （测试环境容差，非浏览器引擎回退）；panel 恒在 DOM，浏览器由 UA
//   :popover-open 样式控制显隐。
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'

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
// 原生路径已禁用（见 supportsAnchorSyntax 注释）：恒走 JS 回退
const useNativeAnchor = false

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
  if (!useNativeAnchor) {
    window.addEventListener('resize', onViewportChange)
    document.addEventListener('scroll', onViewportChange, true) // capture：内部滚动容器也重定位
  }
}

function removeGlobalListeners(): void {
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('pointerdown', onDocPointerdown, true)
  window.removeEventListener('resize', onViewportChange)
  document.removeEventListener('scroll', onViewportChange, true)
}

/** JS 回退：按 anchor rect 写入 panel 定位内联样式（覆盖 CSS 的 inset:auto）。 */
function positionPanel(): void {
  const panel = panelEl.value
  const anchor = anchorEl.value
  if (panel === null || anchor === null) return
  const anchorRect = anchor.getBoundingClientRect()
  const panelRect = panel.getBoundingClientRect()
  let { top, left } = computeFallbackOffset(props.placement, anchorRect, panelRect, FALLBACK_GAP_PX)
  // flip-block（原生 position-try-fallbacks: flip-block 的 JS 等价）：块轴溢出
  // 视口时尝试翻到对侧，翻转后完整可见才采纳；两侧都放不下维持原向
  // （配合 .popover-root__panel 的 max-height 自收缩）。
  const dash = props.placement.indexOf('-')
  const side = dash === -1 ? props.placement : props.placement.slice(0, dash)
  if (side === 'top' || side === 'bottom') {
    const overflowBottom = side === 'bottom' && top + panelRect.height > window.innerHeight
    const overflowTop = side === 'top' && top < 0
    if (overflowBottom || overflowTop) {
      const flipped = `${side === 'bottom' ? 'top' : 'bottom'}${props.placement.slice(side.length)}` as PopoverPlacement
      const alt = computeFallbackOffset(flipped, anchorRect, panelRect, FALLBACK_GAP_PX)
      if (alt.top >= 0 && alt.top + panelRect.height <= window.innerHeight) {
        top = alt.top
        left = alt.left
      }
    }
  }
  // 行轴夹紧（flip-inline+收缩的近似）：整宽保持在视口内，宽度超视口时左贴 0
  left = Math.min(Math.max(left, 0), Math.max(0, window.innerWidth - panelRect.width))
  panel.style.top = `${Math.round(top)}px`
  panel.style.left = `${Math.round(left)}px`
  panel.style.margin = '0'
}

function clearFallbackStyles(): void {
  const panel = panelEl.value
  if (panel === null) return
  panel.style.top = ''
  panel.style.left = ''
  panel.style.margin = ''
  panel.style.visibility = ''
}

function onViewportChange(): void {
  if (useNativeAnchor || !props.open) return
  positionPanel()
}

function show(): void {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const el = panelEl.value
  if (!useNativeAnchor && el !== null) el.style.visibility = 'hidden'
  if (el && typeof el.showPopover === 'function') el.showPopover()
  addGlobalListeners()
  if (!useNativeAnchor) {
    // 先显示再测量（showPopover 前 panel 为 display:none 测不出尺寸），
    // 但保持 visibility:hidden；nextTick 内定位+揭示，同一帧完成无闪烁。
    void nextTick(() => {
      const panel = panelEl.value
      if (!props.open || panel === null) return
      positionPanel()
      panel.style.visibility = ''
    })
  }
}

function hide(): void {
  const el = panelEl.value
  if (el && typeof el.hidePopover === 'function') el.hidePopover()
  removeGlobalListeners()
  if (!useNativeAnchor) clearFallbackStyles()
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

// 回退模式下 placement 变更（打开中）即时重算
watch(
  () => props.placement,
  () => {
    if (!useNativeAnchor && props.open) positionPanel()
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
    :class="useNativeAnchor ? `popover-root__panel--${placement}` : undefined"
    popover="manual"
    :style="useNativeAnchor ? { 'position-anchor': anchorName } : undefined"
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
  max-width: calc(100vw - var(--sp-4)); /* 行轴安全网：内容再长也不越视口（JS 夹紧前置） */
  overflow: auto;
  /* 翻转回退链：块轴/行轴翻转后仍容纳不下则收缩 */
  position-try-fallbacks: flip-block, flip-inline;
}

.popover-root__panel--top {
  position-area: top center;
}

/* 第二轴统一用物理关键字（left/right/top/bottom），center 不变：
   Chrome 实测不解析逻辑关键字 start/end 作为 position-area 第二轴
   （CSS.supports 为 false、整条声明丢弃）→ panel 落视口左上角。
   LTR 下 start=左、end=右 等价映射。 */
.popover-root__panel--top-start {
  position-area: top left;
}

.popover-root__panel--top-end {
  position-area: top right;
}

.popover-root__panel--bottom {
  position-area: bottom center;
}

.popover-root__panel--bottom-start {
  position-area: bottom left;
}

.popover-root__panel--bottom-end {
  position-area: bottom right;
}

/* 左/右向：第二轴本身即物理 top/bottom（逻辑 start/end 会与 left/right 冲突） */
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

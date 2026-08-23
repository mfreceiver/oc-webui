<script setup lang="ts">
const props = defineProps<{
  side: 'left' | 'right'
  width: number
  min: number
  max: number
}>()

const emit = defineEmits<{ resize: [width: number]; commit: [width: number]; reset: [] }>()
let startX = 0
let startWidth = 0

function clamp(width: number): number {
  return Math.round(Math.min(props.max, Math.max(props.min, width)))
}

function onPointerDown(event: PointerEvent): void {
  startX = event.clientX
  startWidth = props.width
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!(event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) return
  const delta = event.clientX - startX
  emit('resize', clamp(startWidth + (props.side === 'left' ? delta : -delta)))
}

function onPointerEnd(event: PointerEvent): void {
  const target = event.currentTarget as HTMLElement
  if (!target.hasPointerCapture(event.pointerId)) return
  target.releasePointerCapture(event.pointerId)
  emit('commit', props.width)
}

function onKeydown(event: KeyboardEvent): void {
  const grow = props.side === 'left' ? 'ArrowRight' : 'ArrowLeft'
  const shrink = props.side === 'left' ? 'ArrowLeft' : 'ArrowRight'
  if (event.key === 'Home') emit('commit', props.min)
  else if (event.key === 'End') emit('commit', props.max)
  else if (event.key === grow) emit('commit', clamp(props.width + 16))
  else if (event.key === shrink) emit('commit', clamp(props.width - 16))
  else return
  event.preventDefault()
}
</script>

<template>
  <div class="resizable-pane">
    <slot />
    <div
      class="resizable-pane__handle"
      :class="`resizable-pane__handle--${side}`"
      role="separator"
      aria-orientation="vertical"
      :aria-label="side === 'left' ? '调整左栏宽度' : '调整右栏宽度'"
      :aria-valuemin="min"
      :aria-valuemax="max"
      :aria-valuenow="width"
      tabindex="0"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerEnd"
      @pointercancel="onPointerEnd"
      @dblclick="emit('reset')"
      @keydown="onKeydown"
    />
  </div>
</template>

<style scoped>
.resizable-pane { position: relative; height: 100%; min-height: 0; }
.resizable-pane__handle { position: absolute; inset-block: 0; width: var(--sp-2); cursor: col-resize; touch-action: none; z-index: var(--z-pane); outline: none; }
.resizable-pane__handle--left { right: calc(var(--sp-1) * -1); }
.resizable-pane__handle--right { left: calc(var(--sp-1) * -1); }
.resizable-pane__handle::after { content: ''; position: absolute; inset-block: 0; left: calc(50% - 1px); width: 2px; background: transparent; }
.resizable-pane__handle:hover::after, .resizable-pane__handle:focus-visible::after { background: var(--outline); }
</style>

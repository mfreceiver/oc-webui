<script setup lang="ts">
import ResizablePane from './ResizablePane.vue'
import SideSheet from './SideSheet.vue'

const props = defineProps<{
  compact: boolean
  leftOpen: boolean
  rightOpen: boolean
  leftFloating?: boolean
  rightFloating?: boolean
  leftVisible: boolean
  rightVisible: boolean
  leftWidth: number
  rightWidth: number
  leftMin: number
  leftMax: number
  rightMin: number
  rightMax: number
}>()

const emit = defineEmits<{
  closeLeft: []
  closeRight: []
  resizeLeft: [width: number]
  resizeRight: [width: number]
  commitLeft: [width: number]
  commitRight: [width: number]
  resetLeft: []
  resetRight: []
}>()
</script>

<template>
  <div
    class="workspace-layout"
    :class="{ 'workspace-layout--compact': compact }"
    :style="{ '--workspace-left': `${leftVisible ? leftWidth : 0}px`, '--workspace-right': `${rightVisible ? rightWidth : 0}px` }"
  >
    <ResizablePane v-if="!compact && leftVisible" class="workspace-layout__left" side="left" :width="leftWidth" :min="leftMin" :max="leftMax" @resize="emit('resizeLeft', $event)" @commit="emit('commitLeft', $event)" @reset="emit('resetLeft')"><slot name="left" /></ResizablePane>
    <main class="workspace-layout__main"><slot /></main>
    <ResizablePane v-if="!compact && rightVisible" class="workspace-layout__right" side="right" :width="rightWidth" :min="rightMin" :max="rightMax" @resize="emit('resizeRight', $event)" @commit="emit('commitRight', $event)" @reset="emit('resetRight')"><slot name="right" /></ResizablePane>
    <SideSheet v-if="compact || leftFloating" :open="compact ? leftOpen : leftFloating" side="left" label="左栏" @close="emit('closeLeft')"><slot name="left" /></SideSheet>
    <SideSheet v-if="compact || rightFloating" :open="compact ? rightOpen : rightFloating" side="right" label="右栏" @close="emit('closeRight')"><slot name="right" /></SideSheet>
    <slot name="overlays" />
  </div>
</template>

<style scoped>
.workspace-layout { display: grid; grid-template-columns: var(--workspace-left) minmax(0, 1fr) var(--workspace-right); width: min(100%, 1800px); height: 100dvh; margin-inline: auto; color: var(--on-surface); background: var(--bg); }
.workspace-layout--compact { grid-template-columns: minmax(0, 1fr); }
/* 显式轨道定位：栏 v-if 移除后 main 仍钉在第 2 轨，避免 auto-placement
   落进已释放的 0px 轨道导致整体塌缩（灰屏回归修复）。compact 单轨回退 auto。 */
.workspace-layout:not(.workspace-layout--compact) > .workspace-layout__left { grid-column: 1; }
.workspace-layout:not(.workspace-layout--compact) > .workspace-layout__main { grid-column: 2; }
.workspace-layout:not(.workspace-layout--compact) > .workspace-layout__right { grid-column: 3; }
.workspace-layout__left,
.workspace-layout__right { min-height: 0; }
.workspace-layout__main { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; background: var(--surface); }
</style>

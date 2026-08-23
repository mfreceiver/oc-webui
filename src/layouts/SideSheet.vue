<script setup lang="ts">
import { nextTick, onBeforeUnmount, watch } from 'vue'

const props = defineProps<{ open: boolean; side: 'left' | 'right'; label: string }>()
const emit = defineEmits<{ close: [] }>()
let returnFocus: HTMLElement | null = null

function close(): void { emit('close') }
function onKeydown(event: KeyboardEvent): void {
  if (props.open && event.key === 'Escape') close()
}

watch(() => props.open, async (open) => {
  if (open) {
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    await nextTick()
    document.querySelector<HTMLElement>('[data-workspace-side-sheet] button, [data-workspace-side-sheet] [tabindex="0"]')?.focus()
  } else {
    returnFocus?.focus()
    returnFocus = null
  }
})

window.addEventListener('keydown', onKeydown)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <button v-if="open" type="button" class="side-sheet__scrim" aria-label="关闭侧栏" @click="close" />
    <aside v-if="open" data-workspace-side-sheet class="side-sheet" :class="`side-sheet--${side}`" :aria-label="label">
      <slot />
    </aside>
  </Teleport>
</template>

<style scoped>
.side-sheet__scrim { position: fixed; inset: 0; z-index: var(--z-pane); border: 0; background: var(--scrim); }
.side-sheet { position: fixed; inset-block: 0; z-index: var(--z-drawer); width: min(90vw, 400px); min-height: 0; overflow: hidden; background: var(--surface); box-shadow: var(--elev-2); }
.side-sheet--left { left: 0; }
.side-sheet--right { right: 0; }
</style>

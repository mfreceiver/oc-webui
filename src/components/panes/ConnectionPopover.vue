<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ApiMode } from '../../api/protocol'
import type { SseState } from '../../sse/connect'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import ConnectionDiagnostics from './ConnectionDiagnostics.vue'
import { IconSync } from '../chat/icons'

const props = defineProps<{
  open: boolean
  anchor: HTMLElement | null
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
  mode: ApiMode
  wireVersion: number
}>()
const emit = defineEmits<{ close: []; reconnect: [] }>()

const panel = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({})

function position(): void {
  if (!props.open || props.anchor === null) return
  const rect = props.anchor.getBoundingClientRect()
  const width = Math.min(360, window.innerWidth - 16)
  const height = panel.value?.offsetHeight ?? 360
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
  const below = rect.bottom + 8
  const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 8)
  style.value = { left: `${left}px`, top: `${top}px`, width: `${width}px` }
}

function onPointer(event: PointerEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (panel.value?.contains(target) || props.anchor?.contains(target)) return
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  close()
}

function close(): void {
  emit('close')
  void nextTick(() => props.anchor?.focus())
}

function onViewportChange(): void {
  close()
}

function install(): void {
  document.addEventListener('pointerdown', onPointer)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)
}

function uninstall(): void {
  document.removeEventListener('pointerdown', onPointer)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
}

watch(
  () => props.open,
  async (open) => {
    uninstall()
    if (!open) return
    await nextTick()
    position()
    install()
  },
  { immediate: true },
)

onBeforeUnmount(uninstall)
</script>

<template>
  <Teleport to="body">
    <section
      v-if="open"
      ref="panel"
      class="connection-popover"
      data-testid="connection-popover"
      :style="style"
      aria-label="连接状态"
    >
      <ConnectionDiagnostics
        :sse="sse"
        :token-diagnostics="tokenDiagnostics"
        :mode="mode"
        :wire-version="wireVersion"
      />
      <button type="button" class="connection-popover__reconnect" data-testid="connection-reconnect" @click="emit('reconnect')">
        <!-- Wave 3 F4：Material `sync`。 -->
        <IconSync :size="14" />重新连接
      </button>
    </section>
  </Teleport>
</template>

<style scoped>
.connection-popover { position: fixed; z-index: 1200; max-height: calc(100vh - 16px); overflow: auto; padding: 10px; border: 1px solid var(--outline-variant); border-radius: 12px; background: var(--surface); color: var(--on-surface); box-shadow: 0 14px 38px rgb(0 0 0 / 24%); }
.connection-popover__reconnect { display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: 100%; margin-top: 8px; padding: 9px 12px; border-radius: 8px; background: var(--primary); color: var(--on-primary); font-weight: 600; }
</style>

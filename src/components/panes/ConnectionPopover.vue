<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ActionInfo } from '../../api/contracts'
import type { WorkspaceSsePresentation } from '../../features/workspace/useWorkspacePresentation'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import ConnectionDiagnostics from './ConnectionDiagnostics.vue'
import ActionsMenu from './ActionsMenu.vue'
import SystemSettings from './SystemSettings.vue'

const props = defineProps<{
  open: boolean
  anchor: HTMLElement | null
  sse: WorkspaceSsePresentation
  tokenDiagnostics: TokenStreamDiagnostics | null
}>()
const emit = defineEmits<{
  close: []
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
  /** 浏览类操作选择——ActionsMenu 上抛（上层关闭浮窗并打开 ActionResultDialog）。 */
  action: [action: ActionInfo]
}>()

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
  // DialogShell 弹窗（ActionsMenu 确认模态等）Teleport 到 body、不在 panel DOM 内——
  // 弹窗内的点击（执行/取消按钮、结果文本）不是「窗外点击」，不关闭浮窗。
  if (target instanceof Element && target.closest('.dialog-shell') !== null) return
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
      />
      <ActionsMenu
        :open="open"
        @toast="(message, variant) => emit('toast', message, variant)"
        @action="(action) => emit('action', action)"
      />
      <SystemSettings />
    </section>
  </Teleport>
</template>

<style scoped>
.connection-popover { position: fixed; z-index: var(--z-popover); max-height: calc(100vh - 16px); overflow: auto; padding: var(--sp-2); border: 1px solid var(--outline-variant); border-radius: var(--r-md); background: var(--surface); color: var(--on-surface); box-shadow: var(--shadow-popover); }
</style>

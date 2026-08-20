<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { IconArchive, IconContentCopy, IconDelete } from '../chat/icons'

const props = defineProps<{
  open: boolean
  anchor: HTMLElement | null
  sessionId: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  close: []
  action: [action: 'archive' | 'delete']
  toast: [message: string]
}>()

const menuEl = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({})

function position(): void {
  if (!props.open || props.anchor === null) return
  const rect = props.anchor.getBoundingClientRect()
  const width = 216
  const height = menuEl.value?.offsetHeight ?? 132
  const gap = 6
  const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
  const below = rect.bottom + gap
  const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - gap)
  style.value = { left: `${left}px`, top: `${top}px`, width: `${width}px` }
}

function close(): void {
  emit('close')
  void nextTick(() => props.anchor?.focus())
}

function onDocumentPointer(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (menuEl.value?.contains(target) || props.anchor?.contains(target)) return
  close()
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  close()
}

function install(): void {
  document.addEventListener('pointerdown', onDocumentPointer)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', close, true)
}

function uninstall(): void {
  document.removeEventListener('pointerdown', onDocumentPointer)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', close)
  window.removeEventListener('scroll', close, true)
}

watch(
  () => props.open,
  async (open) => {
    uninstall()
    if (!open) return
    await nextTick()
    position()
    install()
    menuEl.value?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
  },
  { immediate: true },
)

onBeforeUnmount(uninstall)

async function copySessionId(): Promise<void> {
  let copied = false
  let usedFallback = false
  try {
    await navigator.clipboard.writeText(props.sessionId)
    copied = true
  } catch {
    usedFallback = true
    const textarea = document.createElement('textarea')
    textarea.value = props.sessionId
    textarea.dataset.copyFallback = ''
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    } finally {
      textarea.remove()
    }
  }
  emit('toast', copied
    ? usedFallback ? '已通过兼容方式复制会话 ID' : '已复制会话 ID'
    : '复制会话 ID 失败')
  close()
}

function choose(action: 'archive' | 'delete'): void {
  if (props.disabled) return
  emit('action', action)
  close()
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuEl"
      class="session-action-menu"
      data-testid="session-action-menu"
      role="menu"
      :style="style"
    >
      <button type="button" role="menuitem" data-testid="session-action-copy" @click="copySessionId">
        <!-- Wave 3 F4：Material `content_copy` / `archive` / `delete`。 -->
        <IconContentCopy :size="16" />复制会话 ID
      </button>
      <button
        type="button"
        role="menuitem"
        data-testid="session-action-archive"
        :disabled="disabled"
        @click="choose('archive')"
      >
        <IconArchive :size="16" />归档…
      </button>
      <button
        type="button"
        role="menuitem"
        class="session-action-menu__danger"
        data-testid="session-action-delete"
        :disabled="disabled"
        @click="choose('delete')"
      >
        <IconDelete :size="16" />删除…
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.session-action-menu {
  position: fixed;
  z-index: var(--z-popover);
  display: grid;
  gap: 2px;
  padding: 8px;
  border: 1px solid var(--outline-variant);
  border-radius: 8px;
  background: var(--surface-raised);
  box-shadow: var(--shadow-popover);
}

.session-action-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 0;
  border-radius: 6px;
  padding: 9px 10px;
  background: transparent;
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.session-action-menu button:hover,
.session-action-menu button:focus-visible {
  background: var(--surface-hover);
  outline: none;
}

.session-action-menu button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.session-action-menu__danger {
  color: var(--error) !important;
}
</style>

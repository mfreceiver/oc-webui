<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { IconWarning } from '../chat/icons'

const props = defineProps<{
  open: boolean
  action: 'archive' | 'delete'
  sessionName: string
  childCount: number
  returnFocus?: HTMLElement | null
  busy?: boolean
}>()

const emit = defineEmits<{ close: []; confirm: [] }>()
const panelEl = ref<HTMLElement | null>(null)
const cancelEl = ref<HTMLButtonElement | null>(null)

function focusables(): HTMLElement[] {
  if (panelEl.value === null) return []
  return Array.from(
    panelEl.value.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
  )
}

function close(): void {
  if (props.busy) return
  emit('close')
  void nextTick(() => props.returnFocus?.focus())
}

function confirm(): void {
  if (props.busy) return
  emit('confirm')
  void nextTick(() => props.returnFocus?.focus())
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (event.key !== 'Tab') return
  const items = focusables()
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(
  () => props.open,
  async (open) => {
    window.removeEventListener('keydown', onKeydown)
    if (!open) return
    window.addEventListener('keydown', onKeydown)
    await nextTick()
    cancelEl.value?.focus()
  },
  { immediate: true },
)

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="session-confirm" data-testid="session-confirm-dialog" @mousedown.self="close">
      <section
        ref="panelEl"
        class="session-confirm__panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="`session-confirm-${action}`"
      >
        <h2 :id="`session-confirm-${action}`">{{ action === 'delete' ? '删除会话' : '归档会话' }}</h2>
        <p>
          确定要{{ action === 'delete' ? '删除' : '归档' }}
          <strong data-testid="session-confirm-name">{{ sessionName }}</strong> 吗？
        </p>
        <p v-if="childCount > 0" class="session-confirm__impact">
          <IconWarning :size="14" />将同时{{ action === 'delete' ? '删除' : '归档' }} {{ childCount }} 个子会话
        </p>
        <div class="session-confirm__actions">
          <button ref="cancelEl" type="button" data-testid="session-confirm-cancel" :disabled="busy" @click="close">取消</button>
          <button
            type="button"
            data-testid="session-confirm-ok"
            :class="{ 'session-confirm__btn--danger': action === 'delete' }"
            :disabled="busy"
            @click="confirm"
          >
            {{ busy ? '处理中…' : action === 'delete' ? '删除' : '归档' }}
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.session-confirm {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--scrim);
}

.session-confirm__panel {
  width: min(420px, 100%);
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  padding: 20px;
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: var(--shadow-modal);
}

.session-confirm__panel h2 { margin: 0 0 12px; font-size: 17px; }
.session-confirm__panel p { margin: 8px 0; color: var(--text-secondary); }
.session-confirm__impact { display: flex; align-items: center; gap: 4px; color: var(--warning) !important; }
.session-confirm__actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
.session-confirm__actions button { border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 14px; background: var(--surface-hover); color: var(--text-primary); cursor: pointer; }
.session-confirm__btn--danger { border-color: var(--error) !important; background: var(--error) !important; color: var(--on-error) !important; }
</style>

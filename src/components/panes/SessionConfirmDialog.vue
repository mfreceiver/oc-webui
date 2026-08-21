<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import DialogShell from '../DialogShell.vue'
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
const cancelEl = ref<HTMLButtonElement | null>(null)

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
  }
  // Tab/Shift+Tab 焦点圈闭由 DialogShell 提供（F-027）。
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
  <!-- F-027：遮罩/面板/圆角/焦点圈闭/z-index 迁入 DialogShell 共享壳。 -->
  <DialogShell
    :open="open"
    :labelled-by="`session-confirm-${action}`"
    testid="session-confirm-dialog"
    @request-close="close"
  >
    <h2 :id="`session-confirm-${action}`" class="session-confirm__title">{{ action === 'delete' ? '删除会话' : '归档会话' }}</h2>
    <p class="session-confirm__text">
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
  </DialogShell>
</template>

<style scoped>
.session-confirm__title { margin: 0 0 var(--sp-3); font-size: var(--fs-title); }
.session-confirm__text { margin: var(--sp-2) 0; color: var(--on-surface-variant); }
.session-confirm__impact { display: flex; align-items: center; gap: var(--sp-1); color: var(--state-warning-fg) !important; }
.session-confirm__actions { display: flex; justify-content: flex-end; gap: var(--sp-2); margin-top: var(--sp-5); }
.session-confirm__actions button { border: 1px solid var(--outline-variant); border-radius: var(--r-md); padding: var(--sp-2) var(--sp-4); background: var(--surface-hover); color: var(--on-surface); cursor: pointer; }
.session-confirm__btn--danger { border-color: var(--error) !important; background: var(--error) !important; color: var(--on-error) !important; }
</style>

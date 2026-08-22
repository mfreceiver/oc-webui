<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import DialogShell from '../DialogShell.vue'

const props = defineProps<{
  open: boolean
  initialTitle: string
  pending?: boolean
}>()

const emit = defineEmits<{
  confirm: [title: string]
  cancel: []
}>()

const inputEl = ref<HTMLInputElement | null>(null)
const title = ref(props.initialTitle)

watch(
  () => props.open,
  async (open) => {
    window.removeEventListener('keydown', onKeydown)
    if (!open) return
    window.addEventListener('keydown', onKeydown)
    title.value = props.initialTitle
    await nextTick()
    inputEl.value?.focus()
    inputEl.value?.select()
  },
  { immediate: true },
)

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    confirm()
    return
  }
}

function confirm(): void {
  const trimmed = title.value.trim()
  if (trimmed === '' || props.pending) return
  emit('confirm', trimmed)
}

function cancel(): void {
  if (props.pending) return
  emit('cancel')
}
</script>

<template>
  <!-- F-027：遮罩/面板/圆角/焦点圈闭/z-index 迁入 DialogShell 共享壳；
       Esc/Enter 语义与 pending 门控保留在本组件。 -->
  <DialogShell :open="open" labelled-by="rename-dialog-title" testid="rename-dialog" @request-close="cancel">
    <h2 id="rename-dialog-title" class="rename-dialog__title">重命名会话</h2>
    <input
      ref="inputEl"
      v-model="title"
      type="text"
      class="rename-dialog__input"
      data-testid="rename-dialog-input"
      maxlength="200"
      :disabled="pending"
      @keydown.stop
    />
    <div class="rename-dialog__actions">
      <button
        type="button"
        data-testid="rename-dialog-cancel"
        :disabled="pending"
        @click="cancel"
      >取消</button>
      <button
        type="button"
        data-testid="rename-dialog-confirm"
        :disabled="title.trim() === '' || pending"
        @click="confirm"
      >{{ pending ? '处理中…' : '确认' }}</button>
    </div>
  </DialogShell>
</template>

<style scoped>
.rename-dialog__title {
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-title);
}

.rename-dialog__input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  padding: var(--sp-3) var(--sp-3);
  background: var(--surface-c);
  color: var(--on-surface);
  font-size: var(--fs-body);
  outline: none;
}

.rename-dialog__input:focus {
  border-color: var(--primary);
}

.rename-dialog__input:disabled {
  opacity: var(--opacity-disabled);
}

.rename-dialog__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--sp-2);
  margin-top: var(--sp-5);
}

.rename-dialog__actions button {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  padding: var(--sp-2) var(--sp-4);
  background: var(--surface-hover);
  color: var(--on-surface);
  cursor: pointer;
}

.rename-dialog__actions button:disabled {
  cursor: not-allowed;
  opacity: var(--opacity-disabled);
}
</style>

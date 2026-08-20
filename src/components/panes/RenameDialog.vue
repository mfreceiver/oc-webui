<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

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
  <Teleport to="body">
    <div v-if="open" class="rename-dialog" data-testid="rename-dialog" @mousedown.self="cancel">
      <section class="rename-dialog__panel" role="dialog" aria-modal="true" aria-labelledby="rename-dialog-title">
        <h2 id="rename-dialog-title">重命名会话</h2>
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
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rename-dialog {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--scrim);
}

.rename-dialog__panel {
  width: min(420px, 100%);
  border: 1px solid var(--outline-variant);
  border-radius: 12px;
  padding: 20px;
  background: var(--surface-raised);
  color: var(--text-primary);
  box-shadow: var(--shadow-modal);
}

.rename-dialog__panel h2 {
  margin: 0 0 12px;
  font-size: 17px;
}

.rename-dialog__input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--outline-variant);
  border-radius: 8px;
  padding: 10px 12px;
  background: var(--surface-c);
  color: var(--text-primary);
  font-size: 14px;
  outline: none;
}

.rename-dialog__input:focus {
  border-color: var(--primary);
}

.rename-dialog__input:disabled {
  opacity: 0.6;
}

.rename-dialog__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}

.rename-dialog__actions button {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px 14px;
  background: var(--surface-hover);
  color: var(--text-primary);
  cursor: pointer;
}

.rename-dialog__actions button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
</style>

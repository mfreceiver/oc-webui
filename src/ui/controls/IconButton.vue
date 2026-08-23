<script setup lang="ts">
// v5 原语：图标按钮（--size-icon-button 40px 圆钮）。
// aria-label 必填（图标按钮无可读文本）；loading 态以全局 .spinner 替换图标
// 并禁用（aria-busy 标记在途）。
withDefaults(
  defineProps<{
    /** 图标按钮必配的可访问名称。 */
    ariaLabel: string
    loading?: boolean
    disabled?: boolean
  }>(),
  { loading: false, disabled: false },
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()
</script>

<template>
  <button
    type="button"
    class="icon-button"
    :aria-label="ariaLabel"
    :aria-busy="loading ? 'true' : undefined"
    :disabled="disabled || loading"
    data-testid="icon-button"
    @click="emit('click', $event)"
  >
    <span v-if="loading" class="spinner" aria-hidden="true" />
    <slot v-else name="icon" />
  </button>
</template>

<style scoped>
.icon-button {
  display: grid;
  place-items: center;
  width: var(--size-icon-button);
  height: var(--size-icon-button);
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}

.icon-button:hover:not(:disabled) {
  color: var(--on-surface);
  background: var(--surface-c);
}

.icon-button:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}
</style>

<script setup lang="ts">
// v5 原语：菜单项（role=menuitem）。语义化 select 事件 + 原生 click 冒泡皆可消费。
// danger：破坏性动作染 error 色（对齐 ActionsMenu 语义着色惯例）。
const props = withDefaults(
  defineProps<{
    disabled?: boolean
    danger?: boolean
  }>(),
  { disabled: false, danger: false },
)

const emit = defineEmits<{
  select: []
}>()
</script>

<template>
  <button
    type="button"
    role="menuitem"
    class="menu-item"
    :class="{ 'menu-item--danger': danger }"
    :disabled="disabled"
    data-testid="menu-item"
    @click="emit('select')"
  >
    <slot />
  </button>
</template>

<style scoped>
.menu-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: var(--control-height);
  padding: 0 var(--sp-2);
  border: 0;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--on-surface);
  font-size: var(--fs-body);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.menu-item:hover:not(:disabled),
.menu-item:focus-visible:not(:disabled) {
  background: var(--surface-hover);
}

.menu-item--danger {
  color: var(--error);
}

.menu-item:disabled {
  opacity: var(--opacity-disabled);
  cursor: default;
}
</style>

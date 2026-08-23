<script setup lang="ts">
// v5 原语：通用信息卡壳（ContextTab 三卡语义：section > h3 + body）。
// 视觉对齐 .context-card：outline-variant 边 / --r-md / --surface 底 / --sp-3 内距。
// title prop 或 header 槽（优先）；actions 槽贴标题行右侧；footer 槽可选。
const props = withDefaults(
  defineProps<{
    /** 卡片标题；与 header 槽互斥，header 槽优先。 */
    title?: string
    /** data-testid 转发。 */
    testid?: string
  }>(),
  { title: undefined, testid: undefined },
)
</script>

<template>
  <section class="surface-card" :data-testid="testid ?? 'surface-card'">
    <header v-if="props.title || $slots.header || $slots.actions" class="surface-card__header">
      <h3 class="surface-card__title">
        <slot name="header">{{ props.title }}</slot>
      </h3>
      <slot name="actions" />
    </header>
    <div class="surface-card__body">
      <slot />
    </div>
    <footer v-if="$slots.footer" class="surface-card__footer">
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped>
.surface-card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
  padding: var(--sp-3);
}

.surface-card__header {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-3);
}

.surface-card__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--on-surface);
  font-size: var(--fs-small);
  font-weight: var(--fw-semibold);
}

.surface-card__footer {
  margin-top: var(--sp-3);
  padding-top: var(--sp-3);
  border-top: 1px solid var(--outline-variant);
}
</style>

<script setup lang="ts">
// v5 原语：加载骨架行。视觉复刻 FilesTab .files-skeleton shimmer：
// 34px 行高 + 25%/50%/75% 渐变扫过 1.2s 循环，reduce-motion 关闭动画。
withDefaults(
  defineProps<{
    /** 行数。 */
    rows?: number
    /** 行高（px）。 */
    rowHeight?: number
    /** 无障碍播报文案。 */
    label?: string
  }>(),
  { rows: 3, rowHeight: 34, label: '正在加载' },
)
</script>

<template>
  <div class="skeleton-rows" role="status" :aria-label="label" data-testid="skeleton-rows">
    <span
      v-for="index in rows"
      :key="index"
      class="skeleton-rows__row"
      :style="{ height: `${rowHeight}px` }"
      data-testid="skeleton-row"
    />
  </div>
</template>

<style scoped>
.skeleton-rows {
  display: grid;
  gap: var(--sp-2);
}

.skeleton-rows__row {
  border-radius: var(--r-sm);
  background: linear-gradient(
    90deg,
    var(--surface-c) 25%,
    var(--surface-c-high) 50%,
    var(--surface-c) 75%
  );
  background-size: 200% 100%;
  animation: skeleton-rows-shimmer 1.2s linear infinite;
}

@keyframes skeleton-rows-shimmer {
  to {
    background-position: -200% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .skeleton-rows__row {
    animation: none;
  }
}
</style>

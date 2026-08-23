<script setup lang="ts">
// v5 原语：异步四态渲染器。status 单一真相：
// - loading → SkeletonRows（视觉参考 FilesTab shimmer）；
// - error → role=alert + errorMessage + 重试按钮（emit retry）；error 槽可覆盖；
// - empty → empty 槽（默认「暂无内容」文案）；
// - ready → default 槽。
import SkeletonRows from './SkeletonRows.vue'

withDefaults(
  defineProps<{
    status: 'loading' | 'error' | 'empty' | 'ready'
    errorMessage?: string
    /** loading 态骨架行数（默认 5，对齐 FilesTab）。 */
    skeletonRows?: number
    /** loading 态骨架行高 px（默认 34，对齐 FilesTab 行高）。 */
    skeletonRowHeight?: number
  }>(),
  { errorMessage: undefined, skeletonRows: 5, skeletonRowHeight: 34 },
)

const emit = defineEmits<{
  retry: []
}>()
</script>

<template>
  <div class="async-state" :data-status="status" data-testid="async-state">
    <SkeletonRows
      v-if="status === 'loading'"
      :rows="skeletonRows"
      :row-height="skeletonRowHeight"
    />
    <div
      v-else-if="status === 'error'"
      class="async-state__error"
      role="alert"
      data-testid="async-state-error"
    >
      <slot name="error" :message="errorMessage ?? '加载失败'">
        <p class="async-state__message" data-testid="async-state-message">
          {{ errorMessage ?? '加载失败' }}
        </p>
        <button
          type="button"
          class="async-state__retry"
          data-testid="async-state-retry"
          @click="emit('retry')"
        >
          重试
        </button>
      </slot>
    </div>
    <slot v-else-if="status === 'empty'" name="empty">
      <p class="async-state__empty" data-testid="async-state-empty">暂无内容</p>
    </slot>
    <slot v-else />
  </div>
</template>

<style scoped>
.async-state__error,
.async-state__empty {
  margin: var(--sp-5) var(--sp-2);
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
  text-align: center;
}

.async-state__message {
  margin: 0 0 var(--sp-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* 重试钮视觉对齐 FilesTab .files-error button */
.async-state__retry {
  min-height: 30px;
  padding: var(--sp-1) var(--sp-3);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--on-surface);
  cursor: pointer;
}
</style>

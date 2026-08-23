<script setup lang="ts">
// v5 原语：面板区段壳。视觉对齐 RecentSessionsSection/LinkedProjectsSection：
// 44px header（surface-band 底 + outline-variant 分隔线 + pane-title 排版）、
// 24px 圆形折叠钮（chevron_right 折叠 / expand_more 展开，Material 等价 path 内联，
// 不反向依赖 src/components 旧树）。
// - v-model:collapsed 折叠态由父层持有；折叠隐藏 body/notice/footer（v-show 保状态）。
// - notice 槽：条状提示（recent__notice 同款：caption + surface-c-high 底 + r-xs）。
// - loading/empty/error 委托 AsyncState（error 转发 retry）。
import { computed, useId } from 'vue'
import AsyncState from '../feedback/AsyncState.vue'

const props = withDefaults(
  defineProps<{
    title: string
    collapsed?: boolean
    loading?: boolean
    /** 非空字符串 → error 态展示并透传 retry。 */
    error?: string | null
    /** ready 且无内容时展示空态。 */
    empty?: boolean
  }>(),
  { collapsed: false, loading: false, error: null, empty: false },
)

const emit = defineEmits<{
  'update:collapsed': [value: boolean]
  retry: []
}>()

const bodyId = `pane-section-body-${useId()}`

const status = computed<'loading' | 'error' | 'empty' | 'ready'>(() => {
  if (props.loading) return 'loading'
  if (props.error) return 'error'
  if (props.empty) return 'empty'
  return 'ready'
})
</script>

<template>
  <section class="pane-section" data-testid="pane-section">
    <header class="pane-section__header">
      <h2 class="pane-section__title truncate-single" data-testid="pane-section-title">
        {{ title }}
      </h2>
      <div v-if="!collapsed" class="pane-section__actions">
        <slot name="actions" />
      </div>
      <button
        type="button"
        class="pane-section__collapse"
        :class="{ 'pane-section__collapse--collapsed': collapsed }"
        :aria-expanded="!collapsed"
        :aria-controls="bodyId"
        :aria-label="collapsed ? '展开区段' : '折叠区段'"
        :title="collapsed ? '展开区段' : '折叠区段'"
        data-testid="pane-section-collapse"
        @click="emit('update:collapsed', !collapsed)"
      >
        <svg
          v-if="collapsed"
          class="pane-section__collapse-icon"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
        </svg>
        <svg
          v-else
          class="pane-section__collapse-icon"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z" />
        </svg>
      </button>
    </header>

    <div v-show="!collapsed" :id="bodyId" class="pane-section__body" data-testid="pane-section-body">
      <div
        v-if="$slots.notice"
        class="pane-section__notice"
        data-testid="pane-section-notice"
      >
        <slot name="notice" />
      </div>
      <AsyncState :status="status" :error-message="error ?? undefined" @retry="emit('retry')">
        <!-- 消费方给了 empty 槽才透传；否则走 AsyncState 自带空态文案 -->
        <template v-if="$slots.empty" #empty>
          <slot name="empty" />
        </template>
        <slot />
      </AsyncState>
      <footer v-if="$slots.footer" class="pane-section__footer" data-testid="pane-section-footer">
        <slot name="footer" />
      </footer>
    </div>
  </section>
</template>

<style scoped>
.pane-section__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  height: 44px;
  padding: 0 var(--sp-4);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}

.pane-section__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--on-surface);
  font-size: var(--fs-body);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-label);
}

.pane-section__actions {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  margin-inline-start: auto;
}

.pane-section__collapse {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}

.pane-section__collapse:hover,
.pane-section__collapse[aria-expanded='true'] {
  color: var(--on-surface);
  background: var(--surface-c);
}

.pane-section__collapse--collapsed {
  transform: none;
}

.pane-section__body {
  display: block;
}

.pane-section__notice {
  margin: var(--sp-2) var(--sp-4) 0;
  padding: var(--sp-1) var(--sp-2);
  border-radius: var(--r-xs);
  background: var(--surface-c-high);
  color: var(--state-warning-fg);
  font-size: var(--fs-caption);
  line-height: var(--lh-body);
}

.pane-section__footer {
  padding: var(--sp-2) var(--sp-4);
  border-top: 1px solid var(--outline-variant);
}
</style>

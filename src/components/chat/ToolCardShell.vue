<script setup lang="ts">
// M4B（m4-plan §3）：工具卡片统一外壳——icon + title + subtitle + 状态徽标 +
// chevron + 默认 slot（正文摘要）。
// Lane F1：升级为唯一卡片基座：
//   - status 四态字面量 'success'|'error'|'running'|'pending'
//   - interactive 形态（button 根节点）
//   - cards share a readable 640px cap inside the 720px message column
import type { Component } from 'vue'
import { IconCheckCircle, IconChevronRight } from './icons'

type ToolIcon = Component | string
const props = withDefaults(
  defineProps<{
    icon: ToolIcon
    title: string
    subtitle?: string
    /** 四态徽标。 */
    status?: 'success' | 'error' | 'running' | 'pending' | null
    expanded?: boolean
    chevron?: boolean
    /** interactive 形态：根节点渲染 <button>，emit select。 */
    interactive?: boolean
    disabled?: boolean
  }>(),
  {
    subtitle: '', status: null, expanded: false, chevron: false,
    interactive: false, disabled: false,
  },
)

const emit = defineEmits<{ select: [] }>()

const STATUS_LABELS: Record<string, string> = {
  pending: '待运行',
  running: '运行中',
  error: '失败',
  success: '完成',
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}

function onClick(): void {
  if (props.interactive && !props.disabled) {
    emit('select')
  }
}
</script>

<template>
  <component
    :is="interactive ? 'button' : 'div'"
    class="tool-card"
    :class="{
      'tool-card--expanded': expanded,
      'tool-card--interactive': interactive,
    }"
    data-testid="tool-card"
    :disabled="interactive ? disabled : undefined"
    :aria-expanded="interactive ? expanded : undefined"
    @click="onClick"
  >
    <div class="tool-card__head">
      <span class="tool-card__icon tool-card__icon--fixed" aria-hidden="true">
        <component v-if="typeof icon !== 'string'" :is="icon" :size="14" />
        <template v-else>{{ icon }}</template>
      </span>
      <span class="tool-card__title" data-testid="tool-card-title">{{ title }}</span>
      <span v-if="subtitle" class="tool-card__subtitle" data-testid="tool-card-subtitle">{{ subtitle }}</span>
      <span v-if="$slots.meta" class="tool-card__meta" data-testid="tool-card-meta">
        <slot name="meta" />
      </span>
      <span
        v-if="status"
        class="tool-card__status"
        :class="`tool-card__status--${status}`"
        data-testid="tool-card-status"
      >
        <IconCheckCircle v-if="status === 'success'" :size="12" />
        <span v-else-if="status === 'running'" class="spinner" aria-hidden="true"></span>
        <span v-else-if="status === 'error'" class="tool-card__status-x" aria-hidden="true">✗</span>
        <span v-else-if="status === 'pending'" class="tool-card__status-dot" aria-hidden="true"></span>
        {{ statusLabel(status) }}</span
      >
      <!-- Wave 3 F4：Material `chevron_right`，展开态 CSS 旋转 90°（朝下）。 -->
      <IconChevronRight v-if="chevron" class="tool-card__chevron" :size="14" />
    </div>
    <div v-if="$slots.default" class="tool-card__body">
      <slot />
    </div>
  </component>
</template>

<style scoped>
/* §3.5 无边框工具卡：统一 640px 限宽，留出正文列的呼吸空间。 */
.tool-card {
  width: min(100%, 640px);
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  border-radius: var(--r-sm);
  padding: 6px 10px;
  color: var(--on-surface);
  text-align: left;
  font-size: inherit;
  font-family: inherit;
  border: none;
  cursor: default;
}
.tool-card--interactive {
  cursor: pointer;
}
.tool-card--interactive:hover {
  background: var(--surface-c);
}
.tool-card--interactive:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
.tool-card--interactive:disabled {
  cursor: default;
  opacity: 0.6;
}
.tool-card__head {
  display: flex;
  /* 标题换行只能撑高文本区；icon 始终从标题行顶端开始，避免展开时跳动。 */
  align-items: flex-start;
  gap: var(--sp-2);
  min-width: 0;
}
.tool-card__icon {
  flex: 0 0 var(--icon-xs);
  width: var(--icon-xs);
  height: var(--icon-xs);
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.tool-card__title {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-card--expanded .tool-card__title {
  white-space: normal;
  overflow-wrap: anywhere;
}
.tool-card__subtitle {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 36%;
  font-size: 13px;
  color: var(--on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tool-card__meta {
  flex: none;
  font-size: var(--fs-caption);
}
.tool-card__status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--fs-caption);
  padding: 1px 6px;
  border-radius: var(--r-pill);
  background: var(--surface-c-high);
  color: var(--on-surface-variant);
}
.tool-card__status--running { color: var(--state-warning-fg); }
.tool-card__status--error {
  color: var(--on-error-container);
  background: var(--error-container);
}
.tool-card__status--success { color: var(--state-success-fg); }
.tool-card__status--pending { color: var(--outline); }
.tool-card__status :deep(svg) { flex: none; }
.tool-card__status-x { font-size: 10px; }
.tool-card__status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border: 1.5px solid currentColor;
  border-radius: 50%;
}
.tool-card__chevron {
  flex: none;
  color: var(--on-surface-variant);
  transition: transform 200ms ease-out;
}
.tool-card--expanded .tool-card__chevron { transform: rotate(90deg); }
.tool-card__body {
  margin-top: 4px;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  display: grid;
  gap: 2px;
}
</style>

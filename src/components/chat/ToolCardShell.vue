<script setup lang="ts">
// M4B（m4-plan §3）：工具卡片统一外壳——icon + title + subtitle + 状态徽标 +
// chevron + 默认 slot（正文摘要）。纯展示：不持有选中/展开态。
// Wave 3 F4：icon 优先为 Material 组件（blocks.ts CATEGORY_ICONS / 覆写表提供）；
// 保留字符串回退以兼容外部调用方与旧协议测试 fixture。
import type { Component } from 'vue'
import { IconCheckCircle, IconChevronRight } from './icons'

type ToolIcon = Component | string
withDefaults(
  defineProps<{
    icon: ToolIcon
    title: string
    subtitle?: string
    /** thin skeleton part.state.status（pending/running/error/success）。 */
    status?: string | null
    expanded?: boolean
    chevron?: boolean
  }>(),
  { subtitle: '', status: null, expanded: false, chevron: false },
)

const STATUS_LABELS: Record<string, string> = {
  pending: '待运行',
  running: '运行中',
  error: '失败',
  success: '完成',
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status
}
</script>

<template>
  <div
    class="tool-card"
    :class="{ 'tool-card--expanded': expanded }"
    data-testid="tool-card"
  >
    <div class="tool-card__head">
      <span class="tool-card__icon" aria-hidden="true">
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
        :class="status ? `tool-card__status--${status}` : ''"
        data-testid="tool-card-status"
      >
        <!-- Wave 3 F4：完成态前缀 Material `check_circle`。 -->
        <IconCheckCircle v-if="status === 'success'" :size="12" />{{ statusLabel(status) }}</span
      >
      <!-- Wave 3 F4：Material `chevron_right`，展开态 CSS 旋转 90°（朝下）。 -->
      <IconChevronRight v-if="chevron" class="tool-card__chevron" :size="14" />
    </div>
    <div v-if="$slots.default" class="tool-card__body">
      <slot />
    </div>
  </div>
</template>

<style scoped>
/* §3.5 无边框单行工具卡：surfaceVariant 50% 透明底、6px 圆角、padding 6px 10px。 */
.tool-card {
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  border-radius: var(--r-sm);
  padding: 6px 10px;
  color: var(--on-surface);
}
.tool-card__head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
}
.tool-card__icon {
  flex: none;
  width: var(--icon-xs);
  height: var(--icon-xs);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.tool-card__title {
  flex: none;
  font-size: 13px;
  font-weight: 500;
}
.tool-card__subtitle {
  flex: 1;
  min-width: 0;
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
.tool-card__status :deep(svg) { flex: none; }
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

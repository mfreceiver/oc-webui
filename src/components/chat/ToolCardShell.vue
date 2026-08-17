<script setup lang="ts">
// M4B（m4-plan §3）：工具卡片统一外壳——icon + title + subtitle + 状态徽标 +
// chevron + 默认 slot（正文摘要）。纯展示：不持有选中/展开态。
withDefaults(
  defineProps<{
    icon: string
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
      <span class="tool-card__icon" aria-hidden="true">{{ icon }}</span>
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
        >{{ statusLabel(status) }}</span
      >
      <span v-if="chevron" class="tool-card__chevron" aria-hidden="true">{{
        expanded ? '▾' : '▸'
      }}</span>
    </div>
    <div class="tool-card__body">
      <slot />
    </div>
  </div>
</template>

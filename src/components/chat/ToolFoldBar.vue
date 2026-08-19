<script setup lang="ts">
// M4B（m4-plan §3）：折叠条——类别 icon + 计数（无文字标题，ocdroid §1 模式）。
// 纯受控组件：expanded 由父级持有，点击仅 emit toggle，不持有内部状态。
import { computed, type Component } from 'vue'
import { CATEGORY_ICONS, CATEGORY_LABELS, type FoldCategory } from '../../chat/blocks'
import { IconChevronRight } from './icons'

const props = defineProps<{
  /** 各类别计数（grouper FoldBlock.counts）。 */
  counts: Partial<Record<FoldCategory, number>>
  expanded: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{ toggle: [] }>()

const entries = computed(() => {
  const list: Array<{ category: FoldCategory; icon: Component; label: string; count: number }> = []
  for (const category of Object.keys(CATEGORY_ICONS) as FoldCategory[]) {
    const count = props.counts[category] ?? 0
    if (count > 0) {
      list.push({
        category,
        icon: CATEGORY_ICONS[category],
        label: CATEGORY_LABELS[category],
        count,
      })
    }
  }
  return list
})
</script>

<template>
  <button
    type="button"
    class="tool-fold-bar"
    :class="{ 'tool-fold-bar--expanded': expanded }"
    data-testid="tool-fold-bar"
    :aria-expanded="expanded"
    :disabled="disabled"
    @click="emit('toggle')"
  >
    <span
      v-for="e in entries"
      :key="e.category"
      class="tool-fold-bar__cat"
      :data-testid="`tool-fold-cat-${e.category}`"
      :title="`${e.label} × ${e.count}`"
    >
      <span class="tool-fold-bar__icon" aria-hidden="true"><component :is="e.icon" :size="14" /></span>
      <span class="tool-fold-bar__count">{{ e.count }}</span>
    </span>
    <!-- Wave 3 F4：Material `chevron_right`，展开态 CSS 旋转 90°（朝下）。 -->
    <IconChevronRight
      class="tool-fold-bar__chevron"
      :class="{ 'tool-fold-bar__chevron--open': expanded }"
      :size="14"
    />
  </button>
</template>

<style scoped>
/* §3.5 FoldBar：图标+计数单行，箭头旋转 200ms。 */
.tool-fold-bar {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  color: var(--on-surface-variant);
  font: inherit;
  font-size: var(--fs-small);
  cursor: pointer;
  text-align: left;
}
.tool-fold-bar:disabled { cursor: default; opacity: 0.6; }
.tool-fold-bar__cat {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}
.tool-fold-bar__icon { font-size: var(--fs-small); }
.tool-fold-bar__count { font-size: var(--fs-caption); font-weight: 500; }
.tool-fold-bar__chevron {
  margin-left: auto;
  transition: transform 200ms ease-out;
}
.tool-fold-bar__chevron--open { transform: rotate(90deg); }
</style>

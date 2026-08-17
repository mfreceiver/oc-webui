<script setup lang="ts">
// M4B（m4-plan §3）：折叠条——类别 icon + 计数（无文字标题，ocdroid §1 模式）。
// 纯受控组件：expanded 由父级持有，点击仅 emit toggle，不持有内部状态。
import { computed } from 'vue'
import { CATEGORY_ICONS, CATEGORY_LABELS, type FoldCategory } from '../../chat/blocks'

const props = defineProps<{
  /** 各类别计数（grouper FoldBlock.counts）。 */
  counts: Partial<Record<FoldCategory, number>>
  expanded: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{ toggle: [] }>()

const entries = computed(() => {
  const list: Array<{ category: FoldCategory; icon: string; label: string; count: number }> = []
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
      <span class="tool-fold-bar__icon" aria-hidden="true">{{ e.icon }}</span>
      <span class="tool-fold-bar__count">{{ e.count }}</span>
    </span>
    <span class="tool-fold-bar__chevron" aria-hidden="true">{{ expanded ? '▾' : '▸' }}</span>
  </button>
</template>

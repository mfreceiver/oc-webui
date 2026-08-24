<script setup lang="ts">
import { computed, ref } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import { IconAccountTree, IconEdit, IconExtension, IconFileOpen, IconSearch, IconTerminal } from '../../../components/chat/icons'
import type { ToolUiPart } from '../../../state/blocks'
import { buildToolCardViewModel, formatToolDuration } from './toolPresentation'

const props = defineProps<{ part: ToolUiPart }>()
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()
const expanded = ref(false)
const viewModel = computed(() => buildToolCardViewModel(props.part))
const duration = computed(() => formatToolDuration(viewModel.value.durationMs))
const icon = computed(() => ({
  read: IconFileOpen,
  search: IconSearch,
  edit: IconEdit,
  write: IconFileOpen,
  execute: IconTerminal,
  delegate: IconAccountTree,
  other: IconExtension,
})[props.part.toolCategory])
function toggle(): void {
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <div class="tool-part">
    <ToolCardShell
      :icon="icon"
      :title="viewModel.title"
      :subtitle="viewModel.summary"
      :status="viewModel.status"
      :expanded="expanded"
      chevron
      interactive
      @select="toggle"
    >
      <template v-if="duration" #meta>{{ duration }}</template>
      <template #detail>
        <div class="tool-detail">
          <dl v-if="viewModel.rows.length" class="tool-detail__rows">
            <div v-for="row in viewModel.rows" :key="row.label" class="tool-detail__row">
              <dt>{{ row.label }}</dt>
              <dd :class="{ 'is-code': row.code }">{{ row.value }}</dd>
            </div>
          </dl>
          <ul v-if="viewModel.files.length" class="tool-detail__files" data-testid="tool-detail-files">
            <li v-for="file in viewModel.files" :key="file.path">
              <code>{{ file.path }}</code>
              <span v-if="file.additions !== null || file.deletions !== null">+{{ file.additions ?? 0 }} -{{ file.deletions ?? 0 }}</span>
            </li>
          </ul>
          <ul v-if="viewModel.todos.length" class="tool-detail__todos" data-testid="tool-detail-todos">
            <li v-for="todo in viewModel.todos" :key="`${todo.content}:${todo.status}`">
              <span>{{ todo.content }}</span><small>{{ todo.status }}</small>
            </li>
          </ul>
          <pre v-if="viewModel.error" class="tool-detail__error" data-testid="tool-detail-error">{{ viewModel.error }}</pre>
          <pre v-if="viewModel.output" class="tool-detail__output" data-testid="tool-detail-output">{{ viewModel.output }}</pre>
        </div>
      </template>
    </ToolCardShell>
  </div>
</template>

<style scoped>
.tool-part { min-width: 0; }
.tool-detail { display: grid; gap: var(--sp-3); min-width: 0; }
.tool-detail__rows { display: grid; gap: var(--sp-2); margin: 0; }
.tool-detail__row { display: grid; grid-template-columns: minmax(72px, auto) minmax(0, 1fr); gap: var(--sp-2); }
.tool-detail__row dt { color: var(--on-surface-variant); }
.tool-detail__row dd { margin: 0; overflow-wrap: anywhere; }
.tool-detail__row dd.is-code { font-family: var(--font-mono); white-space: pre-wrap; }
.tool-detail__files,
.tool-detail__todos { display: grid; gap: var(--sp-2); margin: 0; padding: 0; list-style: none; }
.tool-detail__files li,
.tool-detail__todos li { display: flex; justify-content: space-between; gap: var(--sp-3); min-width: 0; }
.tool-detail__files code,
.tool-detail__todos span { min-width: 0; overflow-wrap: anywhere; }
.tool-detail__todos small { color: var(--on-surface-variant); white-space: nowrap; }
.tool-detail pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.tool-detail__error { color: var(--error); }
</style>

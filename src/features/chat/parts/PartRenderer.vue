<script setup lang="ts">
import { computed, type Component } from 'vue'
import type { UiPart } from '../../../state/blocks'
import GenericPartCard from './GenericPartCard.vue'
import ToolPartCard from './ToolPartCard.vue'
import UnknownPartCard from './UnknownPartCard.vue'
import { TOOL_PRESENTERS } from './presenters'

const props = defineProps<{ part: UiPart }>()
const emit = defineEmits<{ expanded: [payload: { partID: string; expanded: boolean }] }>()

const presenter = computed<Component | null>(() => {
  if (props.part.kind !== 'tool') return null
  return TOOL_PRESENTERS[props.part.toolCategory] ?? ToolPartCard
})
function reportExpanded(expanded: boolean): void {
  emit('expanded', { partID: props.part.id, expanded })
}
function reportDetails(event: Event): void {
  reportExpanded((event.currentTarget as HTMLDetailsElement).open)
}
</script>

<template>
  <p v-if="part.kind === 'text'" class="part-text">{{ part.text }}</p>
  <details v-else-if="part.kind === 'reasoning'" class="part-reasoning" @toggle="reportDetails">
    <summary>Reasoning</summary><p>{{ part.text }}</p>
  </details>
  <component :is="presenter" v-else-if="presenter" :part="part" @update:expanded="reportExpanded" />
  <GenericPartCard v-else-if="part.kind === 'patch' || part.kind === 'question' || part.kind === 'step'" :part="part" @update:expanded="reportExpanded" />
  <UnknownPartCard v-else :part="part" />
</template>

<style scoped>
.part-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
.part-reasoning { color: var(--on-surface-variant); font-size: var(--fs-small); }
.part-reasoning p { white-space: pre-wrap; }
</style>

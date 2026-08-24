<script setup lang="ts">
import { computed, onBeforeUnmount, ref, type Component } from 'vue'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../../markdown/renderer'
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
const highlighterReady = ref(false)
const handleHighlighterReady = (ready: boolean): void => { highlighterReady.value = ready }
if (props.part.kind === 'text' || props.part.kind === 'reasoning') onHighlighterReady(handleHighlighterReady)
onBeforeUnmount(() => offHighlighterReady(handleHighlighterReady))
const markdown = computed(() => {
  void highlighterReady.value
  return props.part.kind === 'text' || props.part.kind === 'reasoning' ? renderMarkdown(props.part.text) : ''
})
function reportExpanded(expanded: boolean): void {
  emit('expanded', { partID: props.part.id, expanded })
}
function reportDetails(event: Event): void {
  reportExpanded((event.currentTarget as HTMLDetailsElement).open)
}
</script>

<template>
  <p v-if="part.kind === 'text' && part.phase === 'live'" class="part-text">{{ part.text }}</p>
  <div v-else-if="part.kind === 'text'" class="part-markdown" v-html="markdown" />
  <details v-else-if="part.kind === 'reasoning'" class="part-reasoning" @toggle="reportDetails">
    <summary>Reasoning</summary>
    <p v-if="part.phase === 'live'">{{ part.text }}</p>
    <div v-else class="part-markdown" v-html="markdown" />
  </details>
  <component :is="presenter" v-else-if="presenter" :part="part" @update:expanded="reportExpanded" />
  <template v-else-if="part.kind === 'step'"></template>
  <GenericPartCard v-else-if="part.kind === 'patch' || part.kind === 'question'" :part="part" @update:expanded="reportExpanded" />
  <UnknownPartCard v-else :part="part" />
</template>

<style scoped>
.part-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
.part-reasoning { color: var(--on-surface-variant); font-size: var(--fs-small); }
.part-reasoning p { white-space: pre-wrap; }
.part-markdown { overflow-wrap: anywhere; line-height: 1.55; }
.part-markdown :deep(:first-child) { margin-top: 0; }
.part-markdown :deep(:last-child) { margin-bottom: 0; }
.part-markdown :deep(pre) { overflow: auto; padding: var(--sp-3); border-radius: var(--r-md); background: var(--surface-variant); }
</style>

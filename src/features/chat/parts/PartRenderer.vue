<script setup lang="ts">
import { computed, onBeforeUnmount, ref, type Component } from 'vue'
import { handleCodeCopyClick } from '../../../markdown/codeCopy'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../../markdown/renderer'
import type { UiPart } from '../../../state/blocks'
import FrameworkNoticeCard from './FrameworkNoticeCard.vue'
import GenericPartCard from './GenericPartCard.vue'
import StreamingText from './StreamingText.vue'
import SubAgentCard from './SubAgentCard.vue'
import ToolPartCard from './ToolPartCard.vue'
import UnknownPartCard from './UnknownPartCard.vue'
import { TOOL_PRESENTERS } from './presenters'

const props = withDefaults(defineProps<{ part: UiPart; directory?: string }>(), { directory: '/' })
const emit = defineEmits<{
  expanded: [payload: { partID: string; expanded: boolean }]
  navigateSubagent: [sessionID: string]
  streamUpdated: []
}>()

const presenter = computed<Component | null>(() => {
  if (props.part.kind !== 'tool') return null
  return TOOL_PRESENTERS[props.part.toolCategory] ?? ToolPartCard
})
const highlighterReady = ref(false)
const handleHighlighterReady = (ready: boolean): void => { highlighterReady.value = ready }
if (props.part.kind === 'reasoning') onHighlighterReady(handleHighlighterReady)
onBeforeUnmount(() => {
  if (props.part.kind === 'reasoning') offHighlighterReady(handleHighlighterReady)
})
const markdown = computed(() => {
  void highlighterReady.value
  return props.part.kind === 'reasoning' ? renderMarkdown(props.part.text) : ''
})
function reportExpanded(expanded: boolean): void {
  emit('expanded', { partID: props.part.id, expanded })
}
function reportDetails(event: Event): void {
  reportExpanded((event.currentTarget as HTMLDetailsElement).open)
}
function handleMarkdownClick(event: MouseEvent): void {
  handleCodeCopyClick(event)
}
</script>

<template>
  <StreamingText v-if="part.kind === 'text'" class="part-text-column" :text="part.text" :done="part.phase === 'settled'" @display-change="emit('streamUpdated')" />
  <details v-else-if="part.kind === 'reasoning'" class="part-reasoning" @toggle="reportDetails">
    <summary>Reasoning</summary>
    <p v-if="part.phase === 'live'">{{ part.text }}</p>
    <div v-else class="part-markdown markdown-content" v-html="markdown" @click="handleMarkdownClick" />
  </details>
  <component :is="presenter" v-else-if="presenter" class="part-card-column" :part="part" @update:expanded="reportExpanded" />
  <SubAgentCard v-else-if="part.kind === 'subagent'" class="part-card-column" :part="part" @select="emit('navigateSubagent', $event)" />
  <FrameworkNoticeCard v-else-if="part.kind === 'frameworkNotice'" class="part-card-column" :part="part" :directory="directory" @update:expanded="reportExpanded" />
  <template v-else-if="part.kind === 'step'"></template>
  <GenericPartCard v-else-if="part.kind === 'patch' || part.kind === 'question'" class="part-card-column" :part="part" @update:expanded="reportExpanded" />
  <UnknownPartCard v-else class="part-card-column" :part="part" />
</template>

<style scoped>
.part-text-column {
  min-width: 0;
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
}

.part-card-column {
  min-width: 0;
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
}

.part-text {
  min-width: 0;
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin: 0;
  margin-inline: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.55;
}

.part-reasoning {
  min-width: 0;
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}

.part-reasoning p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }

.part-markdown {
  min-width: 0;
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.part-markdown :deep(:first-child) { margin-top: 0; }
.part-markdown :deep(:last-child) { margin-bottom: 0; }
.part-markdown :deep(pre) { padding: var(--sp-3); border-radius: var(--r-md); background: var(--surface-variant); }
</style>

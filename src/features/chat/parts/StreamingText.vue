<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { handleCodeCopyClick } from '../../../markdown/codeCopy'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../../markdown/renderer'
import { useStreamPacer } from './useStreamPacer'

const props = defineProps<{ text: string; done: boolean }>()
const emit = defineEmits<{ displayChange: [] }>()
const text = toRef(props, 'text')
const done = toRef(props, 'done')
const { displayText } = useStreamPacer(text, done)
const bodyEl = ref<HTMLElement | null>(null)
const minHeight = ref(0)
const highlighterReady = ref(false)
let resizeObserver: ResizeObserver | null = null
let observedBody: HTMLElement | null = null

const handleHighlighterReady = (ready: boolean): void => { highlighterReady.value = ready }
onHighlighterReady(handleHighlighterReady)
const markdown = computed(() => {
  void highlighterReady.value
  return done.value ? renderMarkdown(displayText.value) : ''
})
const rootStyle = computed(() => minHeight.value > 0 ? { minHeight: `${minHeight.value}px` } : undefined)

watch([displayText, done], () => emit('displayChange'), { flush: 'post' })
function observeBody(element: HTMLElement | null): void {
  if (element === observedBody) return
  if (observedBody !== null) resizeObserver?.unobserve(observedBody)
  observedBody = element
  if (observedBody !== null) resizeObserver?.observe(observedBody)
}
watch(bodyEl, observeBody, { flush: 'post' })
onMounted(() => {
  if (bodyEl.value === null || typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(([entry]) => {
    const height = entry?.contentRect.height ?? 0
    if (height > minHeight.value) minHeight.value = height
  })
  observeBody(bodyEl.value)
})
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  observedBody = null
  offHighlighterReady(handleHighlighterReady)
})

function handleMarkdownClick(event: MouseEvent): void {
  handleCodeCopyClick(event)
}
</script>

<template>
  <div class="streaming-text" data-testid="streaming-text" :style="rootStyle">
    <p v-if="!done" ref="bodyEl" class="streaming-text__plain part-text" data-testid="streaming-plain">{{ displayText }}</p>
    <div v-else ref="bodyEl" class="streaming-text__markdown part-markdown markdown-content" data-testid="streaming-markdown" v-html="markdown" @click="handleMarkdownClick" />
  </div>
</template>

<style scoped>
.streaming-text { min-width: 0; max-width: min(100%, var(--chat-text-width, 880px)); }
.streaming-text__plain { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
.streaming-text__markdown { min-width: 0; max-width: 100%; overflow-wrap: anywhere; line-height: 1.55; }
.streaming-text__markdown :deep(:first-child) { margin-top: 0; }
.streaming-text__markdown :deep(:last-child) { margin-bottom: 0; }
.streaming-text__markdown :deep(pre) { padding: var(--sp-3); border-radius: var(--r-md); background: var(--surface-variant); }
</style>

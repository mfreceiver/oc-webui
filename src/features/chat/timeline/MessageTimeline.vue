<script setup lang="ts">
import { computed } from 'vue'
import type { SessionSnapshot } from '../../../state/domain'
import { buildBlocks } from '../../../state/blocks'
import AsyncState from '../../../ui/feedback/AsyncState.vue'
import PartRenderer from '../parts/PartRenderer.vue'
import { useTimelineScroll } from './useTimelineScroll'

const props = defineProps<{ snapshot: SessionSnapshot; loading: boolean; error: string | null }>()
const emit = defineEmits<{
  loadMore: []
  retry: []
  revert: [messageID: string]
  fork: [messageID: string]
  expanded: [messageID: string, expanded: boolean]
  navigateSubagent: [sessionID: string]
}>()
const revision = computed(() => props.snapshot.clock)
const status = computed(() => props.error !== null ? 'error' : props.loading && props.snapshot.order.length === 0 ? 'loading' : props.snapshot.order.length === 0 ? 'empty' : 'ready')
const messages = computed(() => props.snapshot.order.map((id) => props.snapshot.entities[id]).filter((item) => item !== undefined))
const messageCount = computed(() => messages.value.length)
const paginationCursor = computed(() => props.snapshot.nextCursor)
const timelineScroll = useTimelineScroll(revision, messageCount, paginationCursor, () => {
  if (props.snapshot.nextCursor === null || props.loading) return false
  emit('loadMore')
  return true
})
const isScrolling = computed(() => timelineScroll.isScrolling.value)
const showJumpButton = computed(() => timelineScroll.showJumpButton.value)
const jumpFading = computed(() => timelineScroll.jumpFading.value)
function setContainer(value: unknown): void {
  timelineScroll.container.value = value instanceof HTMLElement ? value : null
}
function setTopSentinel(value: unknown): void {
  timelineScroll.topSentinel.value = value instanceof HTMLElement ? value : null
}
function setBottomSentinel(value: unknown): void {
  timelineScroll.bottomSentinel.value = value instanceof HTMLElement ? value : null
}
function blocks(messageID: string) {
  const entity = props.snapshot.entities[messageID]
  if (entity === undefined) return []
  const parts = entity.partOrder.map((id) => entity.parts[id]).filter((part) => part !== undefined)
  const phase = props.snapshot.generation?.messageID === messageID && props.snapshot.generation.phase === 'streaming' ? 'live' : 'settled'
  return buildBlocks(parts, phase, entity.info.role)
}
type GenerationStatus = { label: string; spinning: boolean } | null
function generationStatus(messageID: string): GenerationStatus {
  const generation = props.snapshot.generation
  if (generation?.messageID !== messageID) return null
  if (props.snapshot.needsResync && generation.phase === 'streaming') return { label: 'Reconnecting…', spinning: true }
  if (generation.phase === 'streaming') return { label: 'Generating…', spinning: true }
  if (generation.phase === 'truncated') return { label: 'Response truncated', spinning: false }
  return null
}
const expandedParts = new Map<string, Set<string>>()
function setPartExpanded(messageID: string, partID: string, expanded: boolean): void {
  const parts = expandedParts.get(messageID) ?? new Set<string>()
  if (expanded) parts.add(partID)
  else parts.delete(partID)
  if (parts.size === 0) expandedParts.delete(messageID)
  else expandedParts.set(messageID, parts)
  emit('expanded', messageID, parts.size > 0)
}
defineExpose({ atBottom: timelineScroll.atBottom, scrollToBottom: timelineScroll.scrollToBottom })
</script>

<template>
  <section :ref="setContainer" class="timeline" :class="{ 'is-scrolling': isScrolling }" aria-label="Messages" @scroll="timelineScroll.onScroll">
    <div :ref="setTopSentinel" class="timeline__sentinel" aria-hidden="true" />
    <AsyncState :status="status" v-bind="error === null ? {} : { errorMessage: error }" @retry="emit('retry')">
      <template #empty><p class="timeline__empty">Start a conversation.</p></template>
      <article v-for="message in messages" :key="message.id" class="message" :class="`message--${message.info.role}`">
        <header class="message__head">
          <span class="message__author">
            <strong>{{ message.info.role === 'user' ? 'You' : 'Assistant' }}</strong>
            <span v-if="generationStatus(message.id)" class="message__generation" data-testid="generation-status">
              <span v-if="generationStatus(message.id)?.spinning" class="message__spinner" aria-hidden="true" />
              {{ generationStatus(message.id)?.label }}
            </span>
          </span>
          <span class="message__actions">
            <button v-if="message.info.role === 'user'" type="button" @click="emit('revert', message.id)">Revert</button>
            <button type="button" @click="emit('fork', message.id)">Fork</button>
          </span>
        </header>
        <div class="message__parts"><PartRenderer v-for="part in blocks(message.id)" :key="part.id" :part="part" @expanded="setPartExpanded(message.id, $event.partID, $event.expanded)" @navigate-subagent="emit('navigateSubagent', $event)" @stream-updated="timelineScroll.followContentGrowth" /></div>
      </article>
    </AsyncState>
    <div :ref="setBottomSentinel" class="timeline__sentinel" aria-hidden="true" />
    <div v-if="showJumpButton" class="timeline__jump-slot">
      <button
        type="button"
        class="timeline__jump"
        :class="{ 'is-fading': jumpFading }"
        data-testid="timeline-jump-latest"
        aria-label="Scroll to latest message"
        @click="timelineScroll.scrollToBottom('smooth')"
      >
        <span aria-hidden="true">↓</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.timeline {
  position: relative;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: var(--sp-5);
  scrollbar-gutter: stable;
  scroll-behavior: smooth;
}
/* Chromium 121+ gives non-auto standard properties precedence over WebKit
   pseudo-elements. Neutralize base.css's global thin value before styling. */
@supports selector(::-webkit-scrollbar) {
  .timeline { scrollbar-width: auto; scrollbar-color: auto; }
}
.timeline::-webkit-scrollbar { width: 8px; }
.timeline::-webkit-scrollbar-track { background: transparent; }
.timeline::-webkit-scrollbar-thumb {
  border: 2px solid transparent;
  border-radius: var(--r-pill);
  background: transparent;
  background-clip: padding-box;
}
.timeline:hover::-webkit-scrollbar-thumb,
.timeline.is-scrolling::-webkit-scrollbar-thumb { background-color: var(--outline-variant); }
@supports not selector(::-webkit-scrollbar) {
  .timeline { scrollbar-width: thin; scrollbar-color: transparent transparent; }
  .timeline:hover,
  .timeline.is-scrolling { scrollbar-color: var(--outline-variant) transparent; }
}
.timeline__sentinel { height: 1px; }
.timeline__empty { color: var(--on-surface-variant); text-align: center; margin: var(--sp-8); }
.message { width: 100%; min-width: 0; max-width: var(--chat-measure, 1080px); overflow-x: hidden; margin: 0 auto var(--sp-5); }
.message--user { padding: var(--sp-3); border-radius: var(--r-lg); background: var(--surface-c); }
.message__head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); margin-bottom: var(--sp-2); font-size: var(--fs-small); }
.message__author { display: inline-flex; align-items: center; gap: var(--sp-2); }
.message__generation { display: inline-flex; align-items: center; gap: var(--sp-1); color: var(--primary); font-size: var(--fs-tiny); font-weight: 600; }
.message__spinner { width: 12px; height: 12px; border: 2px solid color-mix(in srgb, var(--primary) 28%, transparent); border-top-color: var(--primary); border-radius: var(--r-pill); animation: generation-spin 800ms linear infinite; }
@keyframes generation-spin { to { transform: rotate(360deg); } }
.message__actions { display: flex; gap: var(--sp-1); }
.message__actions button { border: 0; background: transparent; color: var(--primary); cursor: pointer; font: inherit; }
.message__parts { display: grid; min-width: 0; gap: var(--sp-2); }
.timeline__jump-slot {
  position: sticky;
  z-index: 3;
  bottom: var(--sp-3);
  display: flex;
  justify-content: center;
  height: 0;
  pointer-events: none;
}
.timeline__jump {
  width: 64px;
  height: 64px;
  display: grid;
  place-items: center;
  margin-top: -64px;
  padding: 0;
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--on-surface);
  cursor: pointer;
  opacity: 1;
  pointer-events: auto;
  transition: opacity 300ms ease;
}
.timeline__jump span {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-pill);
  background: var(--surface-c);
  box-shadow: 0 2px 8px rgb(0 0 0 / 16%);
  font-size: 20px;
}
.timeline__jump.is-fading { opacity: 0; pointer-events: none; }
</style>

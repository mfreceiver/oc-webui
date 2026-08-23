<script setup lang="ts">
import { computed } from 'vue'
import type { SessionSnapshot } from '../../../state/domain'
import { buildBlocks } from '../../../state/blocks'
import AsyncState from '../../../ui/feedback/AsyncState.vue'
import PartRenderer from '../parts/PartRenderer.vue'
import { useTimelineScroll } from './useTimelineScroll'

const props = defineProps<{ snapshot: SessionSnapshot; loading: boolean; error: string | null }>()
const emit = defineEmits<{ loadMore: []; retry: []; revert: [messageID: string]; fork: [messageID: string]; expanded: [messageID: string, expanded: boolean] }>()
const revision = computed(() => props.snapshot.clock)
const scroll = useTimelineScroll(revision, () => { if (props.snapshot.nextCursor !== null && !props.loading) emit('loadMore') })
const status = computed(() => props.error !== null ? 'error' : props.loading && props.snapshot.order.length === 0 ? 'loading' : props.snapshot.order.length === 0 ? 'empty' : 'ready')
const messages = computed(() => props.snapshot.order.map((id) => props.snapshot.entities[id]).filter((item) => item !== undefined))
function blocks(messageID: string) {
  const entity = props.snapshot.entities[messageID]
  if (entity === undefined) return []
  const parts = entity.partOrder.map((id) => entity.parts[id]).filter((part) => part !== undefined)
  const phase = props.snapshot.generation?.messageID === messageID && props.snapshot.generation.phase === 'streaming' ? 'live' : 'settled'
  return buildBlocks(parts, phase)
}
function isLive(messageID: string): boolean {
  return props.snapshot.generation?.messageID === messageID && props.snapshot.generation.phase === 'streaming'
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
defineExpose({ scrollToBottom: scroll.scrollToBottom })
</script>

<template>
  <section ref="scroll.container" class="timeline" aria-label="Messages">
    <div ref="scroll.topSentinel" class="timeline__sentinel" aria-hidden="true" />
    <AsyncState :status="status" v-bind="error === null ? {} : { errorMessage: error }" @retry="emit('retry')">
      <template #empty><p class="timeline__empty">Start a conversation.</p></template>
      <article v-for="message in messages" :key="message.id" class="message" :class="`message--${message.info.role}`">
        <header class="message__head">
          <span class="message__author">
            <strong>{{ message.info.role === 'user' ? 'You' : 'Assistant' }}</strong>
            <span v-if="isLive(message.id)" class="message__live" data-testid="live-watermark">Live</span>
          </span>
          <span class="message__actions">
            <button v-if="message.info.role === 'user'" type="button" @click="emit('revert', message.id)">Revert</button>
            <button type="button" @click="emit('fork', message.id)">Fork</button>
          </span>
        </header>
        <div class="message__parts"><PartRenderer v-for="part in blocks(message.id)" :key="part.id" :part="part" @expanded="setPartExpanded(message.id, $event.partID, $event.expanded)" /></div>
      </article>
    </AsyncState>
    <div ref="scroll.bottomSentinel" class="timeline__sentinel" aria-hidden="true" />
  </section>
</template>

<style scoped>
.timeline { min-height: 0; overflow: auto; padding: var(--sp-5); scroll-behavior: smooth; }
.timeline__sentinel { height: 1px; }
.timeline__empty { color: var(--on-surface-variant); text-align: center; margin: var(--sp-8); }
.message { max-width: 860px; margin: 0 auto var(--sp-5); }
.message--user { padding: var(--sp-3); border-radius: var(--r-lg); background: var(--surface-c); }
.message__head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); margin-bottom: var(--sp-2); font-size: var(--fs-small); }
.message__author { display: inline-flex; align-items: center; gap: var(--sp-2); }
.message__live { color: var(--primary); font-size: var(--fs-tiny); font-weight: 600; }
.message__actions { display: flex; gap: var(--sp-1); }
.message__actions button { border: 0; background: transparent; color: var(--primary); cursor: pointer; font: inherit; }
.message__parts { display: grid; gap: var(--sp-2); }
</style>

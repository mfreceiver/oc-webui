<script setup lang="ts">
import { computed } from 'vue'
import type { MessageInfo } from '../../../api/contracts'
import type { SessionSnapshot } from '../../../state/domain'
import { buildBlocks, type UiPart } from '../../../state/blocks'
import { IconKeyboardArrowDown } from '../../../components/chat/icons'
import AsyncState from '../../../ui/feedback/AsyncState.vue'
import PartRenderer from '../parts/PartRenderer.vue'
import AssistantTimelineRow from './AssistantTimelineRow.vue'
import UserTimelineRow from './UserTimelineRow.vue'
import { useTimelineScroll } from './useTimelineScroll'

const props = withDefaults(
  defineProps<{ snapshot: SessionSnapshot; loading: boolean; error: string | null; directory?: string }>(),
  { directory: '/' },
)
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
const sessionID = computed(() => props.snapshot.sessionID)
const timelineScroll = useTimelineScroll(revision, messageCount, paginationCursor, sessionID, () => {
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
/** 复制用 markdown：仅正文 text part（跳过 reasoning/tool/框架通知占位），空段过滤后以空行连接。 */
function copyableMarkdown(messageID: string): string | null {
  const entity = props.snapshot.entities[messageID]
  if (entity === undefined) return null
  const text = entity.partOrder
    .map((id) => entity.parts[id])
    .filter((part): part is NonNullable<typeof part> => part !== undefined && part.kind === 'text')
    .map((part) => part.text?.trim() ?? '')
    .filter((text) => text !== '')
    .join('\n\n')
  return text === '' ? null : text
}
function userRowInfo(info: MessageInfo, index: number): MessageInfo {
  const nextInfo = messages.value[index + 1]?.info
  if (nextInfo?.role !== 'assistant') return info
  const result: MessageInfo = { ...info }
  if ((typeof info.agent !== 'string' || info.agent.trim() === '') && typeof nextInfo.agent === 'string') {
    result.agent = nextInfo.agent
  }
  if ((typeof info.modelID !== 'string' || info.modelID.trim() === '') && typeof nextInfo.modelID === 'string') {
    result.modelID = nextInfo.modelID
  }
  return result
}
function isFrameworkNoticeOnly(messageID: string): boolean {
  const messageBlocks = blocks(messageID)
  return messageBlocks.length > 0 && messageBlocks.every((part) => part.kind === 'frameworkNotice')
}
function isRenderableActualPart(part: UiPart): boolean {
  if (part.kind === 'step') return false
  if (part.kind === 'text' || part.kind === 'reasoning') return part.text.trim().length > 0
  return true
}
function hasRenderableActualContent(messageID: string): boolean {
  return blocks(messageID).some(isRenderableActualPart)
}
type GenerationStatus = { label: string; spinning: boolean } | null
function generationStatus(messageID: string): GenerationStatus {
  const generation = props.snapshot.generation
  if (generation?.messageID !== messageID) return null
  if (generation.phase === 'streaming' && !hasRenderableActualContent(messageID)) {
    return { label: '思考中…', spinning: true }
  }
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
      <div class="timeline__messages">
        <template v-for="(message, messageIndex) in messages" :key="message.id">
          <article
            v-if="isFrameworkNoticeOnly(message.id)"
            class="message message--framework-notice"
            data-testid="framework-notice-message"
          >
            <PartRenderer
              v-for="part in blocks(message.id)"
              :key="part.id"
              :part="part"
              :directory="directory"
              @expanded="setPartExpanded(message.id, $event.partID, $event.expanded)"
              @navigate-subagent="emit('navigateSubagent', $event)"
              @stream-updated="timelineScroll.followContentGrowth"
            />
          </article>
          <UserTimelineRow
            v-else-if="message.info.role === 'user'"
            class="message"
            :info="userRowInfo(message.info, messageIndex)"
            :directory="directory"
            :copy-markdown="copyableMarkdown(message.id)"
            @revert="emit('revert', $event)"
            @fork="emit('fork', $event)"
          >
            <PartRenderer v-for="part in blocks(message.id)" :key="part.id" :part="part" :directory="directory" @expanded="setPartExpanded(message.id, $event.partID, $event.expanded)" @navigate-subagent="emit('navigateSubagent', $event)" @stream-updated="timelineScroll.followContentGrowth" />
          </UserTimelineRow>
          <AssistantTimelineRow
            v-else
            class="message"
            :info="message.info"
            :directory="directory"
            :generation-status="generationStatus(message.id)"
            :copy-markdown="copyableMarkdown(message.id)"
          >
            <PartRenderer v-for="part in blocks(message.id)" :key="part.id" :part="part" :directory="directory" @expanded="setPartExpanded(message.id, $event.partID, $event.expanded)" @navigate-subagent="emit('navigateSubagent', $event)" @stream-updated="timelineScroll.followContentGrowth" />
          </AssistantTimelineRow>
        </template>
      </div>
    </AsyncState>
    <div :ref="setBottomSentinel" class="timeline__sentinel" aria-hidden="true" />
    <div v-if="showJumpButton" class="timeline__jump-slot">
      <button
        type="button"
        class="timeline__jump"
        :class="{ 'is-fading': jumpFading }"
        data-testid="timeline-jump-latest"
        aria-label="回到底部"
        @click="timelineScroll.scrollToBottom('smooth')"
      >
        <IconKeyboardArrowDown :size="18" aria-hidden="true" />
        <span class="timeline__jump-label">回到底部</span>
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
.timeline__messages { display: grid; gap: var(--sp-3); }
.message { width: 100%; min-width: 0; overflow-x: hidden; margin: 0 auto; }
.message--framework-notice { display: grid; gap: var(--sp-1); }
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
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  min-height: 40px;
  margin-top: -52px;
  padding: 0 var(--sp-3) 0 var(--sp-2);
  border: 1px solid color-mix(in srgb, var(--outline-variant) 80%, transparent);
  border-radius: var(--r-pill);
  background: color-mix(in srgb, var(--surface-c) 88%, transparent);
  color: var(--on-surface);
  box-shadow: var(--elev-1);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  font: inherit;
  font-size: var(--fs-small);
  font-weight: var(--fw-medium);
  cursor: pointer;
  opacity: 1;
  pointer-events: auto;
  transition:
    opacity 300ms ease,
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
}
.timeline__jump:hover {
  background: color-mix(in srgb, var(--surface-c-high) 94%, transparent);
  color: var(--primary);
  transform: translateY(-1px);
}
.timeline__jump:active { transform: translateY(0); }
.timeline__jump:focus-visible { outline: none; box-shadow: var(--elev-1), 0 0 0 2px var(--focus-ring-color); }
.timeline__jump-label { white-space: nowrap; }
.timeline__jump.is-fading { opacity: 0; pointer-events: none; }
</style>

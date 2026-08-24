<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import type { MessageInfo } from '../../../api/contracts'
import { directoryColor } from '../../../composables/useDirectoryColor'
import { IconCallSplit, IconContentCopy, IconUndo } from '../../../components/chat/icons'
import { useToast } from '../../../ui/feedback/useToast'
import { formatMessageTime } from './timelineMessageMeta'

export type UserTimelineInfo = Pick<MessageInfo, 'id' | 'time' | 'agent' | 'modelID'>

const props = withDefaults(
  defineProps<{ info: UserTimelineInfo; directory?: string; copyMarkdown?: string | null }>(),
  { directory: '/', copyMarkdown: null },
)
const emit = defineEmits<{
  revert: [messageID: string]
  fork: [messageID: string]
}>()

const toast = useToast()
async function copyContent(): Promise<void> {
  const text = props.copyMarkdown
  if (text === null || text === '') return
  try {
    await navigator.clipboard.writeText(text)
    toast.push('已复制正文（Markdown）', { kind: 'success' })
  } catch {
    toast.push('复制失败：剪贴板不可用', { kind: 'error' })
  }
}

const rowStyle = computed(() => ({ '--message-directory-color': directoryColor(props.directory) }))
const time = computed(() => formatMessageTime(props.info.time.created))
const metadata = computed(() => [props.info.agent, props.info.modelID]
  .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
  .join(' · '))
const COLLAPSED_HEIGHT = 320
const contentEl = ref<HTMLElement | null>(null)
const collapsible = ref(false)
const expanded = ref(false)
let resizeObserver: ResizeObserver | null = null

function measureContent(): void {
  const element = contentEl.value
  if (element === null) return
  collapsible.value = element.scrollHeight > COLLAPSED_HEIGHT
  if (!collapsible.value) expanded.value = false
}

function toggleContent(): void {
  expanded.value = !expanded.value
}

onMounted(() => {
  measureContent()
  void nextTick().then(measureContent)
  if (typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(measureContent)
  if (contentEl.value !== null) resizeObserver.observe(contentEl.value)
})

onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <article class="user-timeline-row" data-testid="user-timeline-row" tabindex="0" :style="rowStyle">
    <div class="user-timeline-row__bubble">
      <div
        ref="contentEl"
        class="user-timeline-row__content"
        :class="{ 'is-collapsed': collapsible && !expanded }"
        data-testid="user-message-content"
      >
        <slot />
      </div>
      <button
        v-if="collapsible"
        type="button"
        class="user-timeline-row__collapse-toggle"
        data-testid="user-message-collapse-toggle"
        :aria-expanded="expanded"
        @click="toggleContent"
      >
        {{ expanded ? '折叠' : '展开' }}
      </button>
    </div>
    <footer class="user-timeline-row__footer">
      <div class="user-timeline-row__actions" data-testid="message-actions">
        <button
          type="button"
          data-testid="message-copy-btn"
          aria-label="复制正文"
          title="复制正文（Markdown）"
          :disabled="copyMarkdown === null"
          @click="copyContent"
        >
          <IconContentCopy :size="14" />
        </button>
        <button
          type="button"
          data-testid="message-revert-btn"
          aria-label="Revert"
          title="Revert"
          @click="emit('revert', info.id)"
        >
          <IconUndo :size="14" />
        </button>
        <button
          type="button"
          data-testid="message-fork-btn"
          aria-label="Fork"
          title="Fork"
          @click="emit('fork', info.id)"
        >
          <IconCallSplit :size="14" />
        </button>
      </div>
      <span class="user-timeline-row__meta-line">
        <span v-if="metadata" data-testid="message-meta">{{ metadata }}</span>
        <span data-testid="message-time">{{ time }}</span>
      </span>
    </footer>
  </article>
</template>

<style scoped>
.user-timeline-row {
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-width: 0;
}

.user-timeline-row__bubble {
  display: grid;
  min-width: 0;
  width: fit-content;
  max-width: min(66%, var(--chat-text-width, 880px));
  gap: var(--sp-1);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-xl);
  border-top-right-radius: var(--r-xs);
  background: var(--surface-c);
  color: var(--on-surface);
}

.user-timeline-row__content {
  position: relative;
  min-width: 0;
}

.user-timeline-row__content.is-collapsed {
  max-height: 320px;
  overflow: hidden;
}

.user-timeline-row__content.is-collapsed::after {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 72px;
  background: linear-gradient(transparent, var(--surface-c));
  content: '';
  pointer-events: none;
}

.user-timeline-row__collapse-toggle {
  justify-self: end;
  border: 0;
  padding: var(--sp-1) var(--sp-2);
  color: var(--primary);
  background: transparent;
  font: inherit;
  font-size: var(--fs-small);
  cursor: pointer;
}

.user-timeline-row__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-1);
  margin-top: var(--sp-1);
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  font-variant-numeric: tabular-nums;
}

.user-timeline-row__meta-line {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--sp-1) var(--sp-2);
}

.user-timeline-row__actions {
  display: flex;
  gap: var(--sp-1);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity var(--dur-fast) ease, visibility 0s linear var(--dur-fast);
}

.user-timeline-row:hover .user-timeline-row__actions,
.user-timeline-row:focus-within .user-timeline-row__actions {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition-delay: 0s;
}

.user-timeline-row:focus-visible {
  outline: 2px solid var(--focus-ring-color);
  outline-offset: 2px;
}

.user-timeline-row__actions button {
  display: inline-grid;
  width: 28px;
  height: 28px;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--message-directory-color);
  cursor: pointer;
}

.user-timeline-row__actions button:disabled {
  cursor: default;
  opacity: 0.45;
}

.user-timeline-row__actions button:not(:disabled):hover,
.user-timeline-row__actions button:focus-visible { background: var(--surface-hover); }

@media (hover: none), (pointer: coarse) {
  .user-timeline-row__actions {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition-delay: 0s;
  }
}

@media (max-width: 560px) {
  .user-timeline-row__bubble {
    max-width: min(92%, var(--chat-text-width, 880px));
  }
}
</style>

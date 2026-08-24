<script setup lang="ts">
import { computed } from 'vue'
import type { MessageInfo } from '../../../api/contracts'
import { directoryColor } from '../../../composables/useDirectoryColor'
import { IconContentCopy } from '../../../components/chat/icons'
import { useToast } from '../../../ui/feedback/useToast'
import { formatMessageDuration, formatMessageTime } from './timelineMessageMeta'

const props = withDefaults(
  defineProps<{
    info: MessageInfo
    directory?: string
    generationStatus?: { label: string; spinning: boolean } | null
    copyMarkdown?: string | null
  }>(),
  { directory: '/', generationStatus: null, copyMarkdown: null },
)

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
const duration = computed(() => formatMessageDuration(props.info))
</script>

<template>
  <article
    class="assistant-timeline-row"
    data-testid="assistant-timeline-row"
    :style="rowStyle"
  >
    <div
      v-if="generationStatus"
      class="message__generation assistant-timeline-row__status"
      data-testid="generation-status"
    >
      <span v-if="generationStatus.spinning" class="message__spinner" aria-hidden="true" />
      {{ generationStatus.label }}
    </div>
    <div class="assistant-timeline-row__parts">
      <slot />
    </div>
    <footer class="assistant-timeline-row__footer">
      <span data-testid="message-time">
        {{ time }}<template v-if="duration"> · {{ duration }}</template>
      </span>
      <div class="assistant-timeline-row__actions" data-testid="message-actions">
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
      </div>
    </footer>
  </article>
</template>

<style scoped>
.assistant-timeline-row {
  width: 100%;
  max-width: var(--chat-text-width, 880px);
  margin-inline: auto;
  min-width: 0;
  padding-left: var(--sp-3);
  border-left: 2px solid var(--message-directory-color);
}

.assistant-timeline-row__status {
  margin-bottom: var(--sp-1);
}

.assistant-timeline-row__parts {
  display: grid;
  min-width: 0;
  gap: var(--sp-1);
}

.assistant-timeline-row__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sp-1) var(--sp-2);
  margin-top: var(--sp-1);
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  font-variant-numeric: tabular-nums;
}

.assistant-timeline-row__meta {
  opacity: 0.72;
}

/* copy 按钮：与 user 行 actions 同款 hover 显隐（触屏常显）。 */
.assistant-timeline-row__actions {
  display: flex;
  gap: var(--sp-1);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity var(--dur-fast) ease, visibility 0s linear var(--dur-fast);
}

.assistant-timeline-row:hover .assistant-timeline-row__actions,
.assistant-timeline-row:focus-within .assistant-timeline-row__actions {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition-delay: 0s;
}

.assistant-timeline-row__actions button {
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

.assistant-timeline-row__actions button:disabled {
  cursor: default;
  opacity: 0.45;
}

.assistant-timeline-row__actions button:not(:disabled):hover,
.assistant-timeline-row__actions button:focus-visible { background: var(--surface-hover); }

@media (hover: none), (pointer: coarse) {
  .assistant-timeline-row__actions {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition-delay: 0s;
  }
}

.message__generation {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  color: var(--primary);
  font-size: var(--fs-small);
  font-weight: var(--fw-semibold);
}

.message__spinner {
  width: 12px;
  height: 12px;
  border: 2px solid color-mix(in srgb, var(--primary) 28%, transparent);
  border-top-color: var(--primary);
  border-radius: var(--r-pill);
  animation: generation-spin 800ms linear infinite;
}

@keyframes generation-spin {
  to { transform: rotate(360deg); }
}
</style>

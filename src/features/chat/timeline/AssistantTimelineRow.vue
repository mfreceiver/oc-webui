<script setup lang="ts">
import { computed } from 'vue'
import type { MessageInfo } from '../../../api/contracts'
import { directoryColor } from '../../../composables/useDirectoryColor'
import { formatMessageDuration, formatMessageTime } from './timelineMessageMeta'

const props = withDefaults(
  defineProps<{
    info: MessageInfo
    directory?: string
    generationStatus?: { label: string; spinning: boolean } | null
  }>(),
  { directory: '/', generationStatus: null },
)

const rowStyle = computed(() => ({ '--message-directory-color': directoryColor(props.directory) }))
const metadata = computed(() => [props.info.agent, props.info.modelID].filter((value): value is string => Boolean(value)).join(' · '))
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
      <span v-if="metadata" class="assistant-timeline-row__meta" data-testid="message-meta">{{ metadata }}</span>
      <span data-testid="message-time">
        {{ time }}<template v-if="duration"> · {{ duration }}</template>
      </span>
    </footer>
  </article>
</template>

<style scoped>
.assistant-timeline-row {
  min-width: 0;
  padding-left: var(--sp-3);
  border-left: 3px solid var(--message-directory-color);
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

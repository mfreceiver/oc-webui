<script setup lang="ts">
import { computed } from 'vue'
import type { MessageInfo } from '../../../api/contracts'
import { formatMessageTime } from './timelineMessageMeta'

const props = defineProps<{ info: MessageInfo }>()
const emit = defineEmits<{
  revert: [messageID: string]
  fork: [messageID: string]
}>()

const time = computed(() => formatMessageTime(props.info.time.created))
</script>

<template>
  <article class="user-timeline-row" data-testid="user-timeline-row" tabindex="0">
    <div class="user-timeline-row__bubble">
      <slot />
    </div>
    <footer class="user-timeline-row__footer">
      <div class="user-timeline-row__actions" data-testid="message-actions">
        <button
          type="button"
          data-testid="message-revert-btn"
          aria-label="Revert from this message"
          @click="emit('revert', info.id)"
        >
          Revert
        </button>
        <button
          type="button"
          data-testid="message-fork-btn"
          aria-label="Fork before this message"
          @click="emit('fork', info.id)"
        >
          Fork
        </button>
      </div>
      <span data-testid="message-time">{{ time }}</span>
    </footer>
  </article>
</template>

<style scoped>
.user-timeline-row {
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
  padding: var(--sp-0) var(--sp-1);
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--primary);
  cursor: pointer;
  font: inherit;
}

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

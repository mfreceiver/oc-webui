<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { IconChevronRight, IconInfo } from '../../../components/chat/icons'
import { directoryColor } from '../../../composables/useDirectoryColor'
import { handleCodeCopyClick } from '../../../markdown/codeCopy'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../../markdown/renderer'
import type { FrameworkNoticeUiPart } from '../../../state/blocks'

const props = withDefaults(defineProps<{ part: FrameworkNoticeUiPart; directory?: string }>(), { directory: '/' })
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()
const expanded = ref(false)
const highlighterReady = ref(false)
const handleHighlighterReady = (ready: boolean): void => { highlighterReady.value = ready }
onHighlighterReady(handleHighlighterReady)
onBeforeUnmount(() => offHighlighterReady(handleHighlighterReady))
const bodyHtml = computed(() => {
  void highlighterReady.value
  return renderMarkdown(props.part.body)
})
const railStyle = computed(() => ({ '--message-directory-color': directoryColor(props.directory) }))
function toggle(): void {
  if (!props.part.body) return
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <section class="framework-notice" :style="railStyle" data-testid="framework-notice-card">
    <button
      type="button"
      class="framework-notice__header"
      :class="{ 'is-interactive': Boolean(part.body) }"
      :aria-expanded="part.body ? expanded : undefined"
      @click="toggle"
    >
      <IconInfo :size="14" class="framework-notice__icon" />
      <span class="framework-notice__copy">
        <strong class="framework-notice__title">{{ part.title }}</strong>
        <span v-if="part.subtitle" class="framework-notice__summary">{{ part.subtitle }}</span>
      </span>
      <IconChevronRight
        v-if="part.body"
        :size="14"
        class="framework-notice__chevron"
        :class="{ 'is-expanded': expanded }"
      />
    </button>
    <div
      v-if="expanded && part.body"
      class="framework-notice__body markdown-content"
      data-testid="framework-notice-body"
      v-html="bodyHtml"
      @click="handleCodeCopyClick"
    />
  </section>
</template>

<style scoped>
.framework-notice {
  min-width: 0;
  width: 100%;
  border-left: 3px solid var(--message-directory-color);
  padding-left: var(--sp-3);
}
.framework-notice__header {
  display: grid;
  width: 100%;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--sp-2);
  border: 0;
  padding: 0;
  color: inherit;
  background: transparent;
  text-align: left;
  font: inherit;
}
.framework-notice__header.is-interactive { cursor: pointer; }
.framework-notice__icon { margin-top: 2px; color: var(--state-success-fg); }
.framework-notice__copy { display: grid; min-width: 0; gap: var(--sp-1); }
.framework-notice__title { font-size: var(--fs-small); font-weight: 600; }
.framework-notice__summary { color: var(--on-surface-variant); font-size: var(--fs-small); }
.framework-notice__chevron { margin-top: 2px; transition: transform 160ms ease; }
.framework-notice__chevron.is-expanded { transform: rotate(90deg); }
.framework-notice__body { margin-top: var(--sp-2); overflow-wrap: anywhere; }
</style>

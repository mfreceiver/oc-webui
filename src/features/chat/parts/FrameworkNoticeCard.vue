<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import { IconInfo } from '../../../components/chat/icons'
import { handleCodeCopyClick } from '../../../markdown/codeCopy'
import { offHighlighterReady, onHighlighterReady, renderMarkdown } from '../../../markdown/renderer'
import type { FrameworkNoticeUiPart } from '../../../state/blocks'

const props = defineProps<{ part: FrameworkNoticeUiPart }>()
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
function toggle(): void {
  if (!props.part.body) return
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <div class="framework-notice" data-testid="framework-notice-card">
    <ToolCardShell
      :icon="IconInfo"
      :title="part.title"
      :subtitle="part.subtitle"
      :status="part.status"
      :expanded="expanded"
      :interactive="Boolean(part.body)"
      :chevron="Boolean(part.body)"
      @select="toggle"
    >
      <template #detail>
        <div
          class="framework-notice__body markdown-content"
          data-testid="framework-notice-body"
          v-html="bodyHtml"
          @click="handleCodeCopyClick"
        />
      </template>
    </ToolCardShell>
  </div>
</template>

<style scoped>
.framework-notice { min-width: 0; }
.framework-notice__body { overflow-wrap: anywhere; }
</style>

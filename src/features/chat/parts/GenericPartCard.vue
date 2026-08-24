<script setup lang="ts">
import { computed, ref, type Component } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import { IconAccountTree, IconEdit, IconHelpOutline } from '../../../components/chat/icons'
import type { PatchUiPart, QuestionUiPart, StepUiPart } from '../../../state/blocks'

const props = defineProps<{ part: PatchUiPart | QuestionUiPart | StepUiPart }>()
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()
const expanded = ref(false)
const icon = computed<Component>(() => {
  if (props.part.kind === 'patch') return IconEdit
  if (props.part.kind === 'question') return IconHelpOutline
  return IconAccountTree
})
function toggle(): void {
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <ToolCardShell
    :icon="icon"
    :title="part.kind === 'patch' ? 'Patch' : part.kind === 'question' ? 'Question' : 'Step'"
    :subtitle="part.kind === 'patch' ? `${part.filesTotal ?? part.files.length} files` : ''"
    :status="part.phase === 'live' ? 'running' : 'success'"
    :expanded="expanded"
    chevron
    interactive
    @select="toggle"
  >
    <pre v-if="part.state">{{ part.state }}</pre>
    <ul v-if="part.kind === 'patch'"><li v-for="file in part.files" :key="file.path">{{ file.path }}</li></ul>
  </ToolCardShell>
</template>

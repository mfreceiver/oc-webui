<script setup lang="ts">
import { ref } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import type { PatchUiPart, QuestionUiPart, StepUiPart } from '../../../state/blocks'

defineProps<{ part: PatchUiPart | QuestionUiPart | StepUiPart }>()
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()
const expanded = ref(false)
function toggle(): void {
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <ToolCardShell
    icon="·"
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

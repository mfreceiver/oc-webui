<script setup lang="ts">
import { computed, ref } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import type { ToolUiPart } from '../../../state/blocks'

const props = defineProps<{ part: ToolUiPart }>()
const emit = defineEmits<{ 'update:expanded': [expanded: boolean] }>()
const expanded = ref(false)
const status = computed(() => props.part.phase === 'live' ? 'running' : 'success')
function toggle(): void {
  expanded.value = !expanded.value
  emit('update:expanded', expanded.value)
}
</script>

<template>
  <ToolCardShell
    icon="›"
    :title="part.toolName ?? 'Tool'"
    :subtitle="part.toolCategory"
    :status="status"
    :expanded="expanded"
    chevron
    interactive
    @select="toggle"
  >
    <pre v-if="part.state">{{ part.state }}</pre>
  </ToolCardShell>
</template>

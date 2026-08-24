<script setup lang="ts">
import { computed } from 'vue'
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import { IconAccountTree } from '../../../components/chat/icons'
import type { SubagentUiPart } from '../../../state/blocks'

const props = defineProps<{ part: SubagentUiPart }>()
const emit = defineEmits<{ select: [sessionID: string] }>()
const subtitle = computed(() => props.part.summary || props.part.description)
const duration = computed(() => props.part.durationMs === null ? '' : `${(props.part.durationMs / 1000).toFixed(1)}s`)
</script>

<template>
  <div class="subagent-card" data-testid="subagent-card">
    <ToolCardShell
      :icon="IconAccountTree"
      :title="part.agentName"
      :subtitle="subtitle"
      :status="part.status"
      :interactive="part.sessionID !== null"
      :disabled="part.sessionID === null"
      :chevron="part.sessionID !== null"
      @select="part.sessionID !== null && emit('select', part.sessionID)"
    >
      <template v-if="duration" #meta>{{ duration }}</template>
    </ToolCardShell>
  </div>
</template>

<style scoped>
.subagent-card { min-width: 0; }
</style>

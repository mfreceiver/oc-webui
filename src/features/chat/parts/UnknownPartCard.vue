<script setup lang="ts">
import ToolCardShell from '../../../components/chat/ToolCardShell.vue'
import type { UiPart } from '../../../state/blocks'

defineProps<{ part: UiPart }>()
</script>

<template>
  <ToolCardShell icon="?" :title="`Unsupported part: ${part.kind}`" :subtitle="part.id">
    <pre>{{ part }}</pre>
  </ToolCardShell>
</template>

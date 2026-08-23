<script setup lang="ts">
import ChatTopBar from '../../components/chat/ChatTopBar.vue'
import type { ContextUsage } from '../../components/panes/UsageRing.vue'
import { useWorkspacePaneController } from './useWorkspacePaneController'

defineProps<{
  title: string
  fullTitle?: string
  contextUsage?: ContextUsage | null
}>()

const panes = useWorkspacePaneController()
</script>

<template>
  <ChatTopBar
    :title="title"
    :full-title="fullTitle ?? title"
    show-left-toggle
    show-right-toggle
    :context-usage="contextUsage ?? null"
    @toggle-left="panes.toggleLeft"
    @toggle-right="panes.toggleRight"
  />
</template>

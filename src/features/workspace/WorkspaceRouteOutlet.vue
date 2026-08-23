<script setup lang="ts">
import { computed, inject } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import GlobalErrorRegion from './GlobalErrorRegion.vue'
import { WORKSPACE_CONTROLLERS } from './useWorkspaceControllers'

const route = useRoute()
const workspace = inject(WORKSPACE_CONTROLLERS)
if (workspace === undefined) throw new Error('WorkspaceRouteOutlet requires WorkspaceControllers')
const errorStore = workspace.errors
const routeViewKey = computed(() => {
  const sessionID = route.params.sessionId
  if (typeof sessionID !== 'string') return String(route.name ?? route.path)
  const directory = typeof route.query.directory === 'string' ? route.query.directory : ''
  return `${directory}\u0000${sessionID}`
})
const directory = computed(() => typeof route.query.directory === 'string' ? route.query.directory : '')
const workspaceErrors = computed(() => directory.value === '' ? [] : errorStore.workspace(directory.value))
const applicationErrors = computed(() => errorStore.snapshot.value.applicationErrors)
function dismissError(eventID: string): void {
  errorStore.dismiss(eventID)
}
</script>

<template>
  <GlobalErrorRegion
    :workspace-errors="workspaceErrors"
    :application-errors="applicationErrors"
    @dismiss="dismissError"
  />
  <RouterView v-slot="{ Component }">
    <component :is="Component" :key="routeViewKey" />
  </RouterView>
</template>

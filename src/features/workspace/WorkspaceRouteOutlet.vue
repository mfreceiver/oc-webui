<script setup lang="ts">
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'

const route = useRoute()
const routeViewKey = computed(() => {
  const sessionID = route.params.sessionId
  if (typeof sessionID !== 'string') return String(route.name ?? route.path)
  const directory = typeof route.query.directory === 'string' ? route.query.directory : ''
  return `${directory}\u0000${sessionID}`
})
</script>

<template>
  <RouterView v-slot="{ Component }">
    <component :is="Component" :key="routeViewKey" />
  </RouterView>
</template>

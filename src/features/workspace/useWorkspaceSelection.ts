import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

export function useWorkspaceSelection() {
  const route = useRoute()
  const router = useRouter()
  const sessionID = computed(() => typeof route.params.sessionId === 'string' ? route.params.sessionId : null)
  const directory = computed(() => typeof route.query.directory === 'string' && route.query.directory.trim() !== '' ? route.query.directory : null)

  async function select(payload: { id: string; directory: string }): Promise<void> {
    await router.push({ name: 'session-chat', params: { sessionId: payload.id }, query: { directory: payload.directory } })
  }
  async function clear(): Promise<void> { await router.push({ name: 'workspace-empty' }) }
  return { sessionID, directory, select, clear }
}

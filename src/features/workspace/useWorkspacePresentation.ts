import { computed } from 'vue'
import type { SseAdapter } from '../../sse/adapter'

export interface WorkspaceSsePresentation {
  connected: boolean
  status: 'connecting' | 'connected' | 'error'
  epoch: string | null
  lastEventAt: number | null
  lastError: string | null
}

export function useWorkspacePresentation(control: SseAdapter) {
  const sse = computed<WorkspaceSsePresentation>(() => ({
    connected: control.state.connected,
    status: control.state.phase === 'connected' ? 'connected' : control.state.phase === 'connecting' ? 'connecting' : 'error',
    epoch: control.state.epoch,
    lastEventAt: control.state.lastEventAt,
    lastError: control.state.lastError?.message ?? null,
  }))

  return { sse }
}

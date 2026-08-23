import { computed } from 'vue'
import type { SseAdapter } from '../../sse2/adapter'
import type { SseState } from '../../sse/connect'

export function useWorkspacePresentation(control: SseAdapter) {
  const sse = computed<SseState>(() => ({
    connected: control.state.connected,
    status: control.state.phase === 'connected' ? 'connected' : control.state.phase === 'connecting' ? 'connecting' : 'error',
    heartbeatCount: 0,
    epoch: control.state.epoch,
    lastEventAt: control.state.lastEventAt,
    lastHeartbeatAt: null,
    lastError: control.state.lastError?.message ?? null,
    frames: [],
  }))

  return { sse }
}

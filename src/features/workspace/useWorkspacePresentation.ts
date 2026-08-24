import { computed, type ShallowRef } from 'vue'
import type { SseAdapter } from '../../sse/adapter'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'

export interface WorkspaceSsePresentation {
  connected: boolean
  status: 'connecting' | 'connected' | 'error'
  epoch: string | null
  lastEventAt: number | null
  lastError: string | null
}

export function useWorkspacePresentation(
  control: SseAdapter,
  tokenAdapter?: Readonly<ShallowRef<SseAdapter | null>>,
) {
  const sse = computed<WorkspaceSsePresentation>(() => ({
    connected: control.state.connected,
    status: control.state.phase === 'connected' ? 'connected' : control.state.phase === 'connecting' ? 'connecting' : 'error',
    epoch: control.state.epoch,
    lastEventAt: control.state.lastEventAt,
    lastError: control.state.lastError?.message ?? null,
  }))

  const tokenDiagnostics = computed<TokenStreamDiagnostics | null>(() => {
    const adapter = tokenAdapter?.value
    if (adapter === null || adapter === undefined) return null
    const phase = adapter.state.phase
    return {
      status: phase === 'connected'
        ? 'connected'
        : phase === 'connecting'
          ? 'connecting'
          : phase === 'backoff'
            ? 'error'
            : 'idle',
      heartbeatCount: 0,
      lastEventAt: adapter.state.lastEventAt,
    }
  })

  return { sse, tokenDiagnostics }
}

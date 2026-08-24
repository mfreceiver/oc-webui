import { onScopeDispose, reactive, readonly, type DeepReadonly } from 'vue'
import { decodeControlEvent, type ControlEvent } from './control'
import { createReplayStateMachine, type ReplayTarget } from './replay'
import {
  createSseStream,
  type SseConnectionPhase,
  type SseDiagnostic,
  type SseStreamFailure,
} from './stream'

export interface SseAdapterState {
  phase: SseConnectionPhase
  connected: boolean
  attempt: number
  retryInMs: number | null
  lastError: SseStreamFailure | null
  lastEventAt: number | null
  epoch: string | null
}

export type SseAdapterDiagnostic = SseDiagnostic | {
  type: 'listener-error'
  source: 'onEvent' | 'subscriber'
  eventType: ControlEvent['type']
  message: string
}

export interface SseAdapterOptions {
  target: ReplayTarget
  url?: string
  directory?: string
  autoConnect?: boolean
  onEvent?: (event: ControlEvent) => void
  onDiagnostics?: (diagnostic: SseAdapterDiagnostic) => void
  heartbeatTimeoutMs?: number
}

export interface SseAdapter {
  state: DeepReadonly<SseAdapterState>
  connect(): void
  dispose(): void
  subscribe(listener: (event: ControlEvent) => void): () => void
}

/** Thin Vue lifecycle/reactivity adapter; framing, replay and transport stay core-only. */
export function useSseAdapter(options: SseAdapterOptions): SseAdapter {
  const replay = createReplayStateMachine(options.target)
  const listeners = new Set<(event: ControlEvent) => void>()
  if (options.onEvent !== undefined) listeners.add(options.onEvent)

  function emitDiagnostic(diagnostic: SseAdapterDiagnostic): void {
    try {
      options.onDiagnostics?.(diagnostic)
    } catch {
      // Diagnostics are observational and must never control replay or reconnect state.
    }
  }

  function notify(listener: (event: ControlEvent) => void, event: ControlEvent): void {
    try {
      listener(event)
    } catch (error) {
      emitDiagnostic({
        type: 'listener-error',
        source: listener === options.onEvent ? 'onEvent' : 'subscriber',
        eventType: event.type,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const state = reactive<SseAdapterState>({
    phase: 'idle',
    connected: false,
    attempt: 0,
    retryInMs: null,
    lastError: null,
    lastEventAt: null,
    epoch: null,
  })

  const streamOptions: Parameters<typeof createSseStream>[0] = {
    target: options.target,
    replay,
    onEvent(frame): void {
      const event = decodeControlEvent(frame, options.target)
      state.lastEventAt = Date.now()
      state.epoch = replay.epoch
      if (event === null) return
      for (const listener of listeners) notify(listener, event)
    },
    onStatus(status): void {
      state.phase = status.phase
      state.connected = status.phase === 'connected'
      state.attempt = status.attempt
      state.retryInMs = status.retryInMs ?? null
      state.lastError = status.error ?? null
    },
  }
  if (options.url !== undefined) streamOptions.url = options.url
  if (options.directory !== undefined) streamOptions.directory = options.directory
  if (options.onDiagnostics !== undefined) streamOptions.onDiagnostics = emitDiagnostic
  if (options.heartbeatTimeoutMs !== undefined) streamOptions.heartbeatTimeoutMs = options.heartbeatTimeoutMs
  const stream = createSseStream(streamOptions)

  const adapter: SseAdapter = {
    state: readonly(state),
    connect(): void {
      stream.connect()
    },
    dispose(): void {
      stream.dispose()
      listeners.clear()
    },
    subscribe(listener: (event: ControlEvent) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  onScopeDispose(adapter.dispose)
  if (options.autoConnect === true) adapter.connect()
  return adapter
}

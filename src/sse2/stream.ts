import { clientIdentityHeaders } from '../api/clientIdentity'
import { createSseParser, SseProtocolError, type SseEvent } from './parser'
import type { ReplayStateMachine, ReplayTarget } from './replay'

export type SseConnectionPhase = 'idle' | 'connecting' | 'connected' | 'backoff' | 'disposed'

export interface SseStreamFailure {
  kind: 'network' | 'http' | 'content-type' | 'protocol' | 'idle-timeout' | 'eof'
  message: string
  at: number
  status?: number
}

export interface SseConnectionStatus {
  phase: SseConnectionPhase
  attempt: number
  retryInMs?: number
  error?: SseStreamFailure
}

export type SseDiagnostic =
  | { type: 'request'; url: string; attempt: number; hasCursor: boolean }
  | { type: 'frame'; event: string; hasId: boolean }
  | { type: 'retry'; delayMs: number; failure: SseStreamFailure }

export interface SseStreamOptions {
  target: ReplayTarget
  replay: ReplayStateMachine
  onEvent: (event: SseEvent) => void
  url?: string
  directory?: string
  headers?: HeadersInit
  fetch?: typeof fetch
  onStatus?: (status: SseConnectionStatus) => void
  onDiagnostics?: (diagnostic: SseDiagnostic) => void
  heartbeatTimeoutMs?: number
  initialRetryMs?: number
  maxRetryMs?: number
}

export interface SseStream {
  connect(): void
  dispose(): void
}

class StreamFailureError extends Error {
  readonly kind: SseStreamFailure['kind']
  readonly status: number | undefined

  constructor(kind: SseStreamFailure['kind'], message: string, status?: number) {
    super(message)
    this.name = 'StreamFailureError'
    this.kind = kind
    this.status = status
  }
}

function endpoint(target: ReplayTarget, override: string | undefined, directory: string | undefined): string {
  const base = override ?? (
    target.scope === 'global'
      ? '/slimapi/events'
      : `/slimapi/sessions/${encodeURIComponent(target.sessionID)}/stream`
  )
  const hashIndex = base.indexOf('#')
  const withoutHash = hashIndex === -1 ? base : base.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : base.slice(hashIndex)
  const separator = withoutHash.includes('?') ? '&' : '?'
  const params = new URLSearchParams()
  params.set('v', '4')
  if (directory !== undefined) params.set('directory', directory)
  return `${withoutHash}${separator}${params.toString()}${hash}`
}

function failure(error: unknown): SseStreamFailure {
  const at = Date.now()
  if (error instanceof StreamFailureError) {
    const result: SseStreamFailure = { kind: error.kind, message: error.message, at }
    if (error.status !== undefined) result.status = error.status
    return result
  }
  if (error instanceof SseProtocolError) return { kind: 'protocol', message: error.message, at }
  if (error instanceof Error) return { kind: 'network', message: error.message, at }
  return { kind: 'network', message: String(error), at }
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = window.setTimeout(done, ms)
    function done(): void {
      signal.removeEventListener('abort', done)
      window.clearTimeout(timer)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

function abortableRead(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    function aborted(): void {
      reject(signal.reason)
    }
    signal.addEventListener('abort', aborted, { once: true })
    void reader.read().then(
      (result) => {
        signal.removeEventListener('abort', aborted)
        resolve(result)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', aborted)
        reject(error)
      },
    )
  })
}

function contentType(response: Response): void {
  const mediaType = response.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (mediaType !== 'text/event-stream') {
    throw new StreamFailureError(
      'content-type',
      `expected Content-Type text/event-stream, received ${JSON.stringify(mediaType ?? null)}`,
    )
  }
}

/**
 * Fetch is required instead of EventSource because the v4 wire needs custom
 * X-Client-* headers plus explicit directory/v=4 request parameters.
 */
export function createSseStream(options: SseStreamOptions): SseStream {
  const fetchImpl = options.fetch ?? fetch
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 35_000
  const initialRetryMs = options.initialRetryMs ?? 1_000
  const maxRetryMs = options.maxRetryMs ?? 30_000
  if (heartbeatTimeoutMs <= 0) throw new RangeError('heartbeatTimeoutMs must be positive')
  if (initialRetryMs <= 0 || maxRetryMs < initialRetryMs) throw new RangeError('invalid retry interval bounds')

  let lifecycle: AbortController | null = null
  let activeRequest: AbortController | null = null

  function emitStatus(status: SseConnectionStatus): void {
    options.onStatus?.(status)
  }

  async function readConnection(
    attempt: number,
    lifecycleSignal: AbortSignal,
    onConnected: () => void,
  ): Promise<void> {
    const request = new AbortController()
    activeRequest = request
    const abortRequest = (): void => request.abort(lifecycleSignal.reason)
    lifecycleSignal.addEventListener('abort', abortRequest, { once: true })

    const baseHeaders = new Headers(clientIdentityHeaders())
    if (options.headers !== undefined) {
      new Headers(options.headers).forEach((value, key) => baseHeaders.set(key, value))
    }
    baseHeaders.set('Accept', 'text/event-stream')
    const headers = options.replay.beginConnection(baseHeaders)
    const url = endpoint(options.target, options.url, options.directory)
    options.onDiagnostics?.({ type: 'request', url, attempt, hasCursor: headers.has('Last-Event-ID') })

    let idleTimer: number | null = null
    let idleTimedOut = false
    const armWatchdog = (): void => {
      if (idleTimer !== null) window.clearTimeout(idleTimer)
      idleTimer = window.setTimeout(() => {
        idleTimedOut = true
        request.abort(new StreamFailureError('idle-timeout', `no SSE frame for ${heartbeatTimeoutMs}ms`))
      }, heartbeatTimeoutMs)
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    try {
      const response = await fetchImpl(url, { method: 'GET', headers, signal: request.signal })
      if (!response.ok) throw new StreamFailureError('http', `SSE request failed with HTTP ${response.status}`, response.status)
      contentType(response)
      if (response.body === null) throw new StreamFailureError('network', 'SSE response has no body')

      let connected = false
      const parser = createSseParser((event) => {
        armWatchdog()
        options.onDiagnostics?.({ type: 'frame', event: event.event, hasId: event.id !== undefined })
        options.replay.admit(event, options.onEvent)
        if (!connected) {
          connected = true
          onConnected()
          emitStatus({ phase: 'connected', attempt })
        }
      })

      reader = response.body.getReader()
      armWatchdog()
      while (!lifecycleSignal.aborted) {
        const result = await abortableRead(reader, request.signal)
        if (result.done) break
        parser.push(result.value)
      }
      if (idleTimedOut) throw new StreamFailureError('idle-timeout', `no SSE frame for ${heartbeatTimeoutMs}ms`)
      if (lifecycleSignal.aborted) return
      parser.finish()
      throw new StreamFailureError('eof', 'SSE response ended')
    } catch (error) {
      if (idleTimedOut) throw new StreamFailureError('idle-timeout', `no SSE frame for ${heartbeatTimeoutMs}ms`)
      if (lifecycleSignal.aborted) return
      throw error
    } finally {
      if (idleTimer !== null) window.clearTimeout(idleTimer)
      lifecycleSignal.removeEventListener('abort', abortRequest)
      if (reader !== null) {
        try {
          await reader.cancel()
        } catch {
          // The transport error that reached this finally block is authoritative.
        }
        reader.releaseLock()
      }
      if (activeRequest === request) activeRequest = null
    }
  }

  async function run(controller: AbortController): Promise<void> {
    let retryMs = initialRetryMs
    let attempt = 0
    while (!controller.signal.aborted) {
      attempt += 1
      emitStatus({ phase: 'connecting', attempt })
      try {
        await readConnection(attempt, controller.signal, () => {
          retryMs = initialRetryMs
        })
        if (controller.signal.aborted) break
      } catch (error) {
        if (controller.signal.aborted) break
        const currentFailure = failure(error)
        emitStatus({ phase: 'backoff', attempt, retryInMs: retryMs, error: currentFailure })
        options.onDiagnostics?.({ type: 'retry', delayMs: retryMs, failure: currentFailure })
        await abortableDelay(retryMs, controller.signal)
        retryMs = Math.min(maxRetryMs, retryMs * 2)
      }
    }
  }

  return {
    connect(): void {
      if (lifecycle !== null) return
      lifecycle = new AbortController()
      void run(lifecycle)
    },

    dispose(): void {
      if (lifecycle === null) return
      lifecycle.abort(new DOMException('SSE stream disposed', 'AbortError'))
      activeRequest?.abort(new DOMException('SSE stream disposed', 'AbortError'))
      lifecycle = null
      activeRequest = null
      emitStatus({ phase: 'disposed', attempt: 0 })
    },
  }
}

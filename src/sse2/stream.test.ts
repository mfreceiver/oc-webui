import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReplayStateMachine } from './replay'
import { createSseStream, type SseConnectionStatus } from './stream'

const encoder = new TextEncoder()
const EPOCH = '0123456789abcdef'

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function unavailable(): Response {
  return new Response('', { status: 503 })
}

describe('createSseStream', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses capped exponential reconnect delays', async () => {
    const statuses: SseConnectionStatus[] = []
    const fetchMock = vi.fn<typeof fetch>(async () => unavailable())
    const stream = createSseStream({
      target: { scope: 'global' },
      replay: createReplayStateMachine({ scope: 'global' }),
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
      fetch: fetchMock,
      initialRetryMs: 100,
      maxRetryMs: 400,
    })
    stream.connect()
    await flush()
    expect(statuses.at(-1)?.retryInMs).toBe(100)
    await vi.advanceTimersByTimeAsync(100)
    expect(statuses.at(-1)?.retryInMs).toBe(200)
    await vi.advanceTimersByTimeAsync(200)
    expect(statuses.at(-1)?.retryInMs).toBe(400)
    await vi.advanceTimersByTimeAsync(400)
    expect(statuses.at(-1)?.retryInMs).toBe(400)
    stream.dispose()
  })

  it('rejects a 200 response with a non-event-stream Content-Type', async () => {
    const statuses: SseConnectionStatus[] = []
    const stream = createSseStream({
      target: { scope: 'global' },
      replay: createReplayStateMachine({ scope: 'global' }),
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
      fetch: vi.fn<typeof fetch>(async () => new Response('{}', {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })),
    })
    stream.connect()
    await flush()
    expect(statuses.at(-1)?.error?.kind).toBe('content-type')
    stream.dispose()
  })

  it('fires the idle watchdog under fake timers when heartbeats stop', async () => {
    const statuses: SseConnectionStatus[] = []
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller
      },
    })
    const stream = createSseStream({
      target: { scope: 'global' },
      replay: createReplayStateMachine({ scope: 'global' }),
      onEvent: vi.fn(),
      onStatus: (status) => statuses.push(status),
      fetch: vi.fn<typeof fetch>(async () => new Response(body, {
        status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })),
      heartbeatTimeoutMs: 1_000,
      initialRetryMs: 100,
    })
    stream.connect()
    await flush()
    bodyController?.enqueue(encoder.encode(
      `event: slimapi.meta\ndata: ${JSON.stringify({
        subscriberId: 'sub', tokens: false, capabilities: { sseReplay: true }, epoch: EPOCH, seqBase: 0,
      })}\n\n`,
    ))
    await flush()
    expect(statuses.at(-1)?.phase).toBe('connected')
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()
    expect(statuses.at(-1)?.error?.kind).toBe('idle-timeout')
    stream.dispose()
  })

  it('adds v=4, directory and custom client headers', async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      requests.push({ url: String(input), init })
      return unavailable()
    })
    const stream = createSseStream({
      target: { scope: 'global' },
      replay: createReplayStateMachine({ scope: 'global' }),
      onEvent: vi.fn(),
      url: '/custom?x=1',
      directory: '/repo path',
      headers: { 'X-Test': 'yes' },
      fetch: fetchMock,
    })
    stream.connect()
    await flush()
    expect(requests[0]?.url).toBe('/custom?x=1&v=4&directory=%2Frepo+path')
    const headers = new Headers(requests[0]?.init?.headers)
    expect(headers.get('Accept')).toBe('text/event-stream')
    expect(headers.get('X-Client-Name')).toBeTruthy()
    expect(headers.get('X-Test')).toBe('yes')
    stream.dispose()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useSseAdapter } from './adapter'
import type { ControlEvent } from './control'

const encoder = new TextEncoder()
const EPOCH = '0123456789abcdef'

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function metaFrame(): string {
  return `event: slimapi.meta\ndata: ${JSON.stringify({
    subscriberId: 'sub', tokens: false, capabilities: { sseReplay: true }, epoch: EPOCH, seqBase: 0,
  })}\n\n`
}

function digestFrame(seq: number): string {
  return `id: g:${EPOCH}:${seq}\nevent: session.digest\ndata: ${JSON.stringify({
    sessionID: 's1', directory: '/repo', messagesRevision: seq,
  })}\n\n`
}

describe('useSseAdapter listener isolation', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('隔离 listener 异常并提交 cursor，不饥饿其他 listener 或触发重连风暴', async () => {
    const bodyControllers: ReadableStreamDefaultController<Uint8Array>[] = []
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          bodyControllers.push(controller)
        },
      })
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const diagnostics: unknown[] = []
    const received: ControlEvent[] = []
    const scope = effectScope()
    const adapter = scope.run(() => useSseAdapter({
      target: { scope: 'global' },
      autoConnect: true,
      onDiagnostics: (diagnostic) => diagnostics.push(diagnostic),
    }))!
    adapter.subscribe((event) => {
      if (event.type === 'session.digest') throw new Error('broken consumer')
    })
    adapter.subscribe((event) => received.push(event))
    await flush()

    bodyControllers[0]?.enqueue(encoder.encode(metaFrame() + digestFrame(1) + digestFrame(2)))
    await flush()

    expect(received.filter((event) => event.type === 'session.digest')).toHaveLength(2)
    expect(diagnostics).toContainEqual(expect.objectContaining({
      type: 'listener-error',
      source: 'subscriber',
      eventType: 'session.digest',
      message: 'broken consumer',
    }))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    bodyControllers[0]?.error(new Error('real transport failure'))
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const reconnectHeaders = new Headers(fetchMock.mock.calls[1]?.[1]?.headers)
    expect(reconnectHeaders.get('Last-Event-ID')).toBe(`g:${EPOCH}:2`)
    adapter.dispose()
    scope.stop()
  })
})

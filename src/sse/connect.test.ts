/**
 * Tests for the control-plane SSE connection composable (M0).
 *
 * Strategy: stub global `fetch`; respond with duck-typed Response-like
 * objects whose `body` is a minimal reader-backed stub (avoids depending on
 * the test environment's Response/ReadableStream implementations). Fake
 * timers drive the backoff schedule; `effectScope` hosts the composable so
 * scope disposal can be exercised without a component tree.
 */

import { effectScope, type EffectScope, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useControlSse, type SseState } from './connect'

const enc = new TextEncoder()

/** Minimal reader-backed body stub: yields each chunk once, then done. */
function fakeBody(chunks: string[], holdOpen = false): ReadableStream<Uint8Array> {
  let i = 0
  return {
    getReader() {
      return {
        read: async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
          if (i < chunks.length) return { done: false as const, value: enc.encode(chunks[i++]) }
          if (holdOpen) return new Promise<ReadableStreamReadResult<Uint8Array>>(() => {})
          return { done: true as const, value: undefined }
        },
      }
    },
  } as unknown as ReadableStream<Uint8Array>
}

/** Body stub that never yields nor closes — connection stays open forever. */
function openBody(): ReadableStream<Uint8Array> {
  return {
    getReader() {
      return { read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}) }
    },
  } as unknown as ReadableStream<Uint8Array>
}

function sseResponse(chunks: string[], status = 200, holdOpen = false): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    body: fakeBody(chunks, holdOpen),
  } as unknown as Response
}

interface FetchCall {
  url: string
  headers: Record<string, string>
  signal: AbortSignal
  /** Fake-clock ms at call time. */
  at: number
}

let calls: FetchCall[]
let respond: () => Response | Promise<Response>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0) // deterministic call timestamps (calls[].at)
  calls = []
  respond = () => sseResponse([])
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: String(input),
      headers: { ...((init?.headers ?? {}) as Record<string, string>) },
      signal: init?.signal as AbortSignal,
      at: Date.now(),
    })
    return respond()
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function start(url = '/slimapi/events'): { scope: EffectScope; state: Ref<SseState> } {
  const scope = effectScope()
  const state = scope.run(() => useControlSse(url))!
  return { scope, state }
}

describe('useControlSse', () => {
  it('sends the required constant headers on connect', async () => {
    respond = () => sseResponse(['data: hi\n\n'])
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('/slimapi/events')
    expect(calls[0].headers).toMatchObject({
      'X-Slimapi-Version': '2',
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': '0.1.0',
      Accept: 'text/event-stream',
    })
    scope.stop()
  })

  it('counts heartbeats and stamps lastHeartbeatAt from streamed frames', async () => {
    const hb = 'event: server.heartbeat\ndata: {}\n\n'
    // holdOpen: keep the stream alive so status stays 'connected' while we
    // assert (M0 semantics flip back to 'connecting' the instant it closes).
    respond = () => sseResponse([hb, hb], 200, true)
    const { scope, state } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(state.value.status).toBe('connected')
    expect(state.value.heartbeatCount).toBe(2)
    expect(state.value.lastHeartbeatAt).not.toBeNull()
    expect(state.value.lastHeartbeatAt).toBe(state.value.lastEventAt)
    expect(state.value.frames.map((f) => f.event)).toEqual(['server.heartbeat', 'server.heartbeat'])
    scope.stop()
  })

  it('reconnects with Last-Event-ID after the stream drops', async () => {
    // `id: abc` + blank line: no data line → no frame dispatched (and thus no
    // backoff reset), but lastEventId persists → next fetch carries the header.
    respond = () => sseResponse(['id: abc\n\n'])
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000) // initial backoff
    expect(calls.length).toBe(2)
    expect(calls[1].headers['Last-Event-ID']).toBe('abc')
    // First connect (no prior id) must NOT carry the header.
    expect('Last-Event-ID' in calls[0].headers).toBe(false)
    scope.stop()
  })

  it('backs off exponentially on HTTP failures, capped at 30s', async () => {
    respond = () => sseResponse([], 503)
    const { scope, state } = start()
    await vi.advanceTimersByTimeAsync(200_000)
    expect(state.value.status).toBe('error')
    expect(state.value.connected).toBe(false)
    const times = calls.map((c) => c.at)
    expect(times[0]).toBe(0)
    const gaps = times.slice(1).map((t, i) => t - times[i])
    expect(gaps.slice(0, 5)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000])
    for (const g of gaps) expect(g).toBeLessThanOrEqual(30_000)
    expect(gaps[gaps.length - 1]).toBe(30_000)
    scope.stop()
  })

  it('does not reset backoff on a frameless 200 stream; resets once a frame arrives', async () => {
    const scripts: string[][] = [
      [], // 200, closes immediately, no frame → gap must stay 1s
      [], // still frameless → gap grows to 2s
      ['data: ping\n\n'], // frame delivered → next gap resets to 1s
      [],
    ]
    let i = 0
    respond = () => sseResponse(scripts[Math.min(i++, scripts.length - 1)])
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(10_000)
    const times = calls.map((c) => c.at)
    const gaps = times.slice(1).map((t, k) => t - times[k])
    expect(gaps[0]).toBe(1_000)
    expect(gaps[1]).toBe(2_000)
    expect(gaps[2]).toBe(1_000)
    scope.stop()
  })

  it('aborts the connection on scope dispose and stops reconnecting', async () => {
    respond = () => ({ ok: true, status: 200, statusText: '', body: openBody() }) as unknown as Response
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    const signal = calls[0].signal
    expect(signal.aborted).toBe(false)
    scope.stop()
    expect(signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls.length).toBe(1) // no further reconnects after dispose
  })
})

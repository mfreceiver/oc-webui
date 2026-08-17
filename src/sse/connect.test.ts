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
import type { SseFrame } from './parse'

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

/**
 * Live body：read() 空队列时挂起，push() 唤醒——可在连接建立后向同一条流
 * 追加帧（connect 的读循环同一时刻只有一个挂起的 read，单 waiter 足够）。
 */
function liveBody(): { body: ReadableStream<Uint8Array>; push(chunk: string): void } {
  const queue: string[] = []
  const wake: Array<() => void> = []
  return {
    body: {
      getReader: () => ({
        read: async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
          if (queue.length === 0) await new Promise<void>((r) => wake.push(r))
          return { done: false as const, value: enc.encode(queue.shift()!) }
        },
      }),
    } as unknown as ReadableStream<Uint8Array>,
    push(chunk: string): void {
      queue.push(chunk)
      for (const r of wake.splice(0)) r()
    },
  }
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

function start(
  mode: 'v2' | 'v3' = 'v2',
  onFrame?: (frame: SseFrame) => void,
  wireVersion?: number,
): { scope: EffectScope; state: Ref<SseState> } {
  const scope = effectScope()
  const state = scope.run(() => useControlSse(mode, undefined, onFrame, wireVersion))!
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

  it('keeps the FULL data payload in frames while preview is truncated (>80 chars, F1)', async () => {
    const longData = `{"sessionID":"sess-1","messageID":"${'x'.repeat(100)}","updatedAt":123}`
    expect(longData.length).toBeGreaterThan(80)
    respond = () => sseResponse([`event: session.digest\ndata: ${longData}\n\n`], 200, true)
    const { scope, state } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(state.value.frames).toHaveLength(1)
    const f = state.value.frames[0]
    expect(f.data).toBe(longData) // 完整 data，供 JSON.parse 消费
    expect(f.preview).toBe(`${longData.slice(0, 80)}…`) // preview 仅展示用
    expect(JSON.parse(f.data)).toMatchObject({ sessionID: 'sess-1', updatedAt: 123 })
    scope.stop()
  })

  it('replaces the frames array by reference each frame (old ref immutable, F2)', async () => {
    const live = liveBody()
    respond = () => ({ ok: true, status: 200, statusText: '', body: live.body } as unknown as Response)
    const { scope, state } = start()
    await vi.advanceTimersByTimeAsync(0)
    live.push('data: f1\n\ndata: f2\n\n')
    await vi.advanceTimersByTimeAsync(0)
    const arr1 = state.value.frames
    expect(arr1.map((f) => f.data)).toEqual(['f1', 'f2'])
    live.push('data: f3\n\n')
    await vi.advanceTimersByTimeAsync(0)
    // 旧数组引用未被突变（identity 稳定，供消费方 WeakSet 去重）
    expect(arr1.map((f) => f.data)).toEqual(['f1', 'f2'])
    // 每帧替换数组引用：浅 watch(frames) 持续可触发
    expect(state.value.frames).not.toBe(arr1)
    expect(state.value.frames.map((f) => f.data)).toEqual(['f1', 'f2', 'f3'])
    scope.stop()
  })

  it('caps the frame buffer at 50, evicting the oldest (newest retained)', async () => {
    const chunks = Array.from({ length: 60 }, (_, i) => `data: f${i}\n\n`)
    respond = () => sseResponse(chunks, 200, true)
    const { scope, state } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(state.value.frames).toHaveLength(50)
    expect(state.value.frames[0].data).toBe('f10') // 最旧 10 条被逐出
    expect(state.value.frames[49].data).toBe('f59') // 最新保留
    scope.stop()
  })

  it('onFrame (F1): >50 frames parsed from a single chunk — every frame delivered losslessly', async () => {
    const qp = JSON.stringify({ directory: '/w', type: 'question.asked', properties: { id: 'q_1' } })
    const seen: SseFrame[] = []
    // 第 1 帧是唯一的 q/p 业务帧，后跟 59 个填充帧——同一 chunk 一次 push。
    // 诊断缓冲（50 环形）会把它淘汰（下方断言），onFrame 回调必须无损收到。
    const single = `data: ${qp}\n\n` + Array.from({ length: 59 }, (_, i) => `data: filler-${i}\n\n`).join('')
    respond = () => sseResponse([single], 200, true)
    const { scope, state } = start('v2', (f) => seen.push(f))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveLength(60) // 每帧恰一次、无丢失
    expect(seen[0].event).toBe('message') // q/p IMMEDIATE 帧无 event: 字段 → 缺省名
    expect(JSON.parse(seen[0].data)).toMatchObject({ type: 'question.asked' })
    // 同一时刻诊断缓冲已把它逐出——回调是唯一无损通道
    expect(state.value.frames).toHaveLength(50)
    expect(state.value.frames.map((f) => f.data)).not.toContain(qp)
    scope.stop()
  })

  it('onFrame (F1): digest/resync-class events also go through the callback in order', async () => {
    const seen: string[] = []
    const chunks = [
      'event: server.connected\ndata: {}\n\n',
      'event: session.digest\ndata: {"sessionID":"s1"}\n\n',
      'event: resync\ndata: {}\n\n',
    ]
    respond = () => sseResponse(chunks, 200, true)
    const { scope } = start('v2', (f) => seen.push(f.event))
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual(['server.connected', 'session.digest', 'resync'])
    scope.stop()
  })

  it('onFrame (F1): callback throw is isolated — the stream keeps consuming', async () => {
    const seen: string[] = []
    const onFrame = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('consumer callback bug')
      })
      .mockImplementation((f: SseFrame) => {
        seen.push(f.data)
      })
    respond = () => sseResponse(['data: a\n\ndata: b\n\n'], 200, true)
    const { scope, state } = start('v2', onFrame)
    await vi.advanceTimersByTimeAsync(0)
    expect(onFrame).toHaveBeenCalledTimes(2) // 第一帧抛错后第二帧仍被调用
    expect(seen).toEqual(['b'])
    // 消费者异常不影响连接状态与诊断缓冲
    expect(state.value.status).toBe('connected')
    expect(state.value.frames.map((f) => f.data)).toEqual(['a', 'b'])
    scope.stop()
  })

  it('v3 mode: connects to /slimapi/events?v=3 with ZERO version header (X-Client-* + Accept only)', async () => {
    respond = () => sseResponse(['data: hi\n\n'])
    const { scope } = start('v3')
    await vi.advanceTimersByTimeAsync(0)
    expect(calls[0].url).toBe('/slimapi/events?v=3')
    expect(calls[0].headers).toMatchObject({
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': '0.1.0',
      Accept: 'text/event-stream',
    })
    expect('X-Slimapi-Version' in calls[0].headers).toBe(false)
    scope.stop()
  })

  it('v3 mode: follows an injected wireVersion=4 in the SSE URL', async () => {
    respond = () => sseResponse(['data: hi\n\n'])
    const { scope } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls[0].url).toBe('/slimapi/events?v=4')
    scope.stop()
  })

  it('aborts the connection on scope dispose and stops reconnecting (F6: signal-wired stream)', async () => {
    // 流监听 fetch 收到的 AbortSignal：abort 时挂起中的 read() reject →
    // connect.ts 读循环 catch（signal.aborted）退出——「消费 promise 结束」。
    let rejectPendingRead: (() => void) | null = null
    respond = () =>
      ({
        ok: true,
        status: 200,
        statusText: '',
        body: {
          getReader: () => ({
            read: () =>
              new Promise<ReadableStreamReadResult<Uint8Array>>((_resolve, reject) => {
                rejectPendingRead = () => reject(new Error('The operation was aborted'))
              }),
          }),
        },
      }) as unknown as Response
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    const signal = calls[0].signal
    expect(signal.aborted).toBe(false)
    // read() 已挂起（fetch 已 resolve，读循环在等第一条 chunk）
    expect(rejectPendingRead).not.toBeNull()
    signal.addEventListener('abort', () => rejectPendingRead?.())
    scope.stop()
    expect(signal.aborted).toBe(true)
    // 若读循环未随 abort 退出，退避重连会在 120s 内产生新 fetch——此处必须为零
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls.length).toBe(1)
  })
})

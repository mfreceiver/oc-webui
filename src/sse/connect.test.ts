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
import { APP_VERSION } from '../version'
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
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

function start(
  mode: 'v2' | 'v3' = 'v2',
  onFrame?: (frame: SseFrame) => void,
  wireVersion?: number,
): { scope: EffectScope; state: Ref<SseState> & { reconnect(): void } } {
  const scope = effectScope()
  const state = scope.run(() => useControlSse(mode, undefined, onFrame, wireVersion))!
  return { scope, state }
}

describe('useControlSse', () => {
  it('reconnect() 中止当前连接并立即以同一配置重建', async () => {
    respond = () => sseResponse([], 200, true)
    const { scope, state } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toHaveLength(1)
    const firstSignal = calls[0].signal

    state.reconnect()
    await vi.advanceTimersByTimeAsync(0)

    expect(firstSignal.aborted).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[1].url).toBe('/slimapi/events?v=4')
    scope.stop()
  })
  it('sends the required constant headers on connect', async () => {
    respond = () => sseResponse(['data: hi\n\n'])
    const { scope } = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('/slimapi/events')
    expect(calls[0].headers).toMatchObject({
      'X-Slimapi-Version': '2',
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': APP_VERSION,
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
      'X-Client-Version': APP_VERSION,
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

/** B5b-2（v4 重放，F7）：带 id 的 digest 帧 wire 文本。 */
function ided(seq: number, epoch = '0123456789abcdef'): string {
  return `id: g:${epoch}:${seq}\nevent: session.digest\ndata: {"seq":${seq}}\n\n`
}

describe('useControlSse B5b-2（v4 id: 重放消费）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const META_E1 = `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E1, seqBase: 0 })}\n\n`

  /** 业务帧收集器：排除 meta（无 id 恒投放，不属重放断言面）。 */
  function seqCollector(seen: number[]): (f: SseFrame) => void {
    return (f) => {
      if (f.event !== 'session.digest') return
      seen.push((JSON.parse(f.data) as { seq: number }).seq)
    }
  }

  it('v4 重连：Last-Event-ID 头携带流级 id + URL ?v=4；帧重置退避 → 1s 重连', async () => {
    const seen: number[] = []
    let conn = 0
    respond = () => {
      conn += 1
      // 首连：meta + seq 1..10 后 EOF（断线）；重连：空流即可（头断言是本用例主体）。
      return conn === 1
        ? sseResponse([META_E1, ...Array.from({ length: 10 }, (_, i) => ided(i + 1))])
        : sseResponse([])
    }
    const { scope } = start('v3', seqCollector(seen), 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls[0].url).toBe('/slimapi/events?v=4')
    expect('Last-Event-ID' in calls[0].headers).toBe(false)
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    // 断线（EOF）→ 帧已重置退避为 1s → 重连：头带最后流级 id，URL 仍 ?v=4。
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(2)
    expect(calls[1].url).toBe('/slimapi/events?v=4')
    expect(calls[1].headers['Last-Event-ID']).toBe(`g:${E1}:10`)
    scope.stop()
  })

  it('v4 重放窗口：服务端回放重叠帧（8-10）+ 缺口帧（11-13）→ 抑制重叠、仅缺口到达消费方（O(缺口)）', async () => {
    const seen: number[] = []
    let conn = 0
    respond = () => {
      conn += 1
      // 首连：meta + seq 1..10 后断线；重连：同 epoch meta（不重置世界）+ 回放
      // 窗口重叠 8..10 + 缺口 11..13。
      return conn === 1
        ? sseResponse([META_E1, ...Array.from({ length: 10 }, (_, i) => ided(i + 1))])
        : sseResponse([META_E1, ...[8, 9, 10, 11, 12, 13].map((s) => ided(s))], 200, true)
    }
    const { scope } = start('v3', seqCollector(seen), 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000) // 断线 → 1s 重连 → 整读重放流
    // 已见 1..10 + 重放重叠 8..10 抑制 + 缺口 11..13 投放 → 恰 13 次、无重复。
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    scope.stop()
  })

  it('v4 服务端重启（epoch 变）：meta 新 epoch 切换序号世界，低 seq 不被误抑制', async () => {
    const seen: number[] = []
    let conn = 0
    respond = () => {
      conn += 1
      return conn === 1
        ? sseResponse([META_E1, ided(10)])
        : sseResponse(
            [
              `event: slimapi.meta\ndata: ${JSON.stringify({ epoch: E2, seqBase: 0 })}\n\n`,
              ided(1, E2),
              ided(2, E2),
            ],
            200,
            true,
          )
    }
    const { scope } = start('v3', seqCollector(seen), 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    // 新世界 seq 1、2（均 < 旧世界 10）照常投放。
    expect(seen).toEqual([10, 1, 2])
    scope.stop()
  })

  it('v3 回归：无 id 帧（v3 现网形态）零抑制——重复 data 帧两次都到达 onFrame', async () => {
    const seen: string[] = []
    const dup = 'event: session.digest\ndata: {"sessionID":"s1"}\n\n'
    respond = () => sseResponse([dup, dup, 'event: resync\ndata: {}\n\n'], 200, true)
    const { scope } = start('v3', (f) => seen.push(f.event), 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual(['session.digest', 'session.digest', 'resync'])
    scope.stop()
  })

  it('v4 解析失败的 id（畸形/跨域标签）fail-safe 投放，不参与去重', async () => {
    const seen: string[] = []
    const chunks = [
      'id: g:oops\ndata: {"k":1}\n\n', // 畸形
      'id: t:sess-1:0123456789abcdef:5\ndata: {"k":2}\n\n', // token 域 id 抵达全局流
      'id: legacy-opaque\ndata: {"k":3}\n\n', // 非重放语法
    ]
    respond = () => sseResponse(chunks, 200, true)
    const { scope } = start('v3', (f) => seen.push(f.data), 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual(['{"k":1}', '{"k":2}', '{"k":3}'])
    scope.stop()
  })
})

describe('useControlSse F1（rev-sgpt B5b 终审：跨连接恢复游标不被无 id 连接清空）', () => {
  const E1 = '0123456789abcdef'
  const META_E1 = `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E1, seqBase: 0 })}\n\n`

  it('三连接：第二连只收到无 ID meta 即 EOF → 第三连请求仍带 Last-Event-ID=N；缺口帧恰消费一次（无遗漏无重复）', async () => {
    const seen: number[] = []
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        // 首连：meta + seq 1..5 后断线（游标推进至 g:E1:5）。
        return sseResponse([META_E1, ...Array.from({ length: 5 }, (_, i) => ided(i + 1))])
      }
      if (conn === 2) {
        // 第二连：仅无 ID 的 slimapi.meta，随后 EOF（首个 replay 帧前断开）——
        // 修复前：新 parser 的空 lastEventId 无条件回写 → 持久游标被清空。
        return sseResponse([META_E1])
      }
      // 第三连：服务端按 Last-Event-ID 重放——重叠 4..5 + 缺口 6..8。
      return sseResponse([META_E1, ...[4, 5, 6, 7, 8].map((s) => ided(s))], 200, true)
    }
    const collect = (f: SseFrame): void => {
      if (f.event !== 'session.digest') return
      seen.push((JSON.parse(f.data) as { seq: number }).seq)
    }
    const { scope } = start('v3', collect, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1, 2, 3, 4, 5])

    // 断线（EOF，帧已重置退避 1s）→ 第二连：无 ID meta + EOF。
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(2)
    expect(calls[1]!.url).toBe('/slimapi/events?v=4')
    expect(calls[1]!.headers['Last-Event-ID']).toBe(`g:${E1}:5`) // 游标仍在

    // 第二连未收到任何 id → 再断线重连 → 第三连【F1 核心】：游标未被清空。
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(3)
    expect(calls[2]!.headers['Last-Event-ID']).toBe(`g:${E1}:5`)

    // 第三连读完整重放流：重叠 4..5 抑制（重放已见），缺口 6..8 恰一次投放。
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    scope.stop()
  })

  it('三连接（空流变体）：第二连空流（零帧 EOF）→ 第三连仍带 Last-Event-ID=N', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      return conn === 1
        ? sseResponse([META_E1, ided(3)])
        : conn === 2
          ? sseResponse([]) // 空流：一个帧都没有（无 id 也无 meta）
          : sseResponse([META_E1, ided(4)], 200, true)
    }
    const { scope } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000) // → 第二连（空流 EOF；帧已重置退避 1s）
    // 第二连零帧 → 退避翻倍 2s 后才发起第三连。
    await vi.advanceTimersByTimeAsync(2_000)
    expect(calls.length).toBe(3)
    expect(calls[2]!.headers['Last-Event-ID']).toBe(`g:${E1}:3`) // 未被空流清空
    scope.stop()
  })
})

describe('§5.3 回滚开关（v2 方案：回退=代码改动+重部署，开关无运行时效果）', () => {
  /** versions 响应体：sidecar 4.0.0 形态（available 含 3 → 开关可达）。 */
  const VERSIONS_V4 = {
    current: 4,
    available: [3, 4],
    capabilities: { '4': { globalSessions: true, auxiliaryFilters: true, sseReplay: true, qpImmediateFull: true } },
    sidecarVersion: '4.0.0',
  }

  it('断言①③改写：VITE_LEGACY_FAVORITE_FANOUT=1 被忽略 → 协商门闩直选 4 → global SSE URL ?v=4；全程零 ?v=3 请求', async () => {
    vi.stubEnv('VITE_LEGACY_FAVORITE_FANOUT', '1')
    respond = () => {
      // 按 URL 路由：versions → 协商体；events → 常驻 SSE 流。
      if (calls.at(-1)!.url.includes('/slimapi/versions')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => VERSIONS_V4,
          headers: { get: () => null },
        } as unknown as Response
      }
      return sseResponse(['data: {}\n\n'], 200, true)
    }
    // 真实 endpoints 模块（协商门闩所在——T1 后回退只能靠代码改动+重部署）。
    const { detectApiMode } = await import('../api/endpoints')
    const mode = await detectApiMode()
    expect(mode.mode).toBe('v3')
    expect(mode.selectedWireVersion).toBe(4) // 开关不再整体降回 v3（v2 方案废除运行时降级）

    const { scope } = start(mode.mode, undefined, mode.selectedWireVersion)
    await vi.advanceTimersByTimeAsync(0)
    const sseCalls = calls.filter((c) => c.url.includes('/slimapi/events'))
    expect(sseCalls.length).toBeGreaterThan(0)
    for (const c of sseCalls) expect(c.url).toBe('/slimapi/events?v=4') // ① global SSE 用 v4
    expect(calls.some((c) => c.url.includes('v=3'))).toBe(false) // ③ 全程无任何 ?v=3
    scope.stop()
  })
})

describe('useControlSse F1 rev-2（continuity resync 清游标——终止性：不重复全量恢复）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const META_E1 = `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E1, seqBase: 0 })}\n\n`
  const REASONS = ['epoch_changed', 'replay_expired', 'replay_gap', 'reconnect_no_replay'] as const

  it.each(REASONS)('reason=%s：二连 resync 后断开 → 三连无 Last-Event-ID、全量恢复恰一次、新帧恰消费一次', async (reason) => {
    const seen: number[] = []
    let resyncCount = 0
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        // 首连：meta + seq 1..3 后断线（游标推进至 g:E1:3）。
        return sseResponse([META_E1, ...[1, 2, 3].map((i) => ided(i))])
      }
      if (conn === 2) {
        // 第二连：meta + 无 ID 的 continuity resync，随后 EOF（首个新业务帧前
        // 断开）——修复前：游标未清 → 第三连仍发 Last-Event-ID: g:E1:3 → 服务端
        // 再次命中同一 resync 分支 → 重复全量恢复循环。
        return sseResponse([META_E1, `event: resync\ndata: ${JSON.stringify({ reason })}\n\n`])
      }
      // 第三连：无游标 → 服务端按全新订阅处理（不再 resync），新 epoch 世界
      // + 新业务帧 seq 1..2。
      return sseResponse(
        [
          `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E2, seqBase: 0 })}\n\n`,
          ided(1, E2),
          ided(2, E2),
        ],
        200,
        true,
      )
    }
    const onFrame = (f: SseFrame): void => {
      if (f.event === 'resync') {
        resyncCount += 1 // 业务恢复回调面（HomeView 全量 resync 由本帧驱动）
        return
      }
      if (f.event === 'session.digest') seen.push((JSON.parse(f.data) as { seq: number }).seq)
    }
    const { scope } = start('v3', onFrame, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1, 2, 3])

    await vi.advanceTimersByTimeAsync(1_000) // → 第二连（meta+resync，EOF）
    expect(resyncCount).toBe(1) // 全量恢复恰触发一次

    await vi.advanceTimersByTimeAsync(1_000) // → 第三连
    expect(calls.length).toBe(3)
    // 【F1 rev-2 核心】第三连不得发送旧游标 N。
    expect('Last-Event-ID' in calls[2]!.headers).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(resyncCount).toBe(1) // 不得再次触发同一 resync
    expect(seen).toEqual([1, 2, 3, 1, 2]) // 新业务帧仍恰消费一次（新 epoch 世界）
    scope.stop()
  })

  it('heartbeat 不清游标：二连 meta+heartbeat 后断开 → 三连仍带 Last-Event-ID（保活语义不变）', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      return conn === 1
        ? sseResponse([META_E1, ided(3)])
        : conn === 2
          ? sseResponse([META_E1, 'event: server.heartbeat\ndata: {}\n\n'])
          : sseResponse([META_E1, ided(4)], 200, true)
    }
    const { scope } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000) // → 第二连（meta+heartbeat，EOF）
    await vi.advanceTimersByTimeAsync(1_000) // → 第三连
    expect(calls.length).toBe(3)
    expect(calls[2]!.headers['Last-Event-ID']).toBe(`g:${E1}:3`) // 心跳不清游标
    scope.stop()
  })
})

describe('useControlSse R3（rev-3 F1：存量连接 resync 双清——防 parser 回写复活旧游标）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const META_E1 = `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E1, seqBase: 0 })}\n\n`
  const META_E2 = `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch: E2, seqBase: 0 })}\n\n`
  const RESYNC = (reason: string): string => `event: resync\ndata: ${JSON.stringify({ reason })}\n\n`

  it('条件②③-分 chunk：存量连接消费 ID=N 后（另一 chunk）resync → EOF → 下一连无 Last-Event-ID、恢复恰一次、新帧恰消费一次', async () => {
    const seen: number[] = []
    let resyncCount = 0
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        // 存量连接：meta + ID 帧 1..3（parser 流级游标推进至 g:E1:3）+ 无 ID
        // resync（分属不同 chunk = 独立 parser.push），随后 EOF 断线。
        // 修复前：resync 只清外层游标，push 返回后读循环把 parser 流级
        // g:E1:3 回写复活 → 下一连仍携旧游标 → 再次命中同一 resync 分支。
        return sseResponse([META_E1, ided(1), ided(2), ided(3), RESYNC('reconnect_no_replay')])
      }
      // 下一连：无游标 → 全新订阅（新 epoch 世界），不再 resync。
      return sseResponse([META_E2, ided(1, E2), ided(2, E2)], 200, true)
    }
    const onFrame = (f: SseFrame): void => {
      if (f.event === 'resync') {
        resyncCount += 1
        return
      }
      if (f.event === 'session.digest') seen.push((JSON.parse(f.data) as { seq: number }).seq)
    }
    const { scope } = start('v3', onFrame, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1, 2, 3])
    expect(resyncCount).toBe(1) // 全量恢复恰触发一次

    await vi.advanceTimersByTimeAsync(1_000) // resync 帧已重置退避 1s
    expect(calls.length).toBe(2)
    // 【R3 核心】不得携带被 resync 否决的旧游标 N。
    expect('Last-Event-ID' in calls[1]!.headers).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(resyncCount).toBe(1) // 不得再次命中同一 resync
    expect(seen).toEqual([1, 2, 3, 1, 2]) // 新业务帧恰消费一次（新 epoch 世界）
    scope.stop()
  })

  it('条件③-同 chunk：ID 帧与 resync 同一次 parser.push（ID 在前）→ 下一连仍无 Last-Event-ID', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        return sseResponse([
          META_E1,
          `id: g:${E1}:2\nevent: session.digest\ndata: {"seq":2}\n\n${RESYNC('replay_gap')}`,
        ])
      }
      return sseResponse([META_E1, ided(3)], 200, true)
    }
    const { scope } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(2)
    expect('Last-Event-ID' in calls[1]!.headers).toBe(false) // 同 chunk 双清生效
    scope.stop()
  })

  it('oracle 形态(a)：同 chunk 逆序（resync 在前 + id:M 在后）→ 最终游标 M、下一连带 M（捕获「push 末尾统一清」错误实现）', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        return sseResponse([
          META_E1,
          `${RESYNC('epoch_changed')}id: g:${E1}:7\nevent: session.digest\ndata: {"seq":7}\n\n`,
        ])
      }
      return sseResponse([META_E1, ided(8)], 200, true)
    }
    const seen: number[] = []
    const { scope } = start(
      'v3',
      (f) => {
        if (f.event === 'session.digest') seen.push((JSON.parse(f.data) as { seq: number }).seq)
      },
      4,
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([7])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(2)
    expect(calls[1]!.headers['Last-Event-ID']).toBe(`g:${E1}:7`) // resync 之后的新 id: 照常推进游标
    scope.stop()
  })

  it('条件④：resync 后新 ID=M 到达再断线 → 下一连携带 M（增量恢复回归）', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        // resync → 新业务帧 seq 9（新 ID=M）→ EOF。
        return sseResponse([META_E1, ided(1), RESYNC('replay_expired'), ided(9)])
      }
      return sseResponse([META_E1, ided(10)], 200, true)
    }
    const seen: number[] = []
    const { scope } = start(
      'v3',
      (f) => {
        if (f.event === 'session.digest') seen.push((JSON.parse(f.data) as { seq: number }).seq)
      },
      4,
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([1, 9])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls[1]!.headers['Last-Event-ID']).toBe(`g:${E1}:9`) // post-resync 新 ID 携带
    scope.stop()
  })

  it('同连接双 resync 幂等：游标保持清空，下一连仍无 Last-Event-ID', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      if (conn === 1) {
        return sseResponse([META_E1, ided(2), RESYNC('reconnect_no_replay'), RESYNC('replay_gap')])
      }
      return sseResponse([META_E1, ided(3)], 200, true)
    }
    const { scope } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls.length).toBe(2)
    expect('Last-Event-ID' in calls[1]!.headers).toBe(false)
    scope.stop()
  })
})

describe('useControlSse T2（v4-adoption R1：SseState.epoch 镜像——meta 解析单一所有权在 replay 层）', () => {
  const E1 = '0123456789abcdef'
  const E2 = 'fedcba9876543210'
  const meta = (epoch: string) =>
    `event: slimapi.meta\ndata: ${JSON.stringify({ capabilities: { sseReplay: true }, epoch, seqBase: 0 })}\n\n`

  it('wire=4：meta 帧到达 → state.epoch 镜像为该 epoch；epoch 变化随之更新', async () => {
    let conn = 0
    respond = () => {
      conn += 1
      return conn === 1
        ? sseResponse([meta(E1)]) // EOF → 断线
        : sseResponse([meta(E2)], 200, true)
    }
    const { scope, state } = start('v3', undefined, 4)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.value.epoch).toBe(E1)
    // 重连收到新 epoch meta → 镜像更新（消费侧据此做 epoch 恢复决策）。
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.value.epoch).toBe(E2)
    scope.stop()
  })

  it('wire=3：无重放层 → state.epoch 恒 null（两代策略显式分开）', async () => {
    respond = () => sseResponse([`event: server.connected\ndata: {}\n\n`], 200, true)
    const { scope, state } = start('v3', undefined, 3)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.value.connected).toBe(true)
    expect(state.value.epoch).toBeNull()
    scope.stop()
  })
})

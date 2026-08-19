/**
 * Control-plane SSE connection composable (M0).
 *
 * Connects to `/slimapi/events` (oc-slimapi v2 sidecar) via `fetch` +
 * `ReadableStream` — NOT `EventSource`, which cannot carry the
 * `X-Slimapi-Version` header (docs/mvp-plan.md §5).
 *
 * Heartbeat frame shape (verified in sidecar source, NOT a `: ping` comment):
 *   oc-slimapi/src/oc_slimapi/sse/global_hub.py:425-432 — heartbeat_loop()
 *   builds sse_frame({}, event="server.heartbeat") every HEARTBEAT_SECONDS
 *   (= 10.0, hub_types.py:91); sse_frame (hub_types.py:103-105) emits
 *   `event: server.heartbeat\ndata: {}\n\n`. A `server.connected` welcome
 *   frame is sent on subscribe (global_hub.py:306).
 *
 * M0 scope: connection status + heartbeat count + recent frame summaries.
 * Business-event semantics live in the consumer via `onFrame`.
 *
 * F1 (rev-sgpt M2 stage): business events MUST be delivered via the optional
 * `onFrame` callback — invoked synchronously, exactly once per frame at the
 * parser dispatch site. The `frames` array is a DIAGNOSTIC buffer only
 * (bounded at MAX_FRAMES=50 with oldest-first eviction): a single chunk
 * parsing to >50 frames would silently evict early business frames if
 * consumers scanned the buffer. `onFrame` is lossless and unaffected by
 * eviction; consumer throws are isolated (try/catch) so a buggy callback can
 * never break the read loop.
 */

import { onScopeDispose, ref, type Ref } from 'vue'
import { V3_WIRE_VERSION, wireVersionParam, type ApiMode } from '../api/protocol'
import { CLIENT_NAME, CLIENT_VERSION } from '../api/client'
import { createSseParser, type SseFrame, type SseParser } from './parse'
import { createSseReplayDedup } from './replay'

export interface SseFrameSummary {
  event: string
  /** Epoch-ms timestamp at which the frame was parsed. */
  at: number
  /**
   * FULL data payload, untruncated — consumers that need to JSON.parse
   * business events (e.g. session.digest) MUST read this, never `preview`
   * (rev-gpt F1: preview is truncated at 80 chars and would silently break
   * every long digest).
   */
  data: string
  /** Short data preview (≤ 80 chars) for display/diagnostics only. */
  preview: string
}

export type SseConnectionStatus = 'connecting' | 'connected' | 'error'

export interface SseState {
  connected: boolean
  status: SseConnectionStatus
  heartbeatCount: number
  /**
   * 当前 SSE epoch（16-hex）——v4 重放层唯一解析、此处只镜像（单一所有权）；
   * wire=3 恒 null。消费侧（MainShell）据此做 epoch 恢复决策，不重复解析 meta。
   */
  epoch: string | null
  /** Epoch-ms of the most recently received frame (any kind). */
  lastEventAt: number | null
  /** Epoch-ms of the most recently received `server.heartbeat` frame. */
  lastHeartbeatAt: number | null
  lastError: string | null
  /** Most recent frames (bounded, newest last). */
  frames: SseFrameSummary[]
}

export type ControlSseState = Ref<SseState> & { reconnect(): void }

/** Sidecar heartbeat frame event name (sse/global_hub.py:428). */
const HEARTBEAT_EVENT = 'server.heartbeat'

const MAX_FRAMES = 50
const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 30_000
const PREVIEW_MAX = 80

const EVENTS_PATH = '/slimapi/events'

/** 模式无关头（两模式均发）。 */
const CLIENT_HEADERS: Record<string, string> = {
  'X-Client-Name': CLIENT_NAME,
  'X-Client-Version': CLIENT_VERSION,
  Accept: 'text/event-stream',
}

/** v2：+ X-Slimapi-Version wire 版本头；v3：零版本头（版本走 ?v= query）。 */
const V2_HEADERS: Record<string, string> = { ...CLIENT_HEADERS, 'X-Slimapi-Version': '2' }

/**
 * rev-sgpt F2 模式参数化：v2（缺省）→ `/slimapi/events` + X-Slimapi-Version 头；
 * v3 → `/slimapi/events?v=<selectedWireVersion>`，零版本头（X-Client-* /
 * Accept / Last-Event-ID 照发）。
 *
 * F1（rev-sgpt M2 终审）onFrame：业务事件直递回调——在 handleFrame（解析器
 * 派发处）同步逐帧调用，每帧恰一次、不受 frames 诊断缓冲淘汰影响；回调抛错
 * 被 try/catch 隔离，绝不打断读循环/重连。
 */
export function useControlSse(
  mode: ApiMode = 'v2',
  urlOverride?: string,
  onFrame?: (frame: SseFrame) => void,
  wireVersion: number = V3_WIRE_VERSION,
): ControlSseState {
  const url =
    urlOverride ??
    (mode === 'v3'
      ? `${EVENTS_PATH}?${new URLSearchParams([wireVersionParam(wireVersion)]).toString()}`
      : EVENTS_PATH)
  const baseHeaders = mode === 'v3' ? CLIENT_HEADERS : V2_HEADERS
  const state = ref<SseState>({
    connected: false,
    status: 'connecting',
    heartbeatCount: 0,
    epoch: null,
    lastEventAt: null,
    lastHeartbeatAt: null,
    lastError: null,
    frames: [],
  })

  let controller = new AbortController()
  let stopped = false
  let generation = 0
  let retryMs = INITIAL_RETRY_MS
  // Last `id:` seen on any connection so far (WHATWG Last-Event-ID reconnect
  // semantics). Survives the per-connection parser: on reconnect a non-empty
  // value is offered back via the `Last-Event-ID` request header so the server
  // may resume the stream. NOTE: today's sidecar sse_frame never emits `id:`
  // fields, so this stays empty in practice — implemented for future
  // compatibility, semantics per spec. The fresh parser is NOT seeded with it
  // (header injection is sufficient; parser accumulation stays untouched).
  let lastEventId = ''

  /**
   * R3（B5b rev-3 F1 oracle 终裁）：per-connection parser 槽位。handleFrame 是
   * composable 级、先于任何 parser 存在——resync 双清点只能经此槽位触达当前
   * 连接的 parser。run() 在 createSseParser 后立即赋值；旧 parser 在 flush 后
   * 不再被触（读循环严格串行），无错序访问面。
   */
  let activeParser: SseParser | null = null

  // B5b-2（v4-only，F7 冻结）：重放去重——per-stream 闭包状态（与 lastEventId
  // 同级跨重连持久；token 流在 useTokenStream.ts 另持独立实例，双流天然隔离）。
  // wireVersion!==4 → null：v3/v2 零行为变化（v3 无 id: 帧，即使旧调用方传入
  // 带 id 的帧也直通——fail-safe 归业务层）。
  const replayDedup = wireVersion === 4 ? createSseReplayDedup('global') : null

  function handleFrame(frame: SseFrame): void {
    // Backoff resets only when the connection has actually DELIVERED a frame
    // (e.g. the `server.connected` welcome or any event) — a bare HTTP 200
    // that closes without a single frame must NOT reset, otherwise a
    // broken-but-200 endpoint would retry forever at ~1s.
    retryMs = INITIAL_RETRY_MS
    const now = Date.now()
    const s = state.value
    s.lastEventAt = now
    if (frame.event === HEARTBEAT_EVENT) {
      s.heartbeatCount += 1
      s.lastHeartbeatAt = now
    }
    const preview =
      frame.data.length > PREVIEW_MAX ? `${frame.data.slice(0, PREVIEW_MAX)}…` : frame.data
    // F2 (rev-gpt): replacement update — assign a NEW array reference every
    // frame instead of push/splice on the existing one. Otherwise consumers
    // watching anything derived from the array (e.g. frames.length) stop
    // being notified once the buffer saturates at MAX_FRAMES (length stays
    // 50 forever). Shallow watchers on the array reference keep firing, and
    // the old array is never mutated (stable object identity for dedup).
    const kept =
      s.frames.length >= MAX_FRAMES ? s.frames.slice(s.frames.length - MAX_FRAMES + 1) : s.frames
    s.frames = [...kept, { event: frame.event, at: now, data: frame.data, preview }]
    // B5b-2：v4 id 去重（连接健康/诊断统计照常——重放帧也是活性信号；仅业务
    // 投放被抑制）：重放已见帧（同 (scope,epoch) seq ≤ lastApplied）不再到达
    // onFrame，缺口帧照常投放（§5.2 恢复成本 O(缺口)）。meta/resync/heartbeat
    // 无 id 恒投放（meta epoch 在 admit 内观察——重连同 epoch 不重置世界，
    // 重放帧与断线前已投帧经 seq 自然去重）。
    if (replayDedup !== null) {
      if (!replayDedup.admit(frame)) return
      // T2（v4-adoption R1）：epoch 解析单一所有权在 replay 层——admit 内观察
      // meta epoch 后镜像到 SseState，MainShell 只消费不解析。
      state.value.epoch = replayDedup.epoch
    }
    // B5b rev-2 F1（终止性）：接纳 continuity resync（v4 冻结值域 epoch_changed
    // /replay_expired/replay_gap/reconnect_no_replay，均无 id:）即同步清空跨连
    // 接恢复游标——且在业务恢复回调（onFrame → 全量 resync）之前完成。否则
    // resync 后、首个新业务 ID 到达前再断线，下一连接仍携旧游标 N → 再次命中
    // 相同 resync 分支 → 重复全量恢复循环。slimapi.meta / heartbeat / 空流不清
    // （上方 F1 保活语义不变）；未知/legacy reason 一并清（消费侧一律全量回退，
    // 终止性同归）；v3 无 id: 帧清空为无害 no-op。
    //
    // R3（rev-3 F1 oracle 双清）：真实存量连接上 parser 仍持流级旧 ID——读循环
    // 在 push() 返回后按 `parser.lastEventId !== ''` 回写外层，只清外层会被同
    // 一次 push 的回写撤销（旧游标复活）。故双清：外层 + parser 流级。
    if (frame.event === 'resync') {
      lastEventId = ''
      activeParser?.clearLastEventId()
    }
    // F1（rev-sgpt M2 终审）：业务事件直递——每帧恰一次同步回调，不受上方
    // 诊断缓冲淘汰影响；消费方抛错隔离（断流风险为零，读循环继续）。
    if (onFrame !== undefined) {
      try {
        onFrame(frame)
      } catch {
        // Consumer callback error is isolated on purpose — never break the stream.
      }
    }
  }

  /** Abortable sleep — resolves early when the connection is torn down. */
  function wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      function done(): void {
        clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  async function run(runGeneration: number, runController: AbortController): Promise<void> {
    while (!stopped && runGeneration === generation) {
      try {
        state.value.status = 'connecting'
        state.value.connected = false
        // Offer the last seen id back to the server (empty on first connect).
        const headers: Record<string, string> = lastEventId
          ? { ...baseHeaders, 'Last-Event-ID': lastEventId }
          : baseHeaders
        const res = await fetch(url, {
          headers,
          signal: runController.signal,
          cache: 'no-store',
        })
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim())
        if (!res.body) throw new Error('response has no readable body')
        state.value.status = 'connected'
        state.value.connected = true
        state.value.lastError = null
        // NOTE: retryMs is NOT reset here — see handleFrame(). Resetting on
        // a bare 200 would reconnect every ~1s against an endpoint that
        // accepts the request but closes the stream immediately.

        const parser = createSseParser(handleFrame)
        activeParser = parser // R3：resync 双清触达点（见声明处注释）
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            parser.push(value)
            // Keep the cross-connection id fresh so a mid-stream drop still
            // reconnects with the newest Last-Event-ID.
            // F1（rev-sgpt B5b 终审）：绝不用空值覆盖已持久游标——新连接的
            // parser 起始 lastEventId 为 ''，若本连接尚未收到任何 `id:`（如只
            // 到达无 ID 的 slimapi.meta、空流、或在首个 replay 帧前断开），
            // 无条件回写会把上一连接的恢复游标清空，下一跳重连即丢失
            // Last-Event-ID → 静默跳过未重放缺口。只在 parser 实际见到新的
            // id:（流内前进）时回写。
            if (parser.lastEventId !== '') lastEventId = parser.lastEventId
          }
        }
        parser.flush()
        // A final unterminated `id:` line processed by flush also counts
        // (still never overwrites a persisted id with an empty one — F1).
        if (parser.lastEventId !== '') lastEventId = parser.lastEventId
        // Clean server-side close → fall through and reconnect below.
        state.value.connected = false
        state.value.status = 'connecting'
      } catch (err) {
        if (stopped || runController.signal.aborted || runGeneration !== generation) return
        state.value.connected = false
        state.value.status = 'error'
        state.value.lastError = err instanceof Error ? err.message : String(err)
      }
      if (stopped || runGeneration !== generation) return
      await wait(retryMs, runController.signal)
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS) // 1s → 2s → 4s … capped 30s
    }
  }

  function reconnect(): void {
    if (stopped) return
    generation += 1
    controller.abort()
    controller = new AbortController()
    retryMs = INITIAL_RETRY_MS
    state.value.connected = false
    state.value.status = 'connecting'
    state.value.lastError = null
    void run(generation, controller)
  }

  function stop(): void {
    stopped = true
    generation += 1
    controller.abort()
  }

  onScopeDispose(stop)
  void run(generation, controller)

  return Object.assign(state, { reconnect })
}

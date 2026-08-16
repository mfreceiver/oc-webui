/**
 * Token-stream SSE 消费 composable（M2 Wave2-T1，mvp-plan §8 M2 出口）。
 *
 * 独立连接：GET /slimapi/sessions/{sid}/stream（token 流 ≠ 控制面 /slimapi/events，
 * 连接层独立实现；SSE **解析**复用 src/sse/parse.ts 纯解析器）。
 *
 * 契约事实（sidecar 源码复核，token_stream.py / sse/tokenstream/frames.py）：
 *  - directory 不传：路由对 directory query/头冲突返 400，否则 NO-OP——
 *    不传即无冲突（§6.1 红线仅约束写端点，token 流按 sid 键控 fanout）。
 *  - 每连接 gzip（fetch/ReadableStream 透明解压，R1 实测流式离散到达）。
 *  - 503 token_subscriber_limit + Retry-After: 5 → 按 Retry-After 退避重连。
 *  - Last-Event-ID 请求头 → 服务端先回 resync(reason=reconnect_no_replay)
 *    再 server.connected——重连必须走权威恢复（本 composable 将 resync 帧
 *    上抛 opts.onResync，由 useMessages 执行冷启动恢复）。
 *  - 帧形态（frames.py 逐字段核实）：
 *      message.part.snapshot {sessionID,messageID,partID,done,text?}——有 text
 *        为完整快照（重置 liveText；truncated 变体无 text，仅截断标记）；
 *      message.part.delta {sessionID,messageID,partID,text}——增量追加；
 *      message.removed {sessionID,messageID}——消息 tombstone → 清 live 态；
 *      resync {reason,sessionID} → onResync 上抛 + 本地缓存清空；
 *      server.heartbeat {} / server.connected {sessionID} → 活性统计，
 *        不进 liveText；
 *      未知事件（如契约中的 slimapi.meta；sidecar 现网零实现）→ 安全跳过。
 *  - partEventRevision 每帧严格递增，客户端可顺序信任，无需去重。
 *
 * 终态不在本层判定：流无明确 end 帧——live 区块的消失由 digest 驱动的
 * 权威列表覆盖（MessageView 检测 liveMessageID 出现在权威列表）。
 *
 * v2：URL 无 query + X-Slimapi-Version: 2 头；v3：?v=3 零版本头。
 */

import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import type { ApiMode } from '../api/protocol'
import { createSseParser, type SseFrame } from '../sse/parse'

export type TokenStreamStatus = 'idle' | 'connecting' | 'connected' | 'error'

export interface TokenFrameSummary {
  event: string
  at: number
  /** 完整 data（不截断；消费方自行 JSON.parse）。 */
  data: string
}

export interface UseTokenStreamOptions {
  /** resync 帧上抛（接 useMessages.onResync 权威冷启动）。 */
  onResync?: () => void
  /** 测试注入（退避 sleep 走真实 setTimeout，默认）。 */
  urlOverride?: string
}

const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 30_000
const MAX_FRAMES = 50
const HEARTBEAT_EVENT = 'server.heartbeat'

const CLIENT_HEADERS: Record<string, string> = {
  'X-Client-Name': 'oc-webui',
  'X-Client-Version': '0.1.0',
  Accept: 'text/event-stream',
}
const V2_HEADERS: Record<string, string> = { ...CLIENT_HEADERS, 'X-Slimapi-Version': '2' }

function streamUrl(sid: string, mode: ApiMode, override?: string): string {
  if (override) return override
  const base = `/slimapi/sessions/${encodeURIComponent(sid)}/stream`
  return mode === 'v3' ? `${base}?v=3` : base
}

interface Loose {
  [key: string]: unknown
}

function asRecord(data: string): Loose | null {
  try {
    const parsed: unknown = JSON.parse(data)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Loose
  } catch {
    /* 非 JSON 帧忽略 */
  }
  return null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null
}

export function useTokenStream(
  sessionId: Ref<string | null>,
  mode: Ref<ApiMode>,
  opts: UseTokenStreamOptions = {},
) {
  /** 手动生命周期（MessageView 挂载 open / 卸载 close；scope dispose 兜底）。 */
  const opened = ref(false)
  const status = ref<TokenStreamStatus>('idle')
  const lastError = ref<string | null>(null)
  const heartbeatCount = ref(0)
  const lastEventAt = ref<number | null>(null)
  /** 最近帧摘要（有界，newest last）——活性诊断，非业务数据。 */
  const frames = ref<TokenFrameSummary[]>([])

  /** 当前流式消息：liveMessageID 非空即流式进行中（active）。 */
  const liveMessageID = ref<string | null>(null)
  /** 累积文本（snapshot 重置 / delta 追加）。 */
  const liveText = ref('')

  let stopped = true
  let controller: AbortController | null = null
  let retryMs = INITIAL_RETRY_MS
  /** 跨连接持久（WHATWG Last-Event-ID 重连带）。 */
  let lastEventId = ''

  /** 流式进行中 = 正在追踪某条消息的 live part。 */
  const active = computed(() => liveMessageID.value !== null)

  /** 中止当前连接并复位连接级状态（live 缓存保留——重连是继续，不是重来）。 */
  function abortConnection(): void {
    controller?.abort()
    controller = null
  }

  function clearLive(): void {
    liveMessageID.value = null
    liveText.value = ''
  }

  function noteFrame(event: string, data: string): void {
    const now = Date.now()
    lastEventAt.value = now
    if (event === HEARTBEAT_EVENT) heartbeatCount.value += 1
    const kept =
      frames.value.length >= MAX_FRAMES ? frames.value.slice(frames.value.length - MAX_FRAMES + 1) : frames.value
    // replacement update：恒新数组引用（环形饱和后 watcher 仍触发，rev 模式）。
    frames.value = [...kept, { event, at: now, data }]
  }

  function handleFrame(frame: SseFrame): void {
    // 收到任何帧 = 连接健康 → 退避重置（同 useControlSse 策略）。
    retryMs = INITIAL_RETRY_MS
    noteFrame(frame.event, frame.data)
    const payload = asRecord(frame.data)
    if (payload === null) return // 非 JSON 帧只进活性统计
    switch (frame.event) {
      case 'message.part.snapshot': {
        const mid = str(payload.messageID)
        if (mid === null) return
        const text = typeof payload.text === 'string' ? payload.text : null
        // truncated 变体（无 text）仅截断标记，不动 liveText。
        if (text === null) return
        // 新消息开始（snapshot 的 messageID 变化）→ 重置追踪；同消息 → 重置覆盖。
        liveMessageID.value = mid
        liveText.value = text
        return
      }
      case 'message.part.delta': {
        // 只追加当前追踪消息的增量（跨消息 delta 无重置语义，不可安全切换）。
        const mid = str(payload.messageID)
        if (mid === null || mid !== liveMessageID.value) return
        if (typeof payload.text === 'string') liveText.value += payload.text
        return
      }
      case 'message.removed': {
        const mid = str(payload.messageID)
        if (mid !== null && mid === liveMessageID.value) clearLive()
        return
      }
      case 'resync': {
        // 重连/无 replay：本地流缓存不可信 → 清空 + 上抛权威恢复。
        clearLive()
        opts.onResync?.()
        return
      }
      default:
        // server.heartbeat / server.connected 仅活性（noteFrame 已计）；
        // 未知事件（含 slimapi.meta——sidecar 现网零实现）安全跳过。
        return
    }
  }

  /** 可中止 sleep（连接被 close/切换时提前返回）。 */
  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const c = controller
      if (!c || c.signal.aborted) {
        resolve()
        return
      }
      const timer = setTimeout(done, ms)
      function done(): void {
        clearTimeout(timer)
        c?.signal.removeEventListener('abort', done)
        resolve()
      }
      c.signal.addEventListener('abort', done, { once: true })
    })
  }

  async function run(): Promise<void> {
    while (!stopped) {
      const sid = sessionId.value
      if (sid === null) {
        stopped = true
        opened.value = false
        status.value = 'idle'
        return
      }
      const headers: Record<string, string> = lastEventId
        ? { ...(mode.value === 'v3' ? CLIENT_HEADERS : V2_HEADERS), 'Last-Event-ID': lastEventId }
        : mode.value === 'v3'
          ? CLIENT_HEADERS
          : V2_HEADERS
      try {
        status.value = 'connecting'
        const res = await fetch(streamUrl(sid, mode.value, opts.urlOverride), {
          headers,
          signal: controller!.signal,
          cache: 'no-store',
        })
        if (res.status === 503) {
          // token_subscriber_limit：按 Retry-After（缺省 5s）退避重试。
          status.value = 'error'
          lastError.value = `token stream 503（订阅已满）`
          const ra = Number(res.headers.get('retry-after') ?? '5')
          const backoff = Number.isFinite(ra) && ra > 0 ? ra * 1_000 : retryMs
          await wait(backoff)
          retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
          continue
        }
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim())
        if (!res.body) throw new Error('token stream response has no readable body')
        status.value = 'connected'
        lastError.value = null
        const parser = createSseParser(handleFrame)
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            parser.push(value)
            lastEventId = parser.lastEventId
          }
        }
        parser.flush()
        lastEventId = parser.lastEventId
        status.value = 'connecting' // 服务端关闭 → 退避重连
      } catch (err) {
        if (stopped) return
        status.value = 'error'
        lastError.value = err instanceof Error ? err.message : String(err)
      }
      if (stopped) return
      await wait(retryMs)
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
    }
  }

  function open(): void {
    if (opened.value) return
    if (sessionId.value === null) return
    opened.value = true
    stopped = false
    controller = new AbortController()
    void run()
  }

  function close(): void {
    stopped = true
    opened.value = false
    abortConnection()
    status.value = 'idle'
    lastError.value = null
    lastEventId = ''
    retryMs = INITIAL_RETRY_MS
    clearLive()
    frames.value = []
    heartbeatCount.value = 0
    lastEventAt.value = null
  }

  /** sid 切换：连接在途 → 关闭旧连接后对新 sid 重开；未 open 则不动作
   *  （生命周期由 open()/close() 显式管理）；null → 仅关闭。 */
  function restart(): void {
    if (!opened.value) {
      if (sessionId.value === null) close() // 兜底清理（幂等）
      return
    }
    close()
    if (sessionId.value !== null) open()
  }

  watch(sessionId, restart)
  onScopeDispose(close)

  return {
    active,
    status,
    liveText,
    liveMessageID,
    heartbeatCount,
    lastEventAt,
    lastError,
    frames,
    open,
    close,
  }
}

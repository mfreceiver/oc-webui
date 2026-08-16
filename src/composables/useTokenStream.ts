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
 * 终态判据（rev-3 F2）：live→权威交接 = 该消息全部已见 part 收到 done:true
 * （snapshot 帧恒带 done；终态标记 = 无 text 的 snapshot 携 done:true——
 * frames.py "lever 1"）。本层暴露 liveDone（seenParts 非空且 ⊆ doneParts），
 * 与 MessageView 的「权威列表已含该消息」合成交接条件；live 区块的消失
 * 仍由 digest 驱动的权威覆盖触发（避免生成中途的 digest 刷新提前清 live）。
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
  const status = ref<TokenStreamStatus>('idle')
  const lastError = ref<string | null>(null)
  const heartbeatCount = ref(0)
  const lastEventAt = ref<number | null>(null)
  /** 最近帧摘要（有界，newest last）——活性诊断，非业务数据。 */
  const frames = ref<TokenFrameSummary[]>([])

  /** 当前流式消息：liveMessageID 非空即流式进行中（active）。 */
  const liveMessageID = ref<string | null>(null)
  /**
   * 累积文本（F3 rev-3：按 part 维护）。liveParts: partID → 该 part 的累积
   * 文本；Map 迭代序 = 首次到达序（同消息多 part 按首次 snapshot 到达顺序拼接，
   * snapshot 重置该 part、delta 追加该 part）。liveText 为拼接结果的 ref 镜像。
   */
  const liveText = ref('')
  const liveParts = new Map<string, string>()
  /** F2（rev-3）终态簿记：已见 part / 已完成 part。 */
  const seenParts = new Set<string>()
  const doneParts = new Set<string>()
  /** F2（rev-3）：seenParts 非空且全部 done（live→权威交接的终态判据）。 */
  const liveDone = ref(false)

  /**
   * F5（rev-2）：open() 表达「意图常开」——sid 未到位也记住意图，watch 只跟随
   * sessionId（null→关闭、null→sid 且意图在 → 自动开流）。
   */
  let intent = false
  /**
   * F2（rev-2）连代号次：每次 startConnection 自增；一切异步回调（fetch 结算/
   * reader.read/退避定时器/帧处理）以局部捕获的 gen 对比当前值，不等即丢弃——
   * restart 先停后开不再依赖可变共享 stopped 标志，旧 run 无法复活。
   */
  let generation = 0
  /** 当前连接的 abort 手柄（连接局部创建；共享引用仅供 stopConnection 用）。 */
  let activeController: AbortController | null = null
  let running = false
  /** 跨连接持久（WHATWG Last-Event-ID 重连带）。 */
  let lastEventId = ''

  /** 流式进行中 = 正在追踪某条消息的 live part。 */
  const active = computed(() => liveMessageID.value !== null)

  function clearLive(): void {
    liveMessageID.value = null
    liveText.value = ''
    liveParts.clear()
    seenParts.clear()
    doneParts.clear()
    liveDone.value = false
  }

  /** F3（rev-3）：liveText = 各 part 按 Map 迭代序（首次到达序）拼接。 */
  function syncLiveText(): void {
    let joined = ''
    for (const part of liveParts.values()) joined += part
    liveText.value = joined
  }

  /** F2（rev-3）：seenParts 非空且 ⊆ doneParts 才算终态。 */
  function syncLiveDone(): void {
    if (seenParts.size === 0) {
      liveDone.value = false
      return
    }
    for (const part of seenParts) {
      if (!doneParts.has(part)) {
        liveDone.value = false
        return
      }
    }
    liveDone.value = true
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

  /** F3（rev-2）：业务帧 sid 校验——payload.sessionID 必须匹配当前会话。 */
  function frameSessionMatches(payload: Loose): boolean {
    return str(payload.sessionID) === sessionId.value
  }

  /**
   * 帧处理器按连接绑定（F2/F3）：gen 非当前代次整帧丢弃（含活性统计——迟到帧
   * 不得重置新连接的退避）；业务帧再校验 sessionID（connected/heartbeat 是连接
   * 级活性信号，不校验 sid）。
   */
  function makeFrameHandler(
    gen: number,
    conn: { retryMs: number },
  ): (frame: SseFrame) => void {
    return (frame) => {
      if (gen !== generation) return // F2：旧代次连接的迟到帧
      // 收到任何帧 = 连接健康 → 退避重置（同 useControlSse 策略；绑定连接局部退避）。
      conn.retryMs = INITIAL_RETRY_MS
      noteFrame(frame.event, frame.data)
      const payload = asRecord(frame.data)
      if (payload === null) return // 非 JSON 帧只进活性统计
      switch (frame.event) {
        case 'message.part.snapshot': {
          if (!frameSessionMatches(payload)) return // F3
          const mid = str(payload.messageID)
          if (mid === null) return
          // F3（rev-3）：缺 partID（非字符串）→ fail-closed 整帧丢弃。
          const pid = str(payload.partID)
          if (pid === null) return
          if (mid !== liveMessageID.value) {
            // 新消息开始（messageID 变化）→ 重置追踪（parts/簿记一并作废）。
            liveMessageID.value = mid
            liveParts.clear()
            seenParts.clear()
            doneParts.clear()
          }
          seenParts.add(pid)
          if (payload.done === true) doneParts.add(pid)
          // 有 text = 完整快照（重置该 part 文本）；truncated/终态标记（无
          // text）不动文本，只进 F2 簿记。
          if (typeof payload.text === 'string') liveParts.set(pid, payload.text)
          syncLiveText()
          syncLiveDone()
          return
        }
        case 'message.part.delta': {
          if (!frameSessionMatches(payload)) return // F3
          // 只追加当前追踪消息的增量（跨消息 delta 无重置语义，不可安全切换）。
          const mid = str(payload.messageID)
          if (mid === null || mid !== liveMessageID.value) return
          // F3（rev-3）：缺 partID → fail-closed 整帧丢弃；delta 只进自己的 part。
          const pid = str(payload.partID)
          if (pid === null) return
          seenParts.add(pid)
          // delta 意味着该 part 仍在流式（revision 严格递增下终态后无 delta；
          // 防御性回退簿记，避免 liveDone 提前为真）。
          doneParts.delete(pid)
          if (typeof payload.text === 'string') {
            liveParts.set(pid, (liveParts.get(pid) ?? '') + payload.text)
          }
          syncLiveText()
          syncLiveDone()
          return
        }
        case 'message.removed': {
          if (!frameSessionMatches(payload)) return // F3
          const mid = str(payload.messageID)
          if (mid !== null && mid === liveMessageID.value) clearLive()
          return
        }
        case 'resync': {
          if (!frameSessionMatches(payload)) return // F3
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
  }

  /** 可中止 sleep（abort 即刻返回；与连接局部 controller 绑定，F2）。 */
  function sleep(ms: number, controller: AbortController): Promise<void> {
    return new Promise((resolve) => {
      if (controller.signal.aborted) {
        resolve()
        return
      }
      const timer = setTimeout(done, ms)
      function done(): void {
        clearTimeout(timer)
        controller.signal.removeEventListener('abort', done)
        resolve()
      }
      controller.signal.addEventListener('abort', done, { once: true })
    })
  }

  async function run(gen: number, controller: AbortController): Promise<void> {
    // 连接局部退避（503 循环翻倍在连接内；新连接从 INITIAL 重新开始）。
    const conn = { retryMs: INITIAL_RETRY_MS }
    const handleFrame = makeFrameHandler(gen, conn)
    for (;;) {
      if (gen !== generation) return
      const sid = sessionId.value
      if (sid === null) return // 关闭/清空由 stopConnection 负责，直接退出
      const headers: Record<string, string> = lastEventId
        ? { ...(mode.value === 'v3' ? CLIENT_HEADERS : V2_HEADERS), 'Last-Event-ID': lastEventId }
        : mode.value === 'v3'
          ? CLIENT_HEADERS
          : V2_HEADERS
      try {
        status.value = 'connecting'
        const res = await fetch(streamUrl(sid, mode.value, opts.urlOverride), {
          headers,
          signal: controller.signal,
          cache: 'no-store',
        })
        if (gen !== generation) return // F2：fetch 结算时连接已被取代
        if (res.status === 503) {
          // token_subscriber_limit：按 Retry-After（缺省 5s）退避重试。
          status.value = 'error'
          lastError.value = `token stream 503（订阅已满）`
          const ra = Number(res.headers.get('retry-after') ?? '5')
          const backoff = Number.isFinite(ra) && ra > 0 ? ra * 1_000 : conn.retryMs
          await sleep(backoff, controller)
          if (gen !== generation) return
          conn.retryMs = Math.min(conn.retryMs * 2, MAX_RETRY_MS)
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
          if (gen !== generation) return
          if (done) break
          if (value) {
            parser.push(value)
            lastEventId = parser.lastEventId
          }
        }
        if (gen !== generation) return
        parser.flush()
        lastEventId = parser.lastEventId
        status.value = 'connecting' // 服务端关闭 → 退避重连
      } catch (err) {
        if (gen !== generation) return // close/切换 abort 引发：静默退出（F2）
        status.value = 'error'
        lastError.value = err instanceof Error ? err.message : String(err)
      }
      if (gen !== generation) return
      await sleep(conn.retryMs, controller)
      if (gen !== generation) return
      conn.retryMs = Math.min(conn.retryMs * 2, MAX_RETRY_MS)
    }
  }

  /**
   * 启动新连接：代次自增 + 连接局部 controller（共享引用仅供 stop 用）。
   * F5（rev-3）：后台挂载不开流——hidden 时只保持意图（open()/session watch
   * 均经此入口），等 visibilitychange → visible 的受控重开路径再建立连接。
   */
  function startConnection(): void {
    if (document.visibilityState === 'hidden') return
    generation += 1
    const controller = new AbortController()
    activeController = controller
    running = true
    void run(generation, controller)
  }

  /** 停当前连接：代次自增使旧 run 的一切挂起回调失效（不再可变 stopped 标志）。 */
  function stopConnection(): void {
    generation += 1
    activeController?.abort()
    activeController = null
    running = false
    status.value = 'idle'
  }

  function open(): void {
    intent = true // F5：意图常开——sid 未到位也记住，到位即自动开流
    if (running) return // 幂等
    if (sessionId.value === null) return
    startConnection()
  }

  /** 生命周期结束：清意图 + 停连接 + 全量状态复位（手动 close / dispose）。 */
  function close(): void {
    intent = false
    stopConnection()
    lastError.value = null
    lastEventId = ''
    clearLive()
    frames.value = []
    heartbeatCount.value = 0
    lastEventAt.value = null
  }

  /**
   * F5（rev-2）：watch 只跟随 sessionId——null → 关闭；sid 变化/到位且意图在 →
   * 重开。旧会话的 live 缓存与 Last-Event-ID 不跨会话（连接按 sid 键控）。
   */
  function onSessionChange(): void {
    stopConnection()
    clearLive()
    lastEventId = ''
    if (sessionId.value !== null && intent) startConnection()
  }

  /**
   * F4（rev-2，mvp-plan §3.1「切后台即断开」）：hidden → 停当前流（保留意图/
   * live/Last-Event-ID——断开是暂停，重连是继续）；visible → 按 sessionId 非
   * null 受控重开。与 sid 切换竞态由同一 generation 机制隔离（迟到回调全失效）。
   */
  function onVisibility(): void {
    if (document.visibilityState === 'hidden') {
      if (running) stopConnection()
    } else if (document.visibilityState === 'visible') {
      if (intent && sessionId.value !== null && !running) startConnection()
    }
  }

  watch(sessionId, onSessionChange)
  document.addEventListener('visibilitychange', onVisibility)
  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', onVisibility)
    close()
  })

  return {
    active,
    status,
    liveText,
    liveMessageID,
    liveDone,
    heartbeatCount,
    lastEventAt,
    lastError,
    frames,
    clearLive,
    open,
    close,
  }
}

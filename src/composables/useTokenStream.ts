/**
 * Token-stream SSE 消费 composable（M2 Wave2-T1，docs/archive/mvp-plan.md §8 M2 出口）。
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
 *      resync {reason,sessionID}——仅 continuity 值域（reconnect_no_replay/
 *        replay_gap/replay_expired/epoch_changed）上抛 onResync + 清本地缓存；
 *        session_idle 不在其列（正常 generation 完成：置 liveDone + onSessionIdle，
 *        非断裂），token_memory_limit 亦不在其列（4.12.0 修订六降级 advisory，
 *        零动作零上抛）；
 *      server.heartbeat {} / server.connected {sessionID} → 活性统计，
 *        不进 liveText；
 *      未知事件（契约演进新增、当前未消费）→ 安全跳过；slimapi.meta 为 v4 首帧
 *        协商帧（C-061/C-062），由 sse/connect 层消费，不进本分派。
 *  - partEventRevision 供乱序参考；v4 帧序由 SSE id seq 保证（C-060 带_id 帧
 *    严格单调不减；C-069 tombstone 重放照常消耗 seq）。CQ-004：本层按
 *    (messageID,partID) 嵌套 Map 账本消费 partEventRevision——严格数值校验
 *    （安全非负整数，否则 fail-open）+ strict> 才放行，作为 replayDedup
 *    （(epoch,seq) 连接域）之外的乱序第二防线。CQ-001：v4 wire 结构性不发布
 *    snapshot 族（fanout _deliver_v3_only），live 追踪由首 delta 在空态认领
 *    建立（三态：null→认领 / 同 mid→追加 / 异 mid→拒绝，mid 换代只经
 *    clearLive 换代边界）；snapshot 分支保留为 v3 legacy 防御路径。
 *
 * 终态判据（rev-4 F2）：snapshot{done:true} 是 **part 级** 终态（hub.py:24-31
 * 的顺序/终态不变量限定单个 (sid,mid,pid)）——p1 done 后新 part p2 仍可开始，
 * 不能作 message/generation 终态。真正的 generation 终态 = resync
 * {reason:'session_idle'}（hub.py:957-988：upstream idle → 清退 session 全部
 * live parts 并 fanout 该帧）。本层暴露 liveDone（session_idle 置真、新内容
 * 到达回落）；MessageView 另以该帧触发立即权威刷新，刷新成功并且列表含该消息
 * 后才交接。session_idle 不上抛 onResync：它是正常完成回调；冷启动恢复（清列表/
 * 翻页 drain/展开重验）留给真正的连续性断裂（reconnect_no_replay 等）。
 *
 * v4-only：URL 恒 `?v=4`，零版本头。
 *
 * B5b-2（v4-only，F7 冻结）：接入 src/sse/replay.ts 重放去重（token 域 ID
 * `t:<sid>:<epoch>:<seq>`，本 composable 独立实例与全局流 /slimapi/events
 * 互不污染）；重连带 Last-Event-ID → sidecar 窗口内回放 → 已见帧
 * （seq ≤ lastApplied）抑制、仅缺口帧进入上方 switch（O(缺口)）。
 * resync 全量回退路径不变（continuity 值域 reconnect_no_replay/replay_gap/
 * replay_expired/epoch_changed → opts.onResync 冷启动；session_idle 与
 * token_memory_limit 不在该路径——前者正常完成回调，后者 advisory 零动作）。
 */

import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { WIRE_VERSION, wireVersionParam } from '../api/protocol'
import { clientIdentityHeaders } from '../api/clientIdentity'
import { createSseParser, type SseFrame, type SseParser } from '../sse/parse'
import { createSseReplayDedup } from '../sse/replay'

export type TokenStreamStatus = 'idle' | 'connecting' | 'connected' | 'error'

export interface TokenFrameSummary {
  event: string
  at: number
  /** 完整 data（不截断；消费方自行 JSON.parse）。 */
  data: string
}

export interface UseTokenStreamOptions {
  /** continuity resync（reconnect_no_replay/replay_gap/replay_expired/
   * epoch_changed）上抛——接 useMessages.onResync 权威冷启动。session_idle
   * （正常完成，走 onSessionIdle）与 token_memory_limit（4.12.0 修订六
   * advisory 零动作）不经此上抛。 */
  onResync?: () => void
  /** 正常 generation 完成（session_idle）——与连续性 resync 分开接线。 */
  onSessionIdle?: () => void
  /** 测试注入（退避 sleep 走真实 setTimeout，默认）。 */
  urlOverride?: string
}

const INITIAL_RETRY_MS = 1_000
const MAX_RETRY_MS = 30_000
const MAX_FRAMES = 50
const HEARTBEAT_EVENT = 'server.heartbeat'

const CLIENT_HEADERS: Record<string, string> = {
  ...clientIdentityHeaders(),
  Accept: 'text/event-stream',
}

function streamUrl(sid: string, override?: string): string {
  if (override) return override
  const base = `/slimapi/sessions/${encodeURIComponent(sid)}/stream`
  return `${base}?${new URLSearchParams([wireVersionParam(WIRE_VERSION)]).toString()}`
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

/**
 * CQ-004：partEventRevision (mid,pid) 域去重账本。嵌套 Map 作无碰撞复合键
 * （拼串键会被含分隔符的 ID 撞键）；严格数值校验——仅安全非负整数参与，
 * 缺失/非数/非整数/负数 fail-open 放行且不写账本。check = 原子「strict>
 * 校验并更新」：rev ≤ 已见水位 → 丢弃（不推进）。与 replayDedup（(epoch,
 * seq) 连接域）正交互补：后者先执行，本层兜住 seq 世界外的乱序回退。
 * 清理生命周期精确对齐 live 追踪：clearLive→clear、resetForNewMessage→
 * forgetMessage（换出 mid）、adoptFinalParts→逐 part forgetPart（部分收口
 * 不丢同消息其它 part 水位）；普通网络重连 / visibility pause-resume /
 * token_memory_limit 均不清账本（无换代语义）。
 */
function createPartRevisionLedger() {
  const byMessage = new Map<string, Map<string, number>>()
  return {
    /** rev ≤ 该 (mid,pid) 已见水位 → false（整帧丢弃）；否则记账并放行。 */
    check(mid: string, pid: string, rev: unknown): boolean {
      if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 0) return true
      let parts = byMessage.get(mid)
      if (parts === undefined) {
        parts = new Map<string, number>()
        byMessage.set(mid, parts)
      }
      const last = parts.get(pid)
      if (last !== undefined && rev <= last) return false
      parts.set(pid, rev)
      return true
    },
    /** /full 终态收口（adoptFinalParts）：仅清该 part 水位（禁整表 clear）。 */
    forgetPart(mid: string, pid: string): void {
      byMessage.get(mid)?.delete(pid)
    },
    /** 换出消息（resetForNewMessage）：清该 mid 全部 part 水位。 */
    forgetMessage(mid: string): void {
      byMessage.delete(mid)
    },
    /** live 终结（clearLive）：账本随 live 追踪全清。 */
    clear(): void {
      byMessage.clear()
    },
  }
}

export function useTokenStream(sessionId: Ref<string | null>, opts: UseTokenStreamOptions = {}) {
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
  /**
   * F2（rev-4）generation 终态：resync{reason:'session_idle'} 置真；任何新
   * 内容（snapshot 有 text / delta）到达回落 false。不参与文本累积。
   */
  const liveDone = ref(false)
  /**
   * N1（rev-4）截断状态：truncated:true 的 part 清累积并 disabled（后续帧
   * 全部丢弃）；liveTruncated 供 UI 显示截断标记。
   */
  const truncatedParts = new Set<string>()
  const liveTruncated = ref(false)
  /**
   * β（4.12.0 修订六终态收口）：/full time.end 已收口的 part 集（REST-owned
   * ——流所有权解除）。同 part 后续流帧防御性丢弃：服务端对被逐 part 本就
   * 拦截流事件（恢复协议 v2），客户端双保险——防迟到帧把已收口的文本覆写、
   * 或把 liveDone 打回 false 破坏交接。生命周期随 live 追踪（clearLive /
   * resetForNewMessage 一并清空；close/onSessionChange 经 clearLive 覆盖）。
   */
  const restOwnedParts = new Set<string>()

  /**
   * Q2（question-sync）：断流冻结快照——continuity resync 清空 live 前的
   * 展示保底（messageID + 拼接文本）。以 ref 暴露供渲染侧持续消费（frozen
   * 常驻可接受，见规格 §3）。（4.12.0 修订六：token_memory_limit 已降级
   * advisory 零动作，不再产生冻结。）清除时机：权威 fresh read 确认同
   * messageID（clearFrozenLive，消息层结算后按 ID 定点清）/ 新 snapshot 重建
   * live（generation 翻页异 mid）/ message.removed 确认 / 会话切换 / close。
   * frozen 跨 session/message generation 不可复用。
   */
  const frozenLive = ref<{ messageID: string; text: string } | null>(null)

  /**
   * Q2 rev-4：显式冻结回合 epoch（单调递增）——连续 continuity resync 下
   * freezeLive() 可能 no-op（live 已被前次事件清空），frozen 快照对象身份
   * 不变，消费侧无法凭身份推断回合边界（前次恢复在途读会被误判 post-freeze
   * 证据）。每次实际冻结事件（建立了新快照，或事件时已有冻结快照存续）都
   * +1 翻代；无 live 且无冻结的事件不推进（无可保护内容）。会话切换/close
   * 归零（回合生命周期随 frozen）。
   */
  const freezeEpoch = ref(0)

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

  // B5b-2（v4-only）：token 域重放去重——与 lastEventId 同级跨重连持久（同
  // sid 会话内）；sid 切换/close 时随 lastEventId 一并 reset（连接按 sid 键控，
  // 旧会话序号世界不得抑制新会话 seq）。expectedSid 动态读当前会话——跨 sid
  // 域 ID 不参与去重（fail-safe，见 replay.ts）。
  const replayDedup = createSseReplayDedup('token', { expectedSid: () => sessionId.value })

  // CQ-004：(mid,pid) 域 partEventRevision 账本——与 live 追踪同生命周期
  //（清理点见 createPartRevisionLedger 注释；重连/visibility/memory-limit
  // 不清——账本跨连接持续有效，mid 换代边界才作废）。
  const partRevisions = createPartRevisionLedger()

  // β 门控 BLOCK-1（修订六终态收口）：**streamOwned 所有权账本**（独立于
  // liveParts——不以保留文本的 Map 兼任所有权）。凡当前 live 消息的
  // snapshot/delta 业务帧（含 truncated:true 的 1MiB drop part——文本被清、
  // 流帧禁写，但**所有权不解除**）即登记；解除仅三条路径：匹配的 /full
  // time.end 收口（adoptFinalParts）、新消息 resetForNewMessage、clearLive。
  // hasUnfinishedStreamParts 以本账本为准——被 drop 的唯一 part 仍是未完成
  // streamOwned，revision 对账照发 /full，终态可收口。
  const streamOwnedParts = new Set<string>()

  /**
   * CQ-003：流所有权账本版本（轻量通知 ref）——streamOwned/restOwned 是普通
   * Set（非响应式），unfinishedStreamParts computed 依赖本版本重算。仅在集合
   * **实际变化**时 bump（幂等变异——重复 final、空集 clear——不翻版本）。
   * 变异统一收敛到 registerStreamOwned/settleRestOwned/clearOwnershipLedgers
   * 三 helper，禁止散落直改集合（漏 bump = 响应式消费面读到陈旧值）。
   */
  const streamLedgerVersion = ref(0)

  /** 所有权登记（snapshot/delta 业务帧即开流；已登记幂等 no-op）。 */
  function registerStreamOwned(pid: string): void {
    if (streamOwnedParts.has(pid)) return
    streamOwnedParts.add(pid)
    streamLedgerVersion.value += 1
    liveDone.value = false // 二轮 BLOCK-B2：新 part 开流即回落（不依赖 text）
  }

  /** REST 收口登记（/full time.end）；已收口幂等返回 false（重复 final 无进展）。 */
  function settleRestOwned(pid: string): boolean {
    if (restOwnedParts.has(pid)) return false
    restOwnedParts.add(pid)
    streamLedgerVersion.value += 1
    return true
  }

  /** 双集合清空（clearLive / resetForNewMessage 换代边界）；空集 no-op 不 bump。 */
  function clearOwnershipLedgers(): void {
    if (streamOwnedParts.size === 0 && restOwnedParts.size === 0) return
    streamOwnedParts.clear()
    restOwnedParts.clear()
    streamLedgerVersion.value += 1
  }

  /** 流式进行中 = 正在追踪某条消息的 live part。 */
  const active = computed(() => liveMessageID.value !== null)

  function clearLive(): void {
    liveMessageID.value = null
    liveText.value = ''
    liveParts.clear()
    truncatedParts.clear()
    clearOwnershipLedgers() // streamOwned/restOwned（CQ-003：版本随实际清空翻动）
    partRevisions.clear() // CQ-004：账本随 live 终结全清（换代边界）
    liveTruncated.value = false
    liveDone.value = false
  }

  /** Q2：冻结当前 live 快照（断流清 live 前调用；无追踪消息则 no-op）。 */
  function freezeLive(): void {
    const mid = liveMessageID.value
    if (mid === null) return
    frozenLive.value = { messageID: mid, text: liveText.value }
  }

  /** Q2：权威确认冻结消息已落地 → 按 ID 定点清除（ID 不匹配则不动）。 */
  function clearFrozenLive(messageID: string): boolean {
    if (frozenLive.value?.messageID !== messageID) return false
    frozenLive.value = null
    return true
  }

  /**
   * β（4.12.0 修订六终态收口五步）：live 消息是否仍有未完成 streamOwned
   * part——**查 streamOwnedParts 所有权账本**（BLOCK-1：truncated/drop part
   * 文本虽被清，所有权仍在账本 → 仍属未完成，/full 收口对账照触发）。
   * 全部收口（restOwned）→ false；新 part 开流即重新满足。非响应式
   * （普通 Set；调用方在对账回调内即时读取当前值）。
   */
  function hasUnfinishedStreamParts(): boolean {
    for (const pid of streamOwnedParts) {
      if (!restOwnedParts.has(pid)) return true
    }
    return false
  }

  /**
   * CQ-003-A2：这组 finals 是否**单独**完成当前全部 outstanding streamOwned
   * part 的收口（每个未收口 part 都在本组携带 terminal final）。供 closure
   * /full 缓存候选的完整性判定：部分收口/混合来源完成（items 先收掉一部分，
   * 本次响应只补剩余）以外的语义由调用方掌握，但「本响应缺任一 outstanding
   * part 的 final」→ 永不完整，不得成为 handover 持久化候选。必须在
   * adoptFinalParts **之前**调用（adopt 会把本组记入 restOwned，之后再查恒真）。
   */
  function finalsCompleteOutstanding(finals: ReadonlyArray<{ partID: string; text?: string | null }>): boolean {
    for (const pid of streamOwnedParts) {
      if (restOwnedParts.has(pid)) continue
      if (!finals.some((f) => f.partID === pid)) return false
    }
    return true
  }

  /**
   * CQ-003：hasUnfinishedStreamParts 的响应式镜像——先读账本版本 ref 再调用
   * 命令式实现，集合每次实际变异后依赖方（handover 门 computed）自动重算。
   * 命令式版本保留给对账回调（闭包检查、adopt 后即时判定）。
   */
  const unfinishedStreamParts = computed(() => {
    void streamLedgerVersion.value
    return hasUnfinishedStreamParts()
  })

  /**
   * β（4.12.0 修订六 §7.7 终态 REST 合并规则）：/full 终态收口——REST 终稿
   * 覆盖对应 part、标记完成、解除 streamOwned（登记 restOwned，后续流帧
   * 防御性丢弃）。**唯一合法的 REST→live 覆盖通道**：普通 GET/delta 的
   * part 数据永不写入 liveText（双源合并覆盖禁令——REST 对流式 part 非
   * 权威），仅 /full 携带的非空 time.end 终态放行覆盖。text=null（折叠/
   * 非文本 part 无法携带终稿）→ 保留已累积流式文本，仅解除所有权。全部
   * tracked part 收口 → liveDone=true（generation 收口语义同 session_idle：
   * 不 clearLive——交接由消息层 liveInList && liveDone 既有门合成；新
   * part 开流则按既有回落规则翻 false 续流）。mid 失配（live 翻代/已清）
   * → 整体 no-op 返回 false。
   *
   * BLOCK-2（同 part 交集）：终态采用必须与当前 outstanding streamOwned
   * ID 求交集——只接受 partID ∈ streamOwnedParts 的 finals；历史消息/
   * REST-only part（对账响应中同消息的旧 part 等）忽略，不进入 live 行
   * （不污染 part 顺序、不虚增收口）。返回是否有任何 part 被收口。
   */
  function adoptFinalParts(
    messageID: string,
    finals: ReadonlyArray<{ partID: string; text: string | null }>,
  ): boolean {
    if (liveMessageID.value !== messageID) return false
    let adopted = false
    for (const f of finals) {
      if (!streamOwnedParts.has(f.partID)) continue // BLOCK-2：非 streamOwned part 忽略
      // CQ-003：已 restOwned 的重复 final 不计收口进展（同 part 二次 /full、
      // 重复 digest → adopted=false，调用侧不得据此 re-gate / 重发 /full）。
      if (!settleRestOwned(f.partID)) continue
      // CQ-004：逐 part 清 revision 水位（禁整表 clear——多 part 部分收口
      // 不得丢未收口 part 的去重水位）。
      partRevisions.forgetPart(messageID, f.partID)
      if (f.text !== null) liveParts.set(f.partID, f.text)
      adopted = true
    }
    if (adopted) syncLiveText()
    if (adopted && !hasUnfinishedStreamParts()) liveDone.value = true
    return adopted
  }

  /** F3（rev-3）：liveText = 各 part 按 Map 迭代序（首次到达序）拼接。 */
  function syncLiveText(): void {
    let joined = ''
    for (const part of liveParts.values()) joined += part
    liveText.value = joined
  }

  /** 新消息开始（messageID 变化）→ parts/截断/所有权/终态/REST-owned 一并作废。
   * CQ-004：必须在 liveMessageID 认领新值**之前**调用——内部捕获换出 mid 清
   * revision 账本（若晚于认领调用会漏清旧 mid，账本无界滞留）。 */
  function resetForNewMessage(): void {
    const outgoing = liveMessageID.value
    if (outgoing !== null) partRevisions.forgetMessage(outgoing)
    liveParts.clear()
    truncatedParts.clear()
    clearOwnershipLedgers() // CQ-003：版本随实际清空翻动
    liveTruncated.value = false
    liveDone.value = false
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
    conn: { retryMs: number; parser?: SseParser },
  ): (frame: SseFrame) => void {
    return (frame) => {
      if (gen !== generation) return // F2：旧代次连接的迟到帧
      // 收到任何帧 = 连接健康 → 退避重置（同 useControlSse 策略；绑定连接局部退避）。
      conn.retryMs = INITIAL_RETRY_MS
      noteFrame(frame.event, frame.data)
      // B5b-2：v4 id 去重（活性/诊断统计照常——重放帧也是活性信号；仅业务
      // 投放被抑制）：重放已见帧不再进入 switch，缺口帧照常累积 live parts。
      if (!replayDedup.admit(frame)) return
      const payload = asRecord(frame.data)
      if (payload === null) return // 非 JSON 帧只进活性统计
      switch (frame.event) {
        case 'message.part.snapshot': {
          // v3-only legacy：v4 wire 结构性不发布 snapshot 族（fanout
          // _deliver_v3_only）——分支保留为防御路径（后续 cleanup 批次可删）。
          if (!frameSessionMatches(payload)) return // F3
          const mid = str(payload.messageID)
          if (mid === null) return
          // F3（rev-3）：缺 partID（非字符串）→ fail-closed 整帧丢弃。
          const pid = str(payload.partID)
          if (pid === null) return
          if (mid !== liveMessageID.value) {
            // 新消息开始（messageID 变化）→ 重置追踪。CQ-004：reset 先于认领
            // 执行——内部捕获换出 mid 清 revision 账本。
            resetForNewMessage()
            liveMessageID.value = mid
            // Q2：snapshot 重建 live（generation 翻页异 mid）→ 冻结快照
            // 使命终结，立即清冻。
            frozenLive.value = null
          }
          // β 二轮 BLOCK-B1：REST-owned（/full time.end 已收口）守卫前置——
          // 迟到 truncated snapshot 也不得删 REST 终稿/置截断态（收口不可被
          // 流帧逆转），也不重新建立所有权。
          if (restOwnedParts.has(pid)) return
          // CQ-004：snapshot 分支同过 revision 门（两层防线一致；v3 帧多不
          // 携带 partEventRevision → fail-open 照常放行）。
          if (!partRevisions.check(mid, pid, payload.partEventRevision)) return
          // N1（rev-4，hub.py:1339-1345/1427-1450）：truncated:true（done 真假
          // 同规）→ 清该 part 累积 + disabled；服务端 oversized 路径保留
          // LivePart 会继续发 orphan delta——disabled 后全部丢弃。
          // β BLOCK-1：truncated **只清文本、禁后续流帧写该 part**——所有权
          // 不解除（1MiB drop part 仍是未完成 streamOwned，终态经 /full 收口）。
          // 二轮 BLOCK-B2：新登记的 streamOwned part 统一令 liveDone 回落
          // false（不依赖 text——未完成集合增长时不得停留终态）。
          if (payload.truncated === true) {
            registerStreamOwned(pid)
            truncatedParts.add(pid)
            liveTruncated.value = true
            liveParts.delete(pid)
            syncLiveText()
            return
          }
          if (truncatedParts.has(pid)) return // disabled part：后续快照不再累计
          registerStreamOwned(pid)
          // 有 text = 完整快照（重置该 part 文本）；无 text 的 done 标记
          // （lever 1）是 part 级终态，不作 generation 判据（F2 rev-4）。
          if (typeof payload.text === 'string') {
            liveParts.set(pid, payload.text)
            liveDone.value = false // 新内容开始 → generation 终态回落
          }
          syncLiveText()
          return
        }
        case 'message.part.delta': {
          if (!frameSessionMatches(payload)) return // F3
          const mid = str(payload.messageID)
          if (mid === null) return
          // F3（rev-3 + CQ-001 返工）：缺/非法 partID → fail-closed 整帧丢弃。
          // 校验必须**先于**三态认领门——否则首个非法 partID 的 delta 会先认领
          // liveMessageID，留下「active 但无 part」的假 live，并阻塞后续异 mid
          // 的合法首认领；同时该帧不触碰任何账本/状态。
          const pid = str(payload.partID)
          if (pid === null) return
          // CQ-001（v4 live 初始化断链修复）：delta 三态认领——v4 wire 结构性
          // 不发布 snapshot 族，live 追踪只能由首 delta 在**空态**建立：
          //   null → 认领（写死附属动作，对齐 snapshot 认领路径）；
          //   同 mid → 追加；
          //   异 mid → 拒绝且不推进 revision 账本（迟到旧消息帧；mid 换代
          //   只能经 clearLive 换代边界后由 null 态重新认领，禁止换代）。
          if (liveMessageID.value === null) {
            resetForNewMessage() // 清 message-local 态（parts/双 ownership/截断/done）
            liveMessageID.value = mid // 首认领（仅空态）
            frozenLive.value = null // 对齐 snapshot 认领路径的清冻
            syncLiveText() // 派生缓存与已清空的 liveParts 重算同步（= ''）
          } else if (mid !== liveMessageID.value) {
            return // 异 mid 拒绝：不切换、不重置、不推进账本
          }
          if (truncatedParts.has(pid)) return // N1：orphan delta 丢弃
          // β：REST-owned part（/full time.end 已收口）——流帧防御性丢弃，
          // 也不重新建立所有权（收口不可被流帧逆转）。
          if (restOwnedParts.has(pid)) return
          // CQ-004：partEventRevision strict> 门——任何文本/ownership 写入前
          // 校验（原子检查并更新）；字段缺失/无效 fail-open 放行且不写账本。
          if (!partRevisions.check(mid, pid, payload.partEventRevision)) return
          registerStreamOwned(pid)
          if (typeof payload.text === 'string') {
            liveParts.set(pid, (liveParts.get(pid) ?? '') + payload.text)
            liveDone.value = false // 新内容到达 → generation 终态回落
          }
          syncLiveText()
          return
        }
        case 'message.removed': {
          if (!frameSessionMatches(payload)) return // F3
          const mid = str(payload.messageID)
          if (mid !== null && mid === liveMessageID.value) clearLive()
          // Q2：removed 确认的是冻结消息（权威 tombstone）→ 清冻。
          if (mid !== null && frozenLive.value?.messageID === mid) frozenLive.value = null
          return
        }
        case 'resync': {
          if (!frameSessionMatches(payload)) return // F3
          // F2（rev-4，hub.py:957-988）：session_idle = generation 终态（upstream
          // idle 已清退全部 live parts）。置 liveDone 即可——不 clearLive（交接
          // 由 liveInList && liveDone 合成，提前清会让消息在权威落地前消失）、
          // 不上抛 onResync（权威终稿由控制面 digest 落地；冷启动恢复留给真正
          // 的连续性断裂）。
          if (str(payload.reason) === 'session_idle') {
            liveDone.value = true
            opts.onSessionIdle?.()
            return
          }
          // 4.12.0 修订六（恢复协议 v2）：token_memory_limit 降级为可重放
          // advisory 业务帧——服务端流**不终止**（区别于 session_idle/
          // session_deleted），带 id: + payload seq 写重放日志；被驱逐 part
          // 的尾部 delta 丢弃不上 wire，其余 part 增量先 flush 再发 resync。
          // 客户端收到当下**零专用恢复动作**：不清 live、不清冻结快照、不清
          // 游标（外层 + parser）、不断连不重连、不上抛任何回调、freezeEpoch
          // 不推进——未驱逐 part 照常按 (scope, sid, epoch) 账本 strict >
          // 消费（replayDedup.admit 已在帧分发前统一执行）；被驱逐 part 本
          // 进程内 REST-owned（后续流事件被服务端拦截），其终态经
          // message.part.updated → messagesRevision bump → digest → 常规对账
          // 收敛（批次 β 实现终态收口，本批不动）。noteFrame 活性统计同样
          // 已在帧分发前统一完成——此处仅识别分档后直接返回。
          if (str(payload.reason) === 'token_memory_limit') {
            return
          }
          // 连续性断裂（v4 冻结值域 reconnect_no_replay/replay_gap/
          // replay_expired/epoch_changed，均无 id:）：本地流缓存不可信 →
          // 清空 + 上抛权威恢复。
          // B5b rev-2 F1（终止性）：接纳 continuity resync 即同步清空跨连接
          // 游标，且在 opts.onResync() 之前完成——否则 resync 后、首个新业务
          // ID 前再断线，下一连接携旧游标再次命中同一 resync 分支 → 恢复循环。
          // 上方 session_idle 是 generation 终态而非连续性断裂，不清游标；
          // v3 无 id: 帧清空为无害 no-op。
          //
          // R3（rev-3 F1 oracle 双清）：真实存量连接上 parser 仍持流级旧 ID——
          // 读循环在 push() 返回后按 `parser.lastEventId !== ''` 回写外层，只清
          // 外层会被同一次 push 的回写撤销。conn.parser 由 run() 在
          // createSseParser 后立即回填（makeFrameHandler 创建先于 parser，闭包
          // 直引 run() 局部变量在创建时序上必为 undefined——oracle 陷阱 3）。
          // Q2：清 live 前冻结展示快照；权威恢复由 onResync 既有链路覆盖。
          freezeLive()
          // Q2 rev-4：冻结事件翻代（连续 continuity break 下 freezeLive
          // no-op——已有冻结快照存续即构成新回合；前次恢复在途读不得再算
          // post-freeze 证据。先于 onResync 回调推进）。
          if (frozenLive.value !== null) freezeEpoch.value += 1
          clearLive()
          lastEventId = ''
          conn.parser?.clearLastEventId()
          opts.onResync?.()
          return
        }
        default:
          // server.heartbeat / server.connected 仅活性（noteFrame 已计）；
          // 未知事件安全跳过（slimapi.meta 由 connect 层协商消费，不进该分派）。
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
    // R3：parser 字段 = 当前连接 parser 槽位（每次 createSseParser 后回填）——
    // resync 双清点经此触达流级游标。
    const conn: { retryMs: number; parser?: SseParser } = { retryMs: INITIAL_RETRY_MS }
    const handleFrame = makeFrameHandler(gen, conn)
    for (;;) {
      if (gen !== generation) return
      const sid = sessionId.value
      if (sid === null) return // 关闭/清空由 stopConnection 负责，直接退出
      const headers: Record<string, string> = {
        ...CLIENT_HEADERS,
        ...(lastEventId ? { 'Last-Event-ID': lastEventId } : {}),
      }
      try {
        status.value = 'connecting'
        const res = await fetch(streamUrl(sid, opts.urlOverride), {
          headers,
          signal: controller.signal,
          cache: 'no-store',
        })
        if (gen !== generation) return // F2：fetch 结算时连接已被取代
        if (res.status === 503) {
          // token_subscriber_limit：按 Retry-After（缺省 5s）退避重试。
          status.value = 'error'
          lastError.value = `token stream HTTP 503`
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
        conn.parser = parser // R3：resync 双清触达点（见 conn 声明处注释）
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (gen !== generation) return
          if (done) break
          if (value) {
            parser.push(value)
            // F1（rev-sgpt B5b 终审）：绝不用空值覆盖已持久游标——本连接若
            // 尚未收到任何 `id:`（无 ID meta / 空流 / 首个 replay 帧前断开），
            // 无条件回写会清空上一连接的 Last-Event-ID，重连即丢失增量恢复
            // 起点。只在 parser 流内实际前进到新的 id: 时回写。
            if (parser.lastEventId !== '') lastEventId = parser.lastEventId
          }
        }
        if (gen !== generation) return
        parser.flush()
        // 末尾未终结的 `id:` 行（flush 处理）同样计入；空值仍不覆盖（F1）。
        if (parser.lastEventId !== '') lastEventId = parser.lastEventId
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
    replayDedup.reset() // B5b-2：序号世界随会话终结
    clearLive()
    frozenLive.value = null // Q2：冻结快照不跨生命周期
    freezeEpoch.value = 0 // Q2 rev-4：回合代次随快照终结归零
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
    frozenLive.value = null // Q2：冻结快照不跨会话
    freezeEpoch.value = 0 // Q2 rev-4：回合代次随快照终结归零
    lastEventId = ''
    replayDedup.reset() // B5b-2：跨会话序号世界不迁移
    if (sessionId.value !== null && intent) startConnection()
  }

  /**
   * F4（rev-2，docs/archive/mvp-plan.md §3.1「切后台即断开」）：hidden → 停当前流（保留意图/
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
    liveTruncated,
    frozenLive, // Q2：断流冻结快照（渲染保底）
    freezeEpoch, // Q2 rev-4：冻结回合代次（连续断流翻代，消费侧回合边界）
    heartbeatCount,
    lastEventAt,
    lastError,
    frames,
    clearLive,
    clearFrozenLive, // Q2：权威确认后按 messageID 定点清冻
    hasUnfinishedStreamParts, // β（修订六终态收口）：/full 对账触发判据
    unfinishedStreamParts, // CQ-003：同判据响应式镜像（handover 门依赖）
    finalsCompleteOutstanding, // CQ-003-A2：/full 缓存候选完整性判定（adopt 前调用）
    adoptFinalParts, // β（修订六终态收口）：/full time.end 唯一 REST→live 覆盖通道
    open,
    close,
  }
}

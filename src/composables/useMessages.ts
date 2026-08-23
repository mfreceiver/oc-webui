/**
 * 消息主视图 composable（M1，docs/archive/mvp-plan.md §4 屏 2 + §8 M1 出口）。
 *
 * 持有：升序消息骨架列表（旧→新，新在底）、首页游标分页（loadMore 向旧翻页）、
 * placeholder 展开（full 替换 + expanded 防重 + 独立错误/重试，R4）、
 * digest 节流首页刷新（已展开消息不回退为 skeleton）。
 *
 * 分页语义（endpoints.ts MessagesQuery）：
 *  - loadInitial：getMessages {limit:100} 最新一页（首开分页；INITIAL_LIMIT），
 *    成功后 pagesLoaded 按 ceil(条数/PAGE_LIMIT) 折算页深（100 条 → 2）；
 *  - loadMore：getMessages {before: nextCursor, limit:50} 更旧一页，前插列表；
 *  - refresh / resyncRecovery 首页仍 {limit:50}（PAGE_LIMIT——刷新深度与 drain 预算不变）；
 *  - hasMore ≡ nextCursor !== null（Page.complete 同义，推导为准）。
 *
 * onDigest / onResync（由上层接线，HomeView）：
 *  - onDigest：payload.sessionID !== 当前会话 → 忽略；
 *  - onResync（server.connected / resync，M1 出口「断网重连恢复」）：
 *    **权威冷启动恢复**（v4 契约 §7.2 Last-Event-ID 分类/resync 值域：resync 无 replay、
 *    客户端必须复用冷启动流程；sidecar global_hub "a resync means the client
 *    cold-starts"；:298 message.removed / message.part.removed **不产生 digest**——
 *    refresh-only 会永久保留已删深页消息与陈旧 full）。流程见 resyncRecovery；
 *  - 两者共用同一 ≤1/5s trailing 节流窗口（风暴合并；resync 升级覆盖 refresh，
 *    同 useDirectories/useRecentSessions 的 trailing 合并模式）；Q3 起 resync
 *    在退避窗外走**零延迟** queueMicrotask 级合并（同批帧合一，见 onResync），
 *    仅退避窗内降级回 trailing 定时器；
 *  - digest 的首页刷新只替换首页数据：更深页的旧消息按「锚点合并」保留，
 *    已展开的 full 消息按 id 保留旧对象（**不回退**——digest 只表示增量追加，
 *    删除走 resync 重验证）；resync 则整体以权威数据为准（见 resyncRecovery）；
 *  - 初始/刷新/恢复加载在途时帧到达 → pendingDigest，权威加载结算后补偿调度
 *    一次（合并语义——慢刷新期间连续 digest 不反复作废在途者，防刷新饥饿；
 *    resync 升级仍可有意接管在途 refresh——权威优先）；用户展开在权威加载
 *    在途期间被守卫拒绝（防 expanded+placeholder 死态，见 expandMessage）。
 *
 * 竞态防护——统一「代次-闸门所有权」策略（rev 第五轮系统性收敛）：
 *  - epoch（会话世代）：切换会话作废一切在途响应；
  *  - refreshSeq（代次）：loadInitial / refresh / resyncRecovery 启动时经
  *    bumpSeq() **原子切换**——自增代次 + 归还全部旧代次闸门（loading /
  *    loadingMore / refreshing / expanding / expandingSeq / recovering，
  *    以及在途差分：deltaEpoch 推进 + deltaInFlight 释放 + pendingDelta
  *    清账；调用方随后各自重新占用所需闸门）。此后任何在途旧请求：响应
  *    落地被 (gen, seq) 校验整包丢弃零副作用（含失败分支；差分另受
  *    deltaEpoch 序列号闸——永不结算的差分不再锁死差分通道）；
  *  - 代次跟随者（loadMore / fetchAndSwapFull / fetchDelta）：入口捕获当前
  *    代次、不切换；首页加载/刷新/恢复在途期间 loadMore 被守卫拒绝
  *    （loading / refreshing / recovering 任一为真——游标未稳）；旧翻页/
  *    旧 full/旧差分晚到一律按代次（差分加 deltaEpoch）丢弃；
 *  - 所有权释放通则：每个异步操作的 finally 释放闸门前必须验证
 *    gen===epoch && seq===refreshSeq（fetchAndSwapFull 用槽位所有权
 *    expandingSeq.get(mid)===seq）——bumpSeq 清空后的 stale finally 直接
 *    跳过，不抛错、不误清新代次的闸。永不结算的旧请求不再永久占闸；
 *  - 恢复并发：resyncRecovery **不设重入闸**（代次接管语义——新恢复启动即
 *    作废旧恢复并归还其闸，防永不结算的恢复锁死 retryRecovery）；
 *    recovering 是当前代次的派生标志，UI 禁用语义不变；
 *  - 恢复失败与普通刷新失败分立：recoveryError 只由 resyncRecovery 失败置位，
 *    横幅重试走 retryRecovery()（完整冷启动，复用失败前的 drain 上下文），
 *    不得降级 refresh（mergeFirstPage 会保留非权威深页）。
 *
 * directory fail-closed（rev F3）：
 *  - UseMessagesOptions.directory: Ref<string> 可选（兼容运行时违约调用）；
 *  - 运行时防线：缺失/空串 → loadInitial/loadMore/refresh/resyncRecovery/
 *    expandMessage 全部零请求 + 错误文案（编程错误绝不静默降级到 sidecar
 *    默认目录——会打到错会话，契约 §6.1 资源目录绑定）。
 *
 * Q1（question-sync）barrier 同步（docs/archive/specs/QUESTION-SYNC-PLAN.md §2）：
 *  - question.asked 等帧要求「此刻就能读到权威列表」→ syncAfterBarrier →
 *    runBarrierRead（与 refreshImmediate 同构的即时全量首页读，但绝不走
 *    delta——part 更新不推进 since token，差分空转）；barrier 前在途请求
 *    被 bumpSeq 作废（含在途 loadMore：可重翻，已接受行为）。
 *  - 完整性判据 hint（token.liveMessageID）：fresh 首页含 hint → 满足；
 *    缺席 → 500ms/2s 退避重试（尊重 P6 auxiliary Retry-After）；耗尽 →
 *    barrierPending=true，fallbackTick 全量 refresh 兜底（delta 不构成
 *    兜底），仅 post-barrier 全量读成功清除。
 *  - resync 挂起/在途（C3 优先）→ pendingBarrier 挂起，consumePending
 *    ('resync') 结算点补发（成功失败同规）。
 *  - 去重 (sessionID, questionID)：终态帧 replied/rejected 逐键删
 *    （onQuestionSettled）+ 切会话/卸载清空；kind reconnect 不进此登记。
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { ApiError } from '../api/client'
import { getMessageFull, getMessages, type MessagesQuery } from '../api/endpoints'
import type { DigestPayload, MessageSkeleton, MessagesPage, Page } from '../api/protocol'

const PAGE_LIMIT = 50
/** 首开分页：loadInitial 首屏一次取 100 条（服务端 messages limit 上限 200，
 *  100 为首开体验与载荷的折中），滚到底经 loadMore（before 游标，body
 *  nextCursor）继续向旧翻页。loadMore 与 refresh/resyncRecovery 首页仍用
 *  PAGE_LIMIT（drain 预算与首页刷新深度不变）。 */
const INITIAL_LIMIT = 100
const REFRESH_THROTTLE_MS = 5_000
/** T5 兜底对账间隔：覆盖 message.removed 不进 digest 与 SSE 断连两盲区。 */
const CATCH_UP_INTERVAL_MS = 60_000
/** P1 差分连续网络失败上限：≥3 → DEGRADED（等兜底 tick 全量自愈，成功归零）。 */
const DELTA_FAIL_LIMIT = 3
/** Q1（question-sync）barrier hint 缺席重试延迟梯（500ms / 2s；实际等待取
 *  基础延迟与 P6 auxiliary Retry-After 窗口的较大值）。 */
const BARRIER_RETRY_DELAYS_MS: readonly number[] = [500, 2_000]
const DIR_MISSING_LIST_MSG = '缺少会话目录，无法加载消息'
const DIR_MISSING_FULL_MSG = '缺少会话目录，无法加载全文'

export interface UseMessagesOptions {
  /** 会话工作目录（运行时空串/缺失由 dirOrFail 拦截）。 */
  directory?: Ref<string>
  /** 服务端在预算内展开首页/分页 placeholder；失败时首屏一次性回退 skeleton。 */
  serverMerge?: boolean
  /** 权威首页/冷启动结算后的通知；不改变既有加载语义，仅供交接补偿。 */
  onAuthoritySettled?: () => void
  /** β（4.12.0 修订六终态收口）：权威响应 items 落地通知——五个列表级写点
   *  统一在 merge 前回调（requestSeq = 该请求发起时代次）。消费方（ChatView）
   *  据此执行五步算法的步骤 2/3 判定：响应含 live 消息且其仍有未完成
   *  streamOwned part → 发起 /full 收口对账（fetchFullForLiveClosure）。
   *  同步回调；消费方自行异步收口，异常不回流本层写路径。 */
  onAuthorityItems?: (items: MessageSkeleton[], requestSeq: number) => void
}

export type ImmediateRefreshResult =
  | { status: 'refreshed'; freshIds: Set<string> }
  | { status: 'skipped-pending-resync' }
  | { status: 'failed' }

/** Q1（question-sync）barrier 种类：question 进 (sid,qid) 去重登记；reconnect
 *  用独立时间戳节流（Q4，不进去重登记）。（4.12.0 修订六：'memory-limit'
 *  已删——token_memory_limit 降级 advisory 零动作，无消息层恢复路径。） */
export type SyncBarrierKind = 'question' | 'reconnect'

/** rev-2 BLOCK1 + rev-3 BLOCK1：带来源的权威证据。freshIds = 本次权威响应的
 * 原始 MID 集（merge 前提取）——「冻结 MID 是否出现在冻结后的权威响应中」的
 * 唯一判据；requestSeq = **请求发起时**的代次快照（refreshSeq，bump 点捕获）。
 * rev-3 BLOCK1：冻结证据按「请求发起于冻结屏障之后」判定，而非「响应落地
 * 时间」——冻结前已发起的在途请求（内容是断流前 skeleton）落地不构成
 * post-freeze 证据，不得清冻。 */
export interface AuthorityWrite {
  generation: number
  freshIds: ReadonlySet<string>
  requestSeq: number
}

export interface UseMessagesReturn {
  /** 升序消息列表（旧→新）。 */
  messages: Ref<MessageSkeleton[]>
  /** 首页加载中（loadInitial；防重入闸）。 */
  loading: Ref<boolean>
  /** loadMore 加载中（防重入闸）。 */
  loadingMore: Ref<boolean>
  /** 首页加载/刷新在途（loadInitial / refresh）：阻断翻页，防游标竞态。 */
  refreshing: Ref<boolean>
  /** resync 权威冷启动恢复进行中（旧数据仅作过渡显示，UI 可示「恢复中」）。 */
  recovering: Ref<boolean>
  /** 列表级错误（普通加载/刷新/翻页失败）：列表空=初始错误，非空=横幅。 */
  error: Ref<string | null>
  /** 权威恢复失败（F2 分立）：横幅重试必须走 retryRecovery（完整冷启动），
   *  不得降级 refresh；成功后清除。 */
  recoveryError: Ref<string | null>
  /** nextCursor !== null → 还有更旧的消息可翻。 */
  hasMore: Ref<boolean>
  /** 已成功展开为 full 的消息 id 集合（防重展开）。 */
  expanded: Ref<Set<string>>
  /** 展开请求在途的消息 id 集合（防重入 + 按钮 loading）。 */
  expanding: Ref<Set<string>>
  /** mid → 展开失败错误信息（该消息独立错误态 + 重试，R4）。 */
  expandErrors: Ref<Record<string, string>>
  /** rev-1 BLOCK1/BLOCK2 + rev-2 BLOCK1：带来源的权威证据——每次成功权威读
   *  落地列表时发布；freshIds 直接来自**本次响应原始 items**（merge 前提取），
   *  绝不能用 merge 后列表 membership 代替（锚点合并会保留断流前旧骨架行 →
   *  假阳性清冻）。generation 单调递增，冻结回合快照其值作证据基线；reset
   *  清列表 / 单消息 full 替换不发布（不构成列表级证据）。 */
  authorityWrite: Ref<AuthorityWrite | null>
  /** rev-3 BLOCK1：请求发起水位（bumpSeq 推进）——冻结回合在冻结时刻快照此值
   *  作基线；证据需 requestSeq > 基线才构成 post-freeze（冻结前发起的在途
   *  请求落地不清冻、不触发缺席告警）。 */
  authorityRequestSeq: Ref<number>
  /** 全量重置并重拉最新一页（初始 / 重试 / 会话切换后自动触发）。 */
  loadInitial(): Promise<void>
  /** 用 before 游标向旧翻页，前插列表。 */
  loadMore(): Promise<void>
  /** 只刷新首页数据（digest 节流动作 / 普通横幅重试）；不动已展开消息与深层游标。 */
  refresh(): Promise<void>
  /** F2：session_idle 直通权威刷新，绕过 digest 节流；返回是否成功落地。
   * 终稿 liveMessageID 可选：该消息不复用旧 expanded/full。 */
  refreshImmediate(liveMessageID?: string): Promise<ImmediateRefreshResult>
  /** 拉取 full 消息替换列表内 skeleton；directory 显式参数优先于 opts.directory。 */
  expandMessage(mid: string, directory?: string): Promise<void>
  /** β（4.12.0 修订六终态收口五步·步骤 3）：live 消息 /full 对账读（在途
   *  合并 + 会话代际闸；不写列表。null = 丢弃/失败——由下轮 revision 对账
   *  自然重试，消费方不得据此变更本地流式状态）。 */
  fetchFullForLiveClosure(mid: string): Promise<MessageSkeleton | null>
  /** CQ-003：handover 前把 closure /full 终稿原位替换进列表（仅已存在且 ID
   *  匹配项；不动 cursor/token/pagination，不发布权威证据）。 */
  adoptLiveClosureFull(messageID: string, full: MessageSkeleton): boolean
  /** SSE session.digest 帧入口（上层负责 JSON.parse frame.data）。 */
  onDigest(payload: DigestPayload): void
  /** SSE server.connected / resync 帧入口：节流后的权威冷启动恢复。 */
  onResync(): void
  /** Q1（question-sync）：权威同步 barrier——question.asked 等帧要求「此刻就
   *  能读到权威列表」→ 即时全量首页读（与 refreshImmediate 同构，但绝不走
   *  delta——part 更新不推进 since token）。questionID 供 (sid,qid) 去重
   *  （仅 kind='question' 登记；终态帧经 onQuestionSettled 逐键删）。 */
  syncAfterBarrier(kind: SyncBarrierKind, hintMessageID?: string, questionID?: string): void
  /** Q1：question 终态帧（question.replied / question.rejected）→ 逐键删
   *  barrier 去重登记（同 qid 再 asked 可重新触发）。 */
  onQuestionSettled(sessionID: string, questionID: string): void
  /** rev-2 BLOCK2：按 MID 终结 barrier 完整性 requirement 的继承源（frozen
   *  被 removed / 异 mid snapshot / 会话切换 / close 清除时调用）——过期 MID
   *  不得泄漏给未来无 hint barrier（错误触发重试梯 + barrierPending）。 */
  retireBarrierHint(messageID: string): void
  /** 恢复失败后的重试（F2）：复用失败前的 drain 上下文重跑完整 resyncRecovery。 */
  retryRecovery(): Promise<void>
}

/** 消息 id（info.id；缺失返回 undefined，此类消息不参与去重/锚点）。 */
function midOf(m: MessageSkeleton | undefined): string | undefined {
  const id = m?.info?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/* ---------------------------------------------------------------------------
 * P1 since 差分 token 存储（模块级，composable 工厂外；slimapi 4.11.0）：
 * token 是**进程域**信号（服务端重启即失效），绝不 localStorage——跨重启
 * 比较无意义，必 reset。key = `${directory}\n${sid}` 自带域隔离：切 session
 * 不清 Map（快速切回仍可续差分）；容量 LRU（命中重插尾部，超容 FIFO 逐出
 * 最旧）。SSE epoch 变（服务端代次变）→ 旧 token 全部作废：MainShell
 * decideEpochRecovery 在 epochBump() 同分支接 clearSyncTokens()（提前清，
 * 省一次注定 400 的往返）。
 * ------------------------------------------------------------------------- */
const SYNC_TOKEN_CAP = 8
const syncTokens = new Map<string, string>()

function syncTokenKey(directory: string, sid: string): string {
  return `${directory}\n${sid}`
}

/** 落/滚 token（LRU 触碰：重插尾部；超容 FIFO 逐出最旧）。 */
function setToken(directory: string, sid: string, token: string): void {
  const key = syncTokenKey(directory, sid)
  syncTokens.delete(key)
  syncTokens.set(key, token)
  while (syncTokens.size > SYNC_TOKEN_CAP) {
    const oldest = syncTokens.keys().next().value
    if (oldest === undefined) break
    syncTokens.delete(oldest)
  }
}

/** 取 token（命中即触碰 → 移尾部）。 */
function getToken(directory: string, sid: string): string | undefined {
  const key = syncTokenKey(directory, sid)
  const token = syncTokens.get(key)
  if (token !== undefined) {
    syncTokens.delete(key)
    syncTokens.set(key, token)
  }
  return token
}

/** 弃 token（竞争降级 / 400 熔断）。 */
function dropToken(directory: string, sid: string): void {
  syncTokens.delete(syncTokenKey(directory, sid))
}

/** SSE epoch 变（服务端代次变）→ 旧 token 全部作废（供 MainShell 接线）。 */
export function clearSyncTokens(): void {
  syncTokens.clear()
}

/** P1 差分状态轴（每实例；触发矩阵分发依据）。 */
type SyncState = 'NO_TOKEN' | 'SYNCED' | 'DELTA_IN_FLIGHT' | 'DEGRADED'

export function useMessages(sessionId: Ref<string>, opts?: UseMessagesOptions): UseMessagesReturn {
  const messages = ref<MessageSkeleton[]>([])
  const loading = ref(false)
  const loadingMore = ref(false)
  const refreshing = ref(false)
  const recovering = ref(false)
  const error = ref<string | null>(null)
  const recoveryError = ref<string | null>(null)
  const hasMore = ref(false)
  const expanded = ref(new Set<string>())
  const expanding = ref(new Set<string>())
  const expandErrors = ref<Record<string, string>>({})

  /** 首页游标（loadMore 的 before 参数）；null = 游标尽。 */
  let nextCursor: string | null = null
  /** 已加载页深（按 PAGE_LIMIT=50 折算的等效页数；loadInitial 的 100 条首屏
   *  折算为 2 页——rev-sgpt Major 4：否则 resync drain 的 pageCap=1 会在第一张
   *  50 条页后停止，把 100 条首屏截成最新 50 条）。resync drain 的封顶预算。 */
  let pagesLoaded = 0
  /** 已加载跨度超过一页（loadMore 深翻页，或首开折算 pagesLoaded > 1）：
   *  digest/直通首页刷新不回退深层游标。 */
  let pagedDeep = false
  /** 初始加载已成功（帧处理分流 loadInitial / refresh / resyncRecovery）。 */
  let loaded = false
  /** 会话世代：reset 自增，在途旧响应按代丢弃。 */
  let epoch = 0
  /** 代次：loadInitial / refresh / resyncRecovery 启动即自增（loadMore 捕获校验）。 */
  let refreshSeq = 0
  /**
   * 上次（失败的）恢复的 drain 上下文：重试时复用，保证「drain 中途失败 → 重试」
   * 仍以失败前的锚点/页数上限为准（部分落地的列表会让新锚点收缩、drain 提前
   * 停止——rev F2 场景②）。恢复成功 / loadInitial 成功 / 会话切换时清除。
   */
  let pendingRecoveryCtx: { anchor: string | undefined; pageCap: number } | null = null
  /** expanding 槽位所有权（rev F1）：mid → 持有该槽的代次。 */
  const expandingSeq = new Map<string, number>()
  /** 节流窗口内待执行的动作；resync 升级覆盖 refresh。 */
  let pendingAction: 'refresh' | 'resync' | null = null
  /** resync 帧到达时的代次快照（refreshSeq）：恢复结算时按 gen 判定帧是否
   *  先于恢复启动（gen < 恢复 gen → 已被覆盖，吸收；>= → 新权威事件，
   *  **必须** trailing 恢复——每个 server.connected/resync 帧都要求权威冷启动，
   *  删除事件不产 digest，丢弃即永久保留已删消息。替代已删除的时间吸收窗：
   *  时间窗无法区分帧与恢复的 happens-before，且失败恢复也会误吞帧）。 */
  let pendingResyncGen = 0
  /** digest 到达时的代次快照（refreshSeq）——与 resync 因果**分立留痕**
   *  （rev 第十轮 F1）：无论 pendingAction 是否已被 resync 占据都记录（合并
   *  定时器可共享，因果状态分离——否则恢复结算吸收旧 resync 时会连带丢弃
   *  晚到的 digest，首页永久陈旧）。恢复结算时 >= 恢复启动 gen（digest 晚于
   *  恢复请求发出，响应不保证含其数据）→ 必须补偿一次 refresh；< → 吸收
   *  （恢复请求晚于 digest，已覆盖）。0 = 无挂起 digest。 */
  let pendingRefreshGen = 0
  /** 权威加载在途时到达的帧 → 完成后补偿调度。 */
  let pendingDigest = false
  let digestTimer: ReturnType<typeof setTimeout> | null = null
  /** T5 兜底对账 interval（60s）。 */
  let catchUpTimer: ReturnType<typeof setInterval> | null = null
  let lastFetchAt = 0
  /** digest messagesRevision（slimapi 4.11.0）：进程级单调递增，仅在会话内
   *  比较（不跨重启）；-1 = 尚未见过 revision 帧（旧 sidecar 恒为此态）。 */
  let lastSeenRevision = -1
  /** P1 差分状态（slimapi 4.11.0 since 协议）：NO_TOKEN →（全量页带
   *  nextSince）落 token → SYNCED → digest/tick 走差分；网络连败 / 竞争
   *  降级 / 400 熔断 → DEGRADED → 全量自愈回 SYNCED。 */
  let syncState: SyncState = 'NO_TOKEN'
  /** 差分在途序列化闸（true = 有差分请求在途；与 syncState 标签分立——
   *  全量 token 钩子写标签须避开在途期，防重入双差分）。 */
  let deltaInFlight = false
  /** 差分序列号：区分在途差分新旧（会话切换释放闸后旧差的 finally 零触碰）。 */
  let deltaEpoch = 0
  /** 差分在途期到达的触发 → 合并为一次尾随差分（finally 单点消费，不排队）。 */
  let pendingDelta = false
  /** 差分连续网络失败计数（成功归零；≥ DELTA_FAIL_LIMIT → DEGRADED）。 */
  let deltaFailCount = 0
  /** 400 invalid_params 熔断标志：拿到全量页新 token 前不再发 since。 */
  let sinceBlocked = false
  /** P6 auxiliary 退避（slimapi 4.11.0，批次⑥ B）：503 auxiliary_unavailable（或
   *  任意携带 Retry-After 的 503）后，digest/tick 驱动的**自动**重发推迟到
   *  Retry-After 到期（缺省 30s——handover §3.3「按 503 语义退避」）；用户显式
   *  操作（重试按钮/发送）不受限。任意成功的 messages 读取（全量钩子/差分）清零。
   *  仅作用于本 composable 的自动调度面；60s 兜底 tick 与 digest 5s trailing 均
   *  被门住——不引入通用重试框架。 */
  let auxBackoffUntil = 0

  function inAuxBackoff(): boolean {
    return Date.now() < auxBackoffUntil
  }

  function noteAuxBackoff(err: unknown): void {
    if (!(err instanceof ApiError)) return
    if (err.code !== 'auxiliary_unavailable' && err.httpStatus !== 503) return
    const seconds = err.retryAfterSeconds ?? 30
    auxBackoffUntil = Math.max(auxBackoffUntil, Date.now() + seconds * 1000)
  }

  function clearAuxBackoff(): void {
    auxBackoffUntil = 0
  }
  /** applyIncremental 的非响应式 mid→index 索引（每批结束 O(n) 重建）。 */
  let midIndex: Map<string, number> | null = null

  /* ---- Q1（question-sync）barrier 同步状态 ---- */
  /** question 去重登记（`\u0000` 复合键 (sessionID, questionID)）；仅
   *  kind:'question' 进入（reconnect 用独立时间戳，Q4；不设容量上限）。
   *  生命周期：终态帧逐键删（onQuestionSettled）+ resetForNewSession /
   *  onScopeDispose 清空。 */
  const questionBarrierKeys = new Set<string>()
  /** resync 挂起/在途时暂存的 barrier（入口挂起 + rev-1 BLOCK 2 接管转存，
   *  两路同汇）；恢复结算点 consumePending('resync') 补发（成功失败同规——
   *  失败恢复没满足任何事件，不补发即饿死）。 */
  let pendingBarrier: { kind: SyncBarrierKind; hintMessageID?: string } | null = null
  /** hint 重试耗尽后的兜底标志：fallbackTick 见此即发全量 refresh（delta 对
   *  barrier 场景空转——part 更新不推进 since token）；仅 post-barrier 全量
   *  读成功（adoptTokenFromFullPage）清除。 */
  let barrierPending = false
  /** barrier 链代次：新 barrier / 会话切换 / 卸载自增——旧链每步 await 后
   *  校验即静默终止（零副作用）。 */
  let barrierChain = 0
  let barrierRetryTimer: ReturnType<typeof setTimeout> | null = null
  let barrierRetryCancel: (() => void) | null = null
  /**
   * Q3（question-sync）：可见会话 continuity resync 即时恢复的 queueMicrotask
   * 级合并标志——同批帧合一为一次 resyncRecovery；跨批到达的帧各自启动恢复
   * （bumpSeq 接管在途链为已接受代价，不新造队列）。
   */
  let resyncMicrotaskQueued = false
  /** Q3：作用域终结后不再分发即时恢复（排队的 microtask 见此即弃）。 */
  let scopeDisposed = false
  /**
   * rev-1 BLOCK1/BLOCK2 + rev-2 BLOCK1（question-sync）：带来源的权威证据。
   * 每次成功权威读落地列表（首页 merge / 更旧页前插 / 差分增量 / 冷启动整体
   * 替换）发布新对象：generation 单调递增，freshIds = **本次响应原始 items**
   * 的 MID 集（merge 前提取）。冻结回合（useTokenStream.frozenLive）以快照
   * generation 为证据基线；清冻/缺席告警的唯一判据是「post-freeze 响应的
   * 原始 freshIds 是否含冻结 MID」——**绝不能用 merge 后列表 membership
   * 代替**：锚点合并会保留断流前旧骨架行（冻结前列表已含同 MID 是
   * liveInList 的正常场景），membership 假阳性会把旧骨架误当新权威证据清冻。
   * reset 清空与 fetchAndSwapFull 单消息替换不发布（非列表级权威证据；
   * 会话切换不构成「权威确认」）。
   */
  let authorityWriteSeq = 0
  const authorityWrite = ref<AuthorityWrite | null>(null)
  /** rev-3 BLOCK1：请求发起水位（每次 bumpSeq 同步推进；差分不 bump）。冻结
   *  回合在**冻结时刻**快照此值作 requestSeq 基线——发起 ≤ 水位的在途请求
   *  （冻结前发出）落地不构成 post-freeze 证据。差分派生证据携带的
   *  requestSeq = 差分发起时的 refreshSeq（≤ 当时水位），保守不判 post-freeze
   *  （由后续 bump 的权威读收敛，安全方向的偏差）。 */
  const authorityRequestSeq = ref(0)
  /** 发布带来源的权威证据（五个列表级写点各自在 merge 前调用；requestSeq =
   *  该响应所属请求**发起时**捕获的代次，非落地时代次）。 */
  function publishAuthorityWrite(items: MessageSkeleton[], requestSeq: number): void {
    const freshIds = new Set<string>()
    for (const m of items) {
      const id = midOf(m)
      if (id !== undefined) freshIds.add(id)
    }
    authorityWriteSeq += 1
    authorityWrite.value = { generation: authorityWriteSeq, freshIds, requestSeq }
    // β（4.12.0 修订六终态收口）：权威 items 落地通知（五步算法步骤 2/3 的
    // 判定入口；同步回调，消费方自行异步收口）。
    opts?.onAuthorityItems?.(items, requestSeq)
  }
  /**
   * rev-1 BLOCK3 + rev-2 BLOCK2：当前在途/挂起 barrier 链携带的完整性 hint。
   * 新 barrier 无 hint（典型：continuity resync 断流清空 live 后到达的
   * question.asked）而当前 requirement 仍携带 hint 时继承之——两 SSE 通道
   * （token 流 / 控制流）无顺序保证，竞态真实；继承保留最强完整性条件
   * （重试梯 + barrierPending 兜底），否则替代链降级为无 hint 单读。hint
   * 语义仍是「期望终稿落库的 messageID」，与 kind / (sid,qid) 去重 Map 无关。
   *
   * rev-2 BLOCK2 生命周期收敛（不再无限期「最近 hint」）：requirement 结算/
   * 失效即终结——(a) hint 在 barrier 页落地确认；(b) barrierPending 兜底被
   * post-barrier 全量读成功结算（adoptTokenFromFullPage 配对清理，仅当
   * activeBarrierHint 仍 === 设置 flag 时的 barrierPendingHint——在途新链
   * 持有的 hint 不误清）；(c) retireBarrierHint(messageID)——frozen 被
   * removed / 异 mid snapshot / 会话切换 / close 清除（该 MID 永不再落地）；
   * (d) 会话切换 / 卸载随 barrier 状态一并清空。重试梯耗尽 → barrierPending
   * 期间保留（完整性仍未确认，后续无 hint barrier 继续验证该 MID）。
   *
   * rev-3 BLOCK2（所有权 ownerGen）：MID 相等不能证明 pending owner 与当前
   * active owner 是同一 barrier 代次。竞态：A 验证 X 耗尽留 pending{X} →
   * 无 hint B 继承 X（ownerGen 更新为 B）→ B 首读缺 X 时**旧 pending 结算**
   * 按 MID 相等误清 B 正在用的 activeHint → B 休眠期间 C 到达已无法继承 X，
   * 完整性 requirement 丢失。修复：hint 携带所有权代次（ownerGen = 建立该
   * 所有权的链的 barrierChain 值）；兜底结算 **ownerGen+MID 双配对**才清；
   * 新链继承时 ownerGen 更新为自己（接管所有权），旧链残留 pending 只能结算
   * 旧 owner。
   */
  let activeBarrierHint: { messageID: string; ownerGen: number } | undefined
  /** rev-2 BLOCK2 + rev-3 BLOCK2：设置 barrierPending 的 requirement（MID +
   *  设置者所有权代次）——兜底成功结算时与 activeBarrierHint 双配对判定，
   * 防止误清在途新链的继承源。 */
  let barrierPendingHint: { messageID: string; ownerGen: number } | undefined

  /** 作废 barrier 重试定时器并唤醒挂起等待的旧链（chain 校验使其立即终止，
   *  防悬挂 promise 泄漏）。 */
  function cancelBarrierRetry(): void {
    if (barrierRetryTimer !== null) {
      clearTimeout(barrierRetryTimer)
      barrierRetryTimer = null
    }
    const cancel = barrierRetryCancel
    barrierRetryCancel = null
    if (cancel !== null) cancel()
  }

  /**
   * 代次切换原子点（统一策略）：自增 refreshSeq 作废一切在途旧请求，并同步
   * **归还全部旧代次闸门**——loading / loadingMore / refreshing / expanding /
   * expandingSeq / recovering / 在途差分（deltaEpoch 推进 + deltaInFlight
   * 释放 + pendingDelta 清账）。调用方（代次切换者：loadInitial / refresh /
   * resyncRecovery）随后各自重新占用所需闸门；旧请求的 finally 按所有权
   * 校验跳过释放——永不结算的旧请求不再永久占用任何闸门（含差分：无超时
   * 保证的 fetch 永挂时，权威代次切换即刻解锁差分通道，晚到响应被
   * deltaEpoch/gen 双闸整包丢弃，权威页的 token 钩子正常恢复 SYNCED）。
   */
  function bumpSeq(): number {
    const seq = ++refreshSeq
    authorityRequestSeq.value = seq // rev-3 BLOCK1：发起水位随代次切换同步推进
    loading.value = false
    loadingMore.value = false
    refreshing.value = false
    recovering.value = false
    expanding.value = new Set()
    expandingSeq.clear()
    // 在途差分所有权同步废止：推进序列号使旧差分的一切状态触碰（响应处理
    // 与 finally）零触碰；逻辑闸门即刻释放，防「永不结算的旧差分永久锁死
    // 差分通道」。pendingDelta 清账：合并的触发语义已被本次权威请求覆盖
    //（其 fetch 晚于那些 digest 到达）。标签归一 NO_TOKEN——新 token 由
    // 权威页钩子（adoptTokenFromFullPage）重 adopting 后回 SYNCED。
    deltaEpoch += 1
    deltaInFlight = false
    pendingDelta = false
    if (syncState === 'DELTA_IN_FLIGHT') syncState = 'NO_TOKEN'
    return seq
  }

  /**
   * directory 运行时防线（F3）：无效（缺失/空串）→ console.error（编程错误）
   * 并返回 null；调用方必须零请求 fail-closed，绝不静默省略。
   */
  function dirOrFail(context: string): string | null {
    const d = opts?.directory?.value
    if (typeof d !== 'string' || d === '') {
      console.error(`[useMessages] ${context} 缺少非空 directory（编程错误），fail-closed 拒绝请求`)
      return null
    }
    return d
  }

  /** full 请求（getMessageFull）的 directory：显式参数 → opts.directory → ''。 */
  function resolveDirectory(explicit?: string): string {
    if (typeof explicit === 'string' && explicit !== '') return explicit
    const d = opts?.directory?.value
    return typeof d === 'string' && d !== '' ? d : ''
  }

  /** getMessages 的统一 query；serverMerge=false 时刻意不写入 mode。 */
  function messagesQuery(directory: string, before?: string, merged = opts?.serverMerge === true): MessagesQuery {
    const query: MessagesQuery = { limit: PAGE_LIMIT, directory }
    if (before !== undefined) query.before = before
    if (merged) query.mode = 'merged'
    return query
  }

  function cancelDigestTimer(): void {
    if (digestTimer !== null) {
      clearTimeout(digestTimer)
      digestTimer = null
    }
  }

  /** T5：启动兜底 interval（会话稳定后每 60s 一次 fallbackTick）。 */
  function startCatchUp(): void {
    stopCatchUp()
    catchUpTimer = setInterval(() => {
      fallbackTick()
    }, CATCH_UP_INTERVAL_MS)
  }

  /** T5：停止兜底 interval。 */
  function stopCatchUp(): void {
    if (catchUpTimer !== null) {
      clearInterval(catchUpTimer)
      catchUpTimer = null
    }
  }

  /**
   * Phase C：兜底 tick（60s interval；原「无条件全量对账轮询」已删——SSE
   * digest/revision 已覆盖变更面，盲全量轮询是流量反模式）。三态分发：
   *  - SYNCED → 低频差分（空增量 ≈ 零成本；顺带覆盖 message.removed 不进
   *    digest 的盲区——removed 走差分响应可见）；
   *  - DEGRADED → 全量自愈（竞争降级 / 400 熔断 / 连续网络失败）；
   *  - NO_TOKEN → 无操作（SSE 重连 resync 是恢复出口，不造全量流量）；
   *  - DELTA_IN_FLIGHT → 跳过（下个 tick 再看）。
   * hidden 页签不跑（不加 visibilitychange 监听，tick 内检查即够——回前台
   * 由 SSE/digest 驱动，无需补偿轮询）。
   */
  function fallbackTick(): void {
    if (document.visibilityState === 'hidden') return
    if (inAuxBackoff()) return // P6：Retry-After 退避期内不自动重发（下个 tick 再看）
    if (loading.value || refreshing.value || recovering.value) return
    // Q1：barrier 未满足 → 全量 refresh 兜底（优先于差分分支——delta 不构成
    // barrier 兜底，part 更新不推进 since token）。refresh 自身闸门防重入。
    if (barrierPending) {
      void refresh()
      return
    }
    if (syncState === 'DELTA_IN_FLIGHT') return
    if (syncState === 'SYNCED') void fetchDelta()
    else if (syncState === 'DEGRADED') void refresh()
  }

  /**
   * 锚点合并（digest 路径专用）：fresh（最新首页）+ 旧列表中「比 fresh 最旧
   * 重叠消息更旧」的部分（深层翻页数据）。已展开消息按 id 用旧 full 对象替换
   * fresh skeleton（digest = 增量追加语义，已展开内容不回退；删除走 resync）。
   * 无重叠（如一次性涌入 >50 条新消息）→ 全量保留旧列表在前（旧消息更旧）。
   */
  function mergeFirstPage(
    fresh: MessageSkeleton[],
    replaceExpandedID: string | undefined,
    requestSeq: number,
  ): MessageSkeleton[] {
    publishAuthorityWrite(fresh, requestSeq) // rev-2+rev-3：权威首页落地，freshIds/requestSeq 以本次响应及其发起为准
    const old = messages.value
    if (old.length === 0) return fresh
    const oldById = new Map<string, MessageSkeleton>()
    for (const m of old) {
      const id = midOf(m)
      if (id !== undefined && !oldById.has(id)) oldById.set(id, m)
    }
    const freshIds = new Set<string>()
    for (const m of fresh) {
      const id = midOf(m)
      if (id !== undefined) freshIds.add(id)
    }
    let olderKeep = old
    for (const m of fresh) {
      const id = midOf(m)
      if (id !== undefined && oldById.has(id)) {
        olderKeep = old.slice(0, old.indexOf(oldById.get(id)!))
        break
      }
    }
    const older = olderKeep.filter((m) => {
      const id = midOf(m)
      return id === undefined || !freshIds.has(id)
    })
    if (replaceExpandedID !== undefined && expanded.value.has(replaceExpandedID)) {
      const nextExpanded = new Set(expanded.value)
      nextExpanded.delete(replaceExpandedID)
      expanded.value = nextExpanded
      if (expandErrors.value[replaceExpandedID] !== undefined) {
        const nextErrors = { ...expandErrors.value }
        delete nextErrors[replaceExpandedID]
        expandErrors.value = nextErrors
      }
    }
    const head = fresh.map((m) => {
      const id = midOf(m)
      return id !== undefined && id !== replaceExpandedID && expanded.value.has(id)
        ? (oldById.get(id) ?? m)
        : m
    })
    return [...older, ...head]
  }

  /** 翻页数据前插（去重边界重叠）并推进游标（loadMore 与 resync drain 共用）。 */
  function applyOlderPage(page: Page<MessageSkeleton>, requestSeq: number): void {
    publishAuthorityWrite(page.items, requestSeq) // rev-2+rev-3：权威更旧页落地，freshIds/requestSeq 以本页为准
    const seen = new Set<string>()
    for (const m of messages.value) {
      const id = midOf(m)
      if (id !== undefined) seen.add(id)
    }
    const older = page.items.filter((m) => {
      const id = midOf(m)
      return id === undefined || !seen.has(id)
    })
    messages.value = [...older, ...messages.value] // 更旧 → 前插（视觉旧在上）
    nextCursor = page.nextCursor
    hasMore.value = page.nextCursor !== null
    pagesLoaded += 1
  }

  /** 重建非响应式 mid→index 索引（applyIncremental 批间维护；n≤~200，选
   *  正确性不选 splice 移位维护——O(n) 重建成本可忽略）。 */
  function rebuildMidIndex(): Map<string, number> {
    const idx = new Map<string, number>()
    messages.value.forEach((m, i) => {
      const id = midOf(m)
      if (id !== undefined && !idx.has(id)) idx.set(id, i)
    })
    return idx
  }

  /**
   * P1 增量落地（since 差分响应；slimapi 4.11.0）：
   *  - removed：逐 mid 删（未知 mid 静默跳过——P1 无假阳性，本地缺席非错误）；
   *    命中 expanded 集合的联动清 expanded/expandErrors（对齐 resyncRecovery
   *    的 dropped 清理语义）；
   *  - items upsert：已知 mid 原位替换保序（展开中的消息保留旧 full 对象不
   *    回退 skeleton——对齐 mergeFirstPage 的展开保护）；新 mid 尾部 push
   *    （token 后产生的消息天然在全序尾部，稳态精确；瞬态偏差由下次权威
   *    全量收敛；不做二分插入）。
   */
  function applyIncremental(items: MessageSkeleton[], removed: string[], requestSeq: number): void {
    publishAuthorityWrite(items, requestSeq) // rev-2+rev-3：差分增量落地（成功 since 读 = 权威结算，空批亦然）
    // 不变量（派生缓存单点闭合）：midIndex 严格是「当前 messages.value 的派生
    // 缓存」。结构性写入（loadMore 前插 / 全量 mergeFirstPage / resync 整体
    // 替换 / reset 全量形状分支等）**不在此处记忆失效**——本函数开头无条件
    // 重建，任何写入点的漂移都被此步吸收；结尾再重建保持落地后一致。否则
    // 陈旧下标会让已知 mid 的原位替换覆盖错误位置（消息丢失 + 重复 mid）。
    midIndex = rebuildMidIndex()
    if (removed.length > 0) {
      const removedSet = new Set(removed)
      messages.value = messages.value.filter((m) => {
        const id = midOf(m)
        return id === undefined || !removedSet.has(id)
      })
      // 联动清理（对齐 resyncRecovery 的 dropped 语义）：expanded 与
      // expandErrors 各自独立判定（展开失败的消息不在 expanded 但有错误）。
      const e = new Set(expanded.value)
      let touchedExpanded = false
      for (const id of removedSet) {
        if (e.delete(id)) touchedExpanded = true
      }
      if (touchedExpanded) expanded.value = e
      const errs = { ...expandErrors.value }
      let touchedErrs = false
      for (const id of removedSet) {
        if (id in errs) {
          delete errs[id]
          touchedErrs = true
        }
      }
      if (touchedErrs) expandErrors.value = errs
      // 在途 /full 展开所有权撤销（孤儿竞态防御 a）：removed 的 mid 若有在途
      // 展开，其晚到响应不得回写状态——此处撤销槽位所有权后，fetchAndSwapFull
      // 的 finally 所有权校验（expandingSeq.get(mid)===seq）自然跳过，响应侧
      // 由成员校验（防御 b）兜底。
      const exp = new Set(expanding.value)
      let touchedExpanding = false
      for (const id of removedSet) {
        expandingSeq.delete(id)
        if (exp.delete(id)) touchedExpanding = true
      }
      if (touchedExpanding) expanding.value = exp
    }
    if (items.length > 0) {
      // 删除会让索引整体移位 → 重建后再 upsert（否则原位替换错位）；
      // 无删除时用开头刚重建的索引（与列表严格一致）。
      const idx = removed.length > 0 ? rebuildMidIndex() : midIndex
      const next = messages.value.slice()
      for (const m of items) {
        const id = midOf(m)
        if (id === undefined) {
          next.push(m) // 无 id 骨架不可匹配：按新消息尾插（与 applyOlderPage 的宽容一致）
          continue
        }
        const at = idx.get(id)
        if (at !== undefined) {
          if (!expanded.value.has(id)) next[at] = m // 展开中的消息保留旧 full
        } else {
          next.push(m)
          idx.set(id, next.length - 1)
        }
      }
      messages.value = next
    }
    midIndex = rebuildMidIndex() // 批后统一重建（含权威全量替换后的索引复位）
  }

  /**
   * 全量页 token 落库钩子（loadInitial/refresh/refreshImmediate/resyncRecovery
   * 共用）：全量响应条件携带 nextSince（slimapi 4.11.0 全量恒有）→ 落 token
   * 并进 SYNCED；差分在途期只落 token 不写标签（防在途差分状态被覆盖后重入
   * 双差分——标签归位交给差分自己的 finally 归一分支）。
   */
  function adoptTokenFromFullPage(dir: string, page: MessagesPage): void {
    clearAuxBackoff() // P6：全量页成功 → auxiliary 退避清零
    if (barrierPending) {
      barrierPending = false // Q1：post-barrier 全量读成功 → barrier 兜底解除
      // rev-2 BLOCK2 + rev-3 BLOCK2：兜底成功结算的是设置 flag 的 requirement →
      // 其继承源终结。**MID 相等不足以判定同一 requirement**（A 耗尽留
      // pending{X,ownerA} → B 继承后 activeHint 已是 {X,ownerB}）——必须
      // ownerGen + MID 双配对才清：B 正在验证的 activeHint 不被 A 的旧 pending
      // 结算误清（否则 B 休眠期间 C 到达已无法继承，requirement 丢失）。
      if (
        barrierPendingHint !== undefined &&
        activeBarrierHint !== undefined &&
        barrierPendingHint.messageID === activeBarrierHint.messageID &&
        barrierPendingHint.ownerGen === activeBarrierHint.ownerGen
      ) {
        activeBarrierHint = undefined
      }
      barrierPendingHint = undefined
    }
    if (page.nextSince === undefined) return
    setToken(dir, sessionId.value, page.nextSince)
    if (!deltaInFlight) syncState = 'SYNCED'
    sinceBlocked = false
    deltaFailCount = 0
  }

  /** 首屏整页读（INITITAL_LIMIT）；serverMerge 一次性回退（loadInitial 与
   * unloaded 恢复路径共用——回退仅在这两处的首屏请求失败时发生，复用同一
   * (gen, seq)，且后续调用仍按 serverMerge=true 乐观重试）。 */
  async function fetchInitialPage(dir: string, gen: number, seq: number): Promise<MessagesPage> {
    try {
      return await getMessages(sessionId.value, { ...messagesQuery(dir), limit: INITIAL_LIMIT })
    } catch (err) {
      if (opts?.serverMerge !== true || gen !== epoch || seq !== refreshSeq) throw err
      return await getMessages(
        sessionId.value,
        { ...messagesQuery(dir, undefined, false), limit: INITIAL_LIMIT },
      )
    }
  }

  async function loadInitial(): Promise<void> {
    if (loading.value) return // 防重入（当前代次的 loadInitial 在途）
    const dir = dirOrFail('loadInitial')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG // F3：零请求 fail-closed
      return
    }
    const gen = epoch
    const seq = bumpSeq() // 代次切换：作废在途旧请求并归还其闸门
    loading.value = true
    refreshing.value = true // 首页在途：阻断翻页（游标未定）
    error.value = null
    lastFetchAt = Date.now()
    try {
      const page = await fetchInitialPage(dir, gen, seq)
      if (gen !== epoch || seq !== refreshSeq) return
      publishAuthorityWrite(page.items, seq) // rev-2+rev-3：冷启动整体替换，requestSeq=本请求发起代次
      messages.value = page.items
      nextCursor = page.nextCursor
      hasMore.value = page.nextCursor !== null
      // 首屏按实际条数折算 PAGE_LIMIT 等效页深（100 条 → 2、恰 50 → 1、51 → 2）：
      // resyncRecovery 的 drain 预算以 PAGE_LIMIT 页为单位，固定 1 会让一次正常
      // resync 把 100 条列表截成最新 50 条（丢失更旧半区的 expanded/锚点覆盖）。
      pagesLoaded = Math.max(1, Math.ceil(page.items.length / PAGE_LIMIT))
      // 深页状态与折算页深对齐（100 条首开已跨 2 页，同 resyncRecovery 的
      // pagesLoaded > 1 判定）：pagedDeep=true 保住深层游标，普通刷新不得用
      // 最新 50 条页的游标覆盖——否则第一次 loadMore 会重复取回已缓存的第二组
      // 50 条（去重零新增却推进游标、虚增 resync 预算一页）。
      pagedDeep = pagesLoaded > 1
      adoptTokenFromFullPage(dir, page) // P1：全量页落 token（有则 SYNCED）
      loaded = true
      pendingRecoveryCtx = null // 列表已整页替换：旧恢复上下文作废
      startCatchUp() // T5：首次成功加载后启动兜底对账 interval
      // 在途期间到达的帧：刚完成的快照可能早于服务端变更 → 补偿再刷一次。
      consumePending()
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      error.value = errMsg(err)
    } finally {
      // 所有权释放：仅当前代次持有时清闸（stale finally 不得误清新代次的闸；
      // 若本请求已作废，其闸已在 bumpSeq 归还）。
      if (gen === epoch && seq === refreshSeq) {
        loading.value = false
        refreshing.value = false
        opts?.onAuthoritySettled?.()
      }
    }
  }

  async function loadMore(): Promise<void> {
    // 防重入 + 首页加载/刷新/恢复在途期间禁翻页（nextCursor 未稳，捕获旧游标
    // 会双落地/跳页）。loading 守卫为防御性闭合：现有公开路径下 loading=true
    // 时 hasMore 必为 false（reset/失败后未翻页），但防未来调用序回归。
    if (loadingMore.value || refreshing.value || recovering.value || loading.value) {
      return
    }
    if (!hasMore.value || nextCursor === null) return
    const dir = dirOrFail('loadMore')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG // F3：零请求 fail-closed
      return
    }
    const gen = epoch
    // F1（rev BLOCKER）：捕获代次——期间任何 loadInitial/refresh/resyncRecovery
    // 启动（refreshSeq 自增）即作废本次响应，绝不改写权威快照。
    const seq = refreshSeq
    loadingMore.value = true
    const q = messagesQuery(dir, nextCursor)
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch || seq !== refreshSeq) return // 权威恢复已落地 → 丢弃旧翻页
      applyOlderPage(page, seq)
      pagedDeep = true
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      error.value = errMsg(err) // 列表保持旧数据；hasMore 不变 → 按钮仍在可重试
    } finally {
      // F2 所有权释放：仅当仍持有代次时清闸——代次已切换时闸已由 bumpSeq 归还，
      // 且新代次可能已再次 loadMore 占闸，旧请求不得误清。
      if (gen === epoch && seq === refreshSeq) loadingMore.value = false
    }
  }

  async function refresh(): Promise<void> {
    // F2（rev 第六轮）：在途 refresh 自查直接拒绝——防帧调度/直调并发双 refresh
    // 互相作废（无 AbortSignal 请求堆积→刷新饥饿）。补偿语义：在途期间到达的
    // digest 由调度器挂 pendingDigest，本 refresh 结算后 consumePending 合并执行。
    if (loading.value || refreshing.value || recovering.value) return
    const dir = dirOrFail('refresh')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG // F3：零请求 fail-closed
      return
    }
    const gen = epoch
    const seq = bumpSeq() // 代次切换：作废在途 loadMore/展开（响应按代次丢弃）
    refreshing.value = true // 首页刷新在途：阻断翻页（新游标未定）
    lastFetchAt = Date.now()
    const q = messagesQuery(dir)
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch || seq !== refreshSeq) return
      messages.value = mergeFirstPage(page.items, undefined, seq)
      if (!pagedDeep) {
        // 从未深翻页：首页游标随最新快照更新；已深翻页则保留深层游标。
        nextCursor = page.nextCursor
        hasMore.value = page.nextCursor !== null
      }
      loaded = true
      error.value = null
      adoptTokenFromFullPage(dir, page) // P1：全量页落 token（有则 SYNCED）
      // 补偿消费在 finally 单点执行（成功/失败两路统一，合并语义）。
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      error.value = errMsg(err) // 刷新失败不动列表（stale-but-valid）
      noteAuxBackoff(err) // P6：503 auxiliary/Retry-After → 自动重发退避
    } finally {
      if (gen === epoch && seq === refreshSeq) {
        refreshing.value = false
        // F2：结算后消费在途期间挂起的帧（合并语义——多个 digest 只补一次）。
        consumePending()
      }
    }
  }

  /**
   * F2 session_idle 直通刷新：正常 digest 仍走 5s trailing，但 upstream idle
   * 已明确表示现在可以读到终稿，不能再等待窗口或复用中途快照。与 refresh
   * 相同的代次/merge/错误语义，唯一差异是强制接管当前首页加载并返回成功态，
   * 供 MessageView 作为 live→权威交接门槛。useMessages 的既有 onDigest/onResync
   * 语义不变。
   */
  async function refreshImmediate(replaceExpandedID?: string): Promise<ImmediateRefreshResult> {
    const dir = dirOrFail('refreshImmediate')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG
      return { status: 'failed' }
    }
    // F10：resyncRecovery 已经发出请求时，不能用 session_idle 的首页刷新
    // bumpSeq 作废它；冷启动恢复本身才是这次权威读。已排队的 resync 同理，
    // 让它按既有 pendingAction/resyncRecovery 路径完成，不降级为 merge refresh。
    if (recovering.value || pendingAction === 'resync') {
      return { status: 'skipped-pending-resync' }
    }
    // session_idle supersedes a queued ordinary digest: its direct fetch is the
    // authoritative read, so do not run the stale trailing refresh again. A
    // queued resync is intentionally preserved because it represents a separate
    // continuity break and still requires the full cold-start semantics.
    if (pendingAction === 'refresh') {
      cancelDigestTimer()
      pendingAction = null
      pendingDigest = false
      pendingRefreshGen = 0
    }
    const gen = epoch
    const seq = bumpSeq()
    refreshing.value = true
    lastFetchAt = Date.now()
    const q = messagesQuery(dir)
    try {
      const page = await getMessages(sessionId.value, q)
      if (gen !== epoch || seq !== refreshSeq) return { status: 'failed' }
      const freshIds = new Set<string>()
      for (const item of page.items) {
        const id = midOf(item)
        if (id !== undefined) freshIds.add(id)
      }
      messages.value = mergeFirstPage(page.items, replaceExpandedID, seq)
      if (!pagedDeep) {
        nextCursor = page.nextCursor
        hasMore.value = page.nextCursor !== null
      }
      const firstSuccessfulPage = !loaded || pagesLoaded === 0
      loaded = true
      // F15：refreshImmediate 也可能是 loaded=false 时的首个成功首页。
      // 无论入口是 loadInitial 还是直通刷新，pagesLoaded 都必须从一页开始，
      // 让后续 loadMore 与 resyncRecovery 的 pageCap 语义一致。
      if (firstSuccessfulPage) {
        pagesLoaded = 1
        pagedDeep = false
      }
      error.value = null
      adoptTokenFromFullPage(dir, page) // P1：全量页落 token（有则 SYNCED）
      return { status: 'refreshed', freshIds }
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return { status: 'failed' }
      error.value = errMsg(err)
      return { status: 'failed' }
    } finally {
      if (gen === epoch && seq === refreshSeq) {
        refreshing.value = false
        consumePending()
        opts?.onAuthoritySettled?.()
      }
    }
  }

  /**
   * Q1（question-sync）barrier 入口：question.asked 等帧事件要求「此刻就能
   * 读到权威列表」（live generation 被 question 工具打断，终稿行此刻已落库，
   * 但 part 级增量不推进 since token——差分空转，见 docs/specs/
   * docs/archive/specs/QUESTION-SYNC-PLAN.md §2）。
   *
   * 去重：kind='question' 以 (sessionID, questionID) 登记，in-flight 单次；
   * 生命周期 = 终态帧逐键删（onQuestionSettled）+ 切会话/卸载清空。
   * resync 挂起/在途（C3：连续性断裂优先）→ 记 pendingBarrier 挂起，恢复
   * 结算点 consumePending('resync') 补发（成功失败同规）。
   */
  function syncAfterBarrier(
    kind: SyncBarrierKind,
    hintMessageID?: string,
    questionID?: string,
  ): void {
    if (kind === 'question' && questionID !== undefined && questionID !== '') {
      const key = `${sessionId.value}\u0000${questionID}`
      if (questionBarrierKeys.has(key)) return // 去重：同 (sid,qid) 已触发
      questionBarrierKeys.add(key)
    }
    // rev-1 BLOCK3：无 hint 入口继承在途/挂起链的 hint（保留最强完整性条件——
    // 重试梯 + barrierPending 兜底；典型：continuity resync 清空 live 后到达的
    // question.asked，若不继承则替代链降级为无 hint 单读）。
    const effectiveHint = hintMessageID ?? activeBarrierHint?.messageID
    if (recovering.value || pendingAction === 'resync') {
      pendingBarrier = { kind, hintMessageID: effectiveHint } // 挂起（新 barrier 覆盖旧挂起，hint 取较强者）
      return
    }
    void runBarrierRead(kind, effectiveHint)
  }

  /**
   * Q1：barrier 读——与 refreshImmediate() 同构的即时权威首页读：自身
   * bumpSeq() 作废 barrier 前一切在途请求（含在途差分/翻页，(gen,seq)
   * 双闸既有模式）→ 全量首页读（**绝不走 delta**）→ mergeFirstPage →
   * adoptTokenFromFullPage。barrier 作废在途 loadMore 属已接受行为（可重翻）。
   *
   * 完整性判据（hint = token.liveMessageID，question 打断的 live generation
   * 终稿行）：fresh 首页含 hint ID → barrier 满足；缺席 → 退避重试 2 次
   * （500ms/2s，与 P6 auxiliary Retry-After 窗口取较大值）；读失败同按梯
   * 重试（失败 = 完整性未确认）。耗尽 → barrierPending=true，兜底移交
   * fallbackTick（全量 refresh；delta 不构成兜底），仅 post-barrier 全量读
   * 成功清除。无 hint（跨端提问等无 live）→ 无判据：单次读取不重试。
   *
   * 链式代次（barrierChain）：新 barrier 接管旧链（同 refreshImmediate 互
   * 作废语义）；每步 await 后校验，被取代即静默终止零副作用。
   *
   * rev-1 BLOCK 1 + 复审 BLOCK：**每次尝试（含首次）前**等待 P6 auxiliary
   * Retry-After 窗口（首次无基础延迟，纯退避窗口）——asked 到达前已建立的
   * 退避窗不再被首次请求绕过（C3）。等待为**循环**：每次醒来重读
   * auxBackoffUntil——等待中窗口被显式操作延长（refresh 等收到更长
   * Retry-After）则按最新截止续等，不按旧截止提前请求。
   *
   * rev-1 BLOCK 2：每个网络 await 与重试 sleep await 后执行统一哨点，按
   * 失配来源分派：
   *  - chain/epoch 失配 → 新 barrier 链（或会话切换/卸载，reset 同步推进
   *    chain）接管 → 让位静默退出，**不转存**（新链自带 barrier 语义）；
   *  - 网络响应 seq 失配（chain/epoch 完好）→ 非 barrier 的权威读接管了
   *    代次 → transferOrReissueBarrier 转存/补发（典型：resync）；
   *  - 重试 sleep 醒来发现 resync 在途/挂起（recovering /
   *    pendingAction==='resync'）→ 转存让位，**绝不再 bumpSeq 反向作废
   *    高优先级恢复**（C3；此时尚无本尝试的 (gen,seq)，只查链与 resync 态）。
   */
  async function runBarrierRead(kind: SyncBarrierKind, hintMessageID?: string): Promise<void> {
    const dir = dirOrFail('syncAfterBarrier')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG // F3：零请求 fail-closed（同 refreshImmediate）
      return
    }
    // F10 同构：已排队普通 digest 让位——barrier 读即权威读，覆盖其语义；
    // 挂起的 resync 保留（C3 连续性断裂优先，由 syncAfterBarrier 挂起补发）。
    if (pendingAction === 'refresh') {
      cancelDigestTimer()
      pendingAction = null
      pendingDigest = false
      pendingRefreshGen = 0
    }
    cancelBarrierRetry() // 旧链的重试定时器作废（新链接管）
    const chain = ++barrierChain
    if (hintMessageID !== undefined) {
      // rev-3 BLOCK2：本链接管 hint 所有权（ownerGen=本链代次）。继承链
      //（effectiveHint 来自 activeBarrierHint）在此更新所有权；自带 hint 的
      // 链则建立新所有权（覆盖旧记录——旧 MID 的 frozen 已由 token 层清除 +
      // retire 走查，见 rev-3 注释）。
      activeBarrierHint = { messageID: hintMessageID, ownerGen: chain }
    }
    const maxAttempts = hintMessageID !== undefined ? 1 + BARRIER_RETRY_DELAYS_MS.length : 1
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      // 复审 BLOCK：重试梯基础截止按 attempt 起点固定锚定；等待**循环**化——
      // 每次醒来重读 auxBackoffUntil（显式操作 refresh 等在等待中收到更长
      // Retry-After 会经 noteAuxBackoff 延长窗口），按最新截止续等，不再按
      // 旧窗口提前请求（对齐 scheduleRefresh 醒来复查语义）。attempt 0 无
      // 基础延迟（纯退避窗口）。
      const base =
        attempt === 0
          ? 0
          : (BARRIER_RETRY_DELAYS_MS[attempt - 1] ??
            BARRIER_RETRY_DELAYS_MS[BARRIER_RETRY_DELAYS_MS.length - 1])
      const baseDeadline = Date.now() + base
      for (;;) {
        const remaining = Math.max(baseDeadline, auxBackoffUntil) - Date.now()
        if (remaining <= 0) break
        await new Promise<void>((resolve) => {
          barrierRetryCancel = resolve
          barrierRetryTimer = setTimeout(() => {
            barrierRetryTimer = null
            barrierRetryCancel = null
            resolve()
          }, remaining)
        })
        // BLOCK 2 哨点（sleep 醒来）：新链/会话切换接管 → 让位；resync 在途/
        // 挂起 → 转存让位（不 bumpSeq 反向作废恢复）。
        if (chain !== barrierChain) return
        if (recovering.value || pendingAction === 'resync') {
          transferOrReissueBarrier(kind, hintMessageID)
          return
        }
        // 醒来后回到循环顶重算：窗口被延长 → 续等；最新截止已过 → break 发请求。
      }
      const gen = epoch
      const seq = bumpSeq() // 代次切换：作废 barrier 前在途请求（含差分/翻页）
      refreshing.value = true
      lastFetchAt = Date.now()
      try {
        const page = await getMessages(sessionId.value, messagesQuery(dir))
        // BLOCK 2 哨点（网络响应）：chain/epoch 失配 → 新 barrier 链让位
        //（不转存）；seq 失配 → 非 barrier 权威读接管 → 转存/补发。
        if (chain !== barrierChain || gen !== epoch) return
        if (seq !== refreshSeq) {
          transferOrReissueBarrier(kind, hintMessageID)
          return
        }
        messages.value = mergeFirstPage(page.items, undefined, seq) // requestSeq=barrier 读发起代次
        if (!pagedDeep) {
          nextCursor = page.nextCursor
          hasMore.value = page.nextCursor !== null
        }
        const firstSuccessfulPage = !loaded || pagesLoaded === 0
        loaded = true
        if (firstSuccessfulPage) {
          pagesLoaded = 1
          pagedDeep = false
        }
        error.value = null
        adoptTokenFromFullPage(dir, page) // P1：全量页落 token（有则 SYNCED）
        if (hintMessageID === undefined) return // 无完整性判据：单次即止
        if (page.items.some((m) => midOf(m) === hintMessageID)) {
          // rev-3 BLOCK2：仅清本链所有的 hint（ownerGen 配对）——他链残留的
          // 同 MID requirement 记录不被本链误清。
          if (activeBarrierHint !== undefined && activeBarrierHint.ownerGen === chain) {
            activeBarrierHint = undefined // hint 落地确认 → 继承源终结
          }
          return // hint 落地
        }
        continue // hint 缺席 → 退避重试
      } catch (err) {
        if (chain !== barrierChain || gen !== epoch) return
        if (seq !== refreshSeq) {
          transferOrReissueBarrier(kind, hintMessageID)
          return
        }
        error.value = errMsg(err)
        noteAuxBackoff(err) // P6：503 auxiliary / Retry-After → 重试延迟感知
        if (hintMessageID === undefined) return
        continue // 读失败 = 完整性未确认 → 按梯继续
      } finally {
        if (gen === epoch && seq === refreshSeq && chain === barrierChain) {
          refreshing.value = false
          consumePending()
          opts?.onAuthoritySettled?.()
        }
      }
    }
    // 重试梯耗尽（仅存在 hint 判据时可达）：barrier 未满足 → 兜底全量（tick）
    barrierPending = true
    // rev-2 BLOCK2 + rev-3 BLOCK2：pending 携带设置者所有权（MID + ownerGen）
    // ——兜底结算按双配对清理，不误清已被新链接管（ownerGen 更新）的同 MID
    // requirement（新链休眠期间旧 pending 结算，仅 ownerGen 隔离可辨）。
    barrierPendingHint =
      hintMessageID !== undefined ? { messageID: hintMessageID, ownerGen: chain } : undefined
  }

  /**
   * rev-1 BLOCK 2：被接管的 barrier 链的转存/补发分派（哨点检测到本链已
   * 让位时调用）。
   *  - resync 在途（recovering）或挂起（pendingAction==='resync'）→ 转存
   *    pendingBarrier，由该 resync 的 consumePending('resync') 结算点成功
   *    失败同规补发；
   *  - resync 已结算（典型：恢复启动后即失败——此时哨点才看到 seq 失配，
   *    结算点已过、无人再补发）→ **立即重启 barrier 链**，否则 asked
   *    barrier 永久丢失。
   * 转存语义与 syncAfterBarrier 入口一致：新 barrier 覆盖旧挂起。
   */
  function transferOrReissueBarrier(kind: SyncBarrierKind, hintMessageID?: string): void {
    if (recovering.value || pendingAction === 'resync') {
      pendingBarrier = { kind, hintMessageID }
      return
    }
    void runBarrierRead(kind, hintMessageID)
  }

  /** Q1：question 终态帧（replied/rejected）→ 逐键删 barrier 去重登记。 */
  function onQuestionSettled(sessionID: string, questionID: string): void {
    questionBarrierKeys.delete(`${sessionID}\u0000${questionID}`)
  }

  /**
   * rev-2 BLOCK2：按 MID 终结 barrier 完整性 requirement（frozen 被 removed /
   * 异 mid snapshot / 会话切换 / close 清除——该 MID 永不再落地，完整性问题
   * 已失效）。终结范围（MID 精确匹配，ownerGen 无关——requirement 死亡与
   * 谁持有无关）：
   *  - activeBarrierHint.messageID === messageID → 清（未来无 hint barrier
   *    不再继承过期 MID → 不再错误触发重试梯 + barrierPending）；
   *  - barrierPendingHint.messageID === messageID → 同灭（rev-3：requirement
   *    已死，其 pending 配对记录一并清；barrierPending 标志保守保留——兜底
   *    是普通全量读，下次成功自清，无 MID 归属可辨时不冒进）；
   *  - 挂起的 pendingBarrier 同 MID → 剥离 hint 保留补发（resync 结算后的
   *    单次权威读语义仍有效——question 终稿行仍需落地，只是不再为死 MID 爬梯）。
   * 在途链不取消：其自带 hintMessageID 继续验证至多两次读，无害自终止。
   */
  function retireBarrierHint(messageID: string): void {
    if (pendingBarrier !== null && pendingBarrier.hintMessageID === messageID) {
      pendingBarrier = { kind: pendingBarrier.kind }
    }
    if (activeBarrierHint?.messageID === messageID) {
      activeBarrierHint = undefined
    }
    if (barrierPendingHint?.messageID === messageID) {
      barrierPendingHint = undefined
    }
  }

  /**
   * full 拉取 + 原位替换（expandMessage 与 resync 重验证共用；无防重闸——闸在上游）。
   * F1（rev 第四轮）：入口捕获代次；await 返回后、**任何状态突变前**
   * （写 expanded / messages / expandErrors——含失败分支）校验代次未变，
   * 变则整包静默丢弃零副作用。恢复内部重验证在恢复 bumpSeq 之后发起，
   * 天然绑定恢复代次——并发 loadInitial 作废恢复时，其 full 响应晚到即被丢弃。
   *
   * rev-3 声明（保守立场）：单消息 full 原位替换**不发布权威证据**（非列表级
   * 写）——即便替换的正是冻结 MID 也不构成「权威确认」。frozen 常驻至下一次
   * 列表级权威读（refresh/barrier/resync/loadMore/delta）发布证据为止。代价：
   * 确认延迟一次读；收益：full 替换无 freshIds 语义（单消息 ≠ 列表快照），
   * 不引入第二套证据通道。
   */
  async function fetchAndSwapFull(mid: string, dir: string): Promise<void> {
    const gen = epoch
    const seq = refreshSeq
    expandingSeq.set(mid, seq) // 接管槽位所有权：旧代次同 mid 请求晚到不得误清
    expanding.value = new Set(expanding.value).add(mid)
    if (expandErrors.value[mid] !== undefined) {
      const next = { ...expandErrors.value }
      delete next[mid]
      expandErrors.value = next
    }
    try {
      const full = await getMessageFull(sessionId.value, mid, dir)
      if (gen !== epoch || seq !== refreshSeq) return // 旧 full：连 expanded.add 都不做
      // 孤儿竞态防御 b（P1 removed × 在途 /full）：消息已被增量 removed 移出
      // 列表（该路径不 bump 代次，gen/seq 校验拦不住）→ 整包丢弃，不回写
      // expanded——否则已删 mid 的展开态泄漏（死集合成员，永不再被清）。
      // 成员判定以 messages.value 为准（midIndex 是派生缓存，跨结构写入可能
      // 陈旧；此处 O(n) 扫描成本可忽略）。
      if (!messages.value.some((m) => midOf(m) === mid)) return
      expanded.value = new Set(expanded.value).add(mid)
      const idx = messages.value.findIndex((m) => midOf(m) === mid)
      if (idx !== -1) {
        const next = messages.value.slice()
        next[idx] = full // full 整体替换 skeleton（parts 含全量文本）
        messages.value = next
      }
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return // stale 失败同样零副作用
      // 孤儿竞态防御 b（失败侧）：与成功路径同规——MID 已被增量 removed 移出
      // 列表（不 bump 代次，gen/seq 拦不住）→ 静默整包丢弃，不回写
      // expandErrors。否则：removed 刚清掉错误后又凭空出现「不可见消息」的
      // 孤儿错误；若该 MID 后续重新出现（fork/重发），还会展示陈旧错误。
      if (!messages.value.some((m) => midOf(m) === mid)) return
      // 失败 → 回退未展开态（skeleton 原样保留）：重试按钮才能重新走 expandMessage
      // （resync 重验证失败同样回退——R4 独立错误 + 可重试）。
      const e = new Set(expanded.value)
      e.delete(mid)
      expanded.value = e
      expandErrors.value = { ...expandErrors.value, [mid]: errMsg(err) }
    } finally {
      // 槽位所有权释放：仍是本代次持有才清（新代次同 mid 请求已接管则不动）。
      if (expandingSeq.get(mid) === seq) {
        expandingSeq.delete(mid)
        const s = new Set(expanding.value)
        s.delete(mid)
        expanding.value = s
      }
    }
  }

  async function expandMessage(mid: string, directory?: string): Promise<void> {
    // F1（rev 第六轮）：权威加载在途（首页加载/刷新/恢复）期间拒绝用户展开——
    // 否则「新 /full 先落地写 expanded+旧列表 → 恢复首页后到覆盖为 skeleton →
    // prevExpanded 早于该展开捕获不重验证它」终态 = expanded+placeholder 死态
    // （模板跳过 placeholder 分支、防重闸永久拒绝）。恢复内部重验证直接调
    // fetchAndSwapFull 不走本入口，不受此守卫影响。
    if (loading.value || refreshing.value || recovering.value) return
    if (mid === '' || expanded.value.has(mid) || expanding.value.has(mid)) return // 防重
    const dir = resolveDirectory(directory)
    if (dir === '') {
      // F3：directory 缺失属编程错误——fail-closed 拒绝请求，绝不静默省略
      // （会打到 sidecar 默认目录、读错会话）。
      console.error('[useMessages] expandMessage 缺少非空 directory（编程错误），拒绝请求：', mid)
      expandErrors.value = { ...expandErrors.value, [mid]: DIR_MISSING_FULL_MSG }
      return
    }
    await fetchAndSwapFull(mid, dir)
  }

  /** β /full 收口读的合并键：会话代次 + 消息（隔离不同 live 消息的触发）。 */
  interface LiveClosureKey {
    epoch: number
    messageID: string
  }
  /** β 门控 BLOCK-3：在途 /full 收口读 owner（null = 空闲）。 */
  let liveClosureFlight: LiveClosureKey | null = null
  /** 在途期间到达的尾随触发（最新者胜；结算后自动补发一次）。 */
  let liveClosureTrailing: (LiveClosureKey & { resolve: (r: MessageSkeleton | null) => void }) | null = null

  /** 实际执行一次 /full 收口读（owner 持有 + 结算接续 trailing）。 */
  async function runLiveClosureRead(mine: LiveClosureKey): Promise<MessageSkeleton | null> {
    liveClosureFlight = mine
    try {
      try {
        const full = await getMessageFull(sessionId.value, mine.messageID, resolveDirectory())
        return mine.epoch === epoch ? full : null // 会话代际漂移：整包作废
      } catch {
        return null // 失败静默：下轮 revision 对账自然重试
      }
    } finally {
      // owner token：仅当前 owner 接管结算——被取代/废止的旧请求 finally 零触碰
      // 新 owner 的 flight/trailing。结算后补发最新尾随触发（其结果经 Promise
      // 回送原调用方——R1 无终态返回 + R2 终态在途触发 → R2 必然被读到）。
      if (liveClosureFlight === mine) {
        liveClosureFlight = null
        const trailing = liveClosureTrailing
        liveClosureTrailing = null
        if (trailing !== null) {
          if (trailing.epoch === epoch) {
            void runLiveClosureRead(trailing).then(
              (r) => trailing.resolve(r),
              () => trailing.resolve(null),
            )
          } else {
            trailing.resolve(null) // 旧 epoch 触发：废止（新会话由自身权威流重触发）
          }
        }
      }
    }
  }

  /** 二轮 BLOCK-A：会话 reset/作用域终结 → 废止在途 owner 与尾随触发。 */
  function cancelLiveClosure(): void {
    const trailing = liveClosureTrailing
    liveClosureTrailing = null
    if (trailing !== null) trailing.resolve(null)
    // 旧请求仍可能晚归：identity 检查（liveClosureFlight === mine）已零触碰；
    // 置空让新会话域立即可发新读。
    liveClosureFlight = null
  }

  /**
   * β（4.12.0 修订六 §7.7 终态收口五步·步骤 3）：live 消息的 /full 对账读。
   * 触发条件由消费侧判定（onAuthorityItems → ChatView：响应含 live 消息且其
   * 仍有未完成 streamOwned part——skeleton 结构性不含 part time，缺席不得推断
   * 未完成，判据仅本读携带）。本层职责 = **带代次防护的受控读**：
   *  - BLOCK-3 trailing coalescer：**同 key**（epoch+messageID）在途期间新触发
   *    不丢弃（记 pending，当前读结算后自动补发最新触发，结果回送原调用方）。
   *  - 二轮 BLOCK-A 跨消息/会话隔离：**不同 key 的新触发立即逻辑取代旧 owner
   *    并启动新读**（M1 挂起时切到 M2 → M2 的唯一 /full 即刻发出，不被 M1
   *    压死）；旧请求结算时靠 identity token 零触碰新 owner 状态；被取代的
   *    旧尾随触发 resolve(null) 作废。会话 reset/ dispose 经 cancelLiveClosure
   *    清理（resetForNewSession / onScopeDispose）。
   *  - 会话代际闸（epoch 漂移整包丢弃）、失败静默（下一轮 revision 对账自然
   *    重试——五步闭环出口）。
   *
   * 不 bump 代次、不写列表：响应仅供 live 收口判定（time.end 窄化在
   * protocol.finalizedPartsOf，步骤 4 判据）；列表行照常走既有 skeleton 合并
   * 流，/full 终态后的列表终稿由消息层 completeAuthorityRefresh 的
   * refreshImmediate 落地（C2：一切收口路径走既有状态机，不旁路）。
   */
  function fetchFullForLiveClosure(mid: string): Promise<MessageSkeleton | null> {
    const mine: LiveClosureKey = { epoch, messageID: mid }
    const flight = liveClosureFlight
    if (flight !== null && flight.epoch === mine.epoch && flight.messageID === mine.messageID) {
      // 同 key 在途：合并为一次尾随读（最新者胜——被替换的旧触发已过期，null 结算）。
      if (liveClosureTrailing !== null) liveClosureTrailing.resolve(null)
      return new Promise((resolve) => {
        liveClosureTrailing = { ...mine, resolve }
      })
    }
    // 不同 key（新消息/新会话域）：立即取代旧 owner 启动新读；旧尾随触发作废。
    if (liveClosureTrailing !== null) {
      const superseded = liveClosureTrailing
      liveClosureTrailing = null
      superseded.resolve(null)
    }
    return runLiveClosureRead(mine)
  }

  /**
   * CQ-003：handover 前把 closure /full 终稿**原位替换**进消息列表。用途极窄：
   * token.clearLive 清空流式文本后，若 gate fresh read 落地的是薄 skeleton，
   * 交接后唯一 /full 终稿将随之消失——本 API 保证静态行持有完整终稿。
   * 约束：仅替换**已存在且 ID 匹配**的列表项（缺席/错 MID 原样不变）；不插入
   * 无证据 MID、不删除、不动 cursor/token/pagination/expanded，不发布权威
   * 证据（与 fetchAndSwapFull 同规：单消息写非列表级证据）。同步执行无
   * epoch 竞态；MID/generation 有效性由调用方（ChatView 缓存校验）保证，
   * 此处以 midOf 双重校验兜底。返回是否实际替换。
   */
  function adoptLiveClosureFull(messageID: string, full: MessageSkeleton): boolean {
    if (midOf(full) !== messageID) return false
    const idx = messages.value.findIndex((m) => midOf(m) === messageID)
    if (idx === -1) return false
    const next = messages.value.slice()
    next[idx] = full
    messages.value = next
    return true
  }

  /**
   * resync 权威冷启动恢复（v4 契约 §7.2 Last-Event-ID 分类/resync 值域）。
   *
   * 流程：
   *  1. 记录恢复上下文：最旧已载消息 id（drain 锚点）/ 之前页数（drain 封顶，
   *     防死循环）/ expanded 快照。**重试复用**：上次失败的上下文保留在
   *     pendingRecoveryCtx，retryRecovery 以原锚点/页数上限续跑（部分落地的
   *     列表会让新锚点收缩、drain 提前停止）；
   *  2. 冷启动重拉首页（权威）——旧列表仅作过渡显示，随后整体替换；
   *  3. 有界 drain：按游标向旧翻页（loadMore 语义，去重前插）直至锚点 id 出现
   *     在权威结果、或达之前页数上限、或游标尽——深页消息以权威数据为准，
   *     断连期间被删的自然消失；
   *  4. expanded 重验证（:298 message.removed / part.removed 不产生 digest，
   *     full 内容可能已变）：仍在权威列表 → 重新 getMessageFull；已删 → 从
   *     expanded / expandErrors 清除；
   *  5. 任一步失败 → recoveryError（与普通刷新失败分立，F2）：横幅重试必须走
   *     retryRecovery（本函数）重跑完整恢复，不得降级 refresh；成功后清除。
   *
   * 并发语义（统一策略）：**不设重入闸**——新恢复（或任何代次切换者）启动即
   * bumpSeq 作废本恢复并归还其闸门；本恢复的晚到响应被 (gen,seq) 校验整包
   * 丢弃。防「永不结算的恢复」锁死 retryRecovery（recovering 是当前代次的
   * 派生标志）。代价：并发期短暂重复请求（API 层无 AbortSignal，接受）。
   */
  async function resyncRecovery(): Promise<void> {
    const dir = dirOrFail('resyncRecovery')
    if (dir === null) {
      error.value = DIR_MISSING_LIST_MSG // F3：零请求 fail-closed
      return
    }
    const gen = epoch
    const seq = bumpSeq()
    // rev-1 BLOCK1（Q3 补全）：unloaded 恢复路径——初始加载在途/曾失败时，
    // resync 统一走本恢复而非退回 loadInitial（其防重入守卫会吞掉分发，且
    // 结算只走 list 语义/失败不消费——pendingBarrier 永久饥饿）。此处
    // bumpSeq 已作废在途初始请求（晚到响应按代次丢弃）；首读与 loadInitial
    // 同规（fetchInitialPage：INITIAL_LIMIT + serverMerge 一次性回退），
    // 闸门补齐 loading/refreshing（骨架 UI + 防翻页），结算走 resync 语义
    //（成功/失败均 consumePending('resync') → barrier 补发）。
    const unloaded = !loaded
    const prevExpanded = new Set(expanded.value)
    const anchor = pendingRecoveryCtx?.anchor ?? midOf(messages.value[0]) // drain 覆盖目标
    // 之前页深 = 预算上限（loadInitial 的 100 条首屏已折算为 2 页，drain 不截断）
    const pageCap = pendingRecoveryCtx?.pageCap ?? Math.max(1, pagesLoaded)
    pendingRecoveryCtx = { anchor, pageCap } // 失败后保留供重试复用
    recovering.value = true
    if (unloaded) {
      loading.value = true // loadInitial 同规闸门（首次成功加载前占住防重入）
      refreshing.value = true
    }
    recoveryError.value = null
    lastFetchAt = Date.now()
    try {
      const first = unloaded
        ? await fetchInitialPage(dir, gen, seq)
        : await getMessages(sessionId.value, messagesQuery(dir))
      if (gen !== epoch || seq !== refreshSeq) return
      publishAuthorityWrite(first.items, seq) // rev-2+rev-3：恢复首页整体替换，requestSeq=本恢复发起代次
      messages.value = first.items // 权威首页整体替换（无锚点合并）
      nextCursor = first.nextCursor
      hasMore.value = first.nextCursor !== null
      // unloaded：与 loadInitial 同规折算首屏页深（100 条 → 2 页预算）；
      // 已加载：恢复首页整体替换 → 1 页起算。
      pagesLoaded = unloaded ? Math.max(1, Math.ceil(first.items.length / PAGE_LIMIT)) : 1
      adoptTokenFromFullPage(dir, first) // P1：全量页落 token（有则 SYNCED）
      let covered = anchor !== undefined && first.items.some((m) => midOf(m) === anchor)
      while (!covered && pagesLoaded < pageCap && nextCursor !== null) {
        const page = await getMessages(sessionId.value, messagesQuery(dir, nextCursor))
        if (gen !== epoch || seq !== refreshSeq) return
        applyOlderPage(page, seq)
        if (anchor !== undefined && page.items.some((m) => midOf(m) === anchor)) covered = true
      }
      pagedDeep = pagesLoaded > 1
      loaded = true
      error.value = null
      if (unloaded) startCatchUp() // T5：首次成功加载后启动兜底对账（loadInitial 同规）
      // expanded 重验证：以权威列表成员为准。
      const authoritative = new Set<string>()
      for (const m of messages.value) {
        const id = midOf(m)
        if (id !== undefined) authoritative.add(id)
      }
      const dropped = [...prevExpanded].filter((id) => !authoritative.has(id))
      if (dropped.length > 0) {
        const e = new Set(expanded.value)
        for (const id of dropped) e.delete(id)
        expanded.value = e
        const errs = { ...expandErrors.value }
        for (const id of dropped) delete errs[id]
        expandErrors.value = errs
      }
      const fullDir = resolveDirectory()
      for (const id of prevExpanded) {
        if (!authoritative.has(id) || fullDir === '') continue
        await fetchAndSwapFull(id, fullDir) // 内容可能已变（part.removed 无 digest）
        if (gen !== epoch || seq !== refreshSeq) return
      }
      pendingRecoveryCtx = null // 成功：上下文消费完毕
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      // F2 分立：恢复失败 → recoveryError（pendingRecoveryCtx 保留供重试）；
      // 部分落地的权威数据继续过渡显示。
      recoveryError.value = errMsg(err)
      noteAuxBackoff(err) // P6：503 auxiliary/Retry-After → 自动重发退避
    } finally {
      // 所有权释放：仅当前代次持有时清 recovering 并补偿调度（stale 恢复的
      // finally 不得误清接管者的标志——其闸已在接管者的 bumpSeq 归还）。
      if (gen === epoch && seq === refreshSeq) {
        recovering.value = false
        if (unloaded) {
          loading.value = false
          refreshing.value = false
        }
        // F1（rev 第九轮）：按 gen 判定挂起的 resync 帧——帧先于本恢复启动
        //（gen < seq）→ 吸收（本恢复已覆盖）；帧在启动后/同代次到达（>=）→
        // **必须** trailing 恢复（新权威事件；成功与失败同规——失败恢复没满足
        // 任何事件）。成功/失败均经此结算 → pendingBarrier 同规补发（Q1）。
        consumePending('resync', seq)
        opts?.onAuthoritySettled?.()
      }
    }
  }

  /** 恢复失败后的重试（F2）：直接重跑完整 resyncRecovery（复用失败前上下文）。 */
  async function retryRecovery(): Promise<void> {
    await resyncRecovery()
  }

  /**
   * P1 since 差分拉取（slimapi 4.11.0）。代次跟随者（同 loadMore 模式）：
   * 捕获 (epoch, refreshSeq) 但**不 bump**——差分不取消并发 loadMore/expand；
   * 反向，权威操作（loadInitial/refresh/refreshImmediate/resyncRecovery）
   * bumpSeq 时本差分响应按代次丢弃（token 以全量为准）。响应按**纯形状**
   * 判定（见 MessagesPage 条件键语义）：
   *  ① removed 键在（增量形状）→ applyIncremental；nextSince 缺席 = 竞争
   *     降级信号 → 弃 token 降级 + 全量兜底；
   *  ② 无 removed 有 nextSince（since 请求返回全量形状）= 服务端 reset 正常
   *     路径 → mergeFirstPage 语义全量替换（pagedDeep 时不动深层游标）+ 滚
   *     token；
   *  ③ 既无 removed 又无 nextSince = 畸形 → 弃 token 降级 + 全量兜底；
   *  ④ 400 invalid_params（token 损坏/sid 失配/since+before 同现/超长）→
   *     熔断（sinceBlocked）+ 弃 token + 全量兜底；
   *  ⑤ 网络失败（非 400）→ 服务端状态没变：token 保留、回 SYNCED 重试；
   *     连续 DELTA_FAIL_LIMIT 次 → DEGRADED（下次兜底 tick 全量自愈，
   *     成功归零并清 sinceBlocked——同全量钩子）。
   */
  async function fetchDelta(): Promise<void> {
    if (deltaInFlight) {
      pendingDelta = true // 在途期触发合并为一次尾随（finally 单点消费，不排队）
      return
    }
    const dir = dirOrFail('fetchDelta')
    if (dir === null) return
    const sid = sessionId.value
    const token = getToken(dir, sid)
    if (token === undefined || sinceBlocked) return // 无 token / 400 熔断等自愈
    const gen = epoch
    const seq = refreshSeq // 不 bump：差分与并发翻页/展开互不作废
    const my = ++deltaEpoch
    deltaInFlight = true
    syncState = 'DELTA_IN_FLIGHT'
    pendingDelta = false
    try {
      const page = await getMessages(sid, { ...messagesQuery(dir), since: token })
      if (gen !== epoch || seq !== refreshSeq) return // 代次切换：整包丢弃
      if (Array.isArray(page.removed)) {
        applyIncremental(page.items, page.removed, seq)
        if (page.nextSince === undefined) {
          dropToken(dir, sid)
          syncState = 'DEGRADED'
          scheduleRefresh('refresh') // 竞争降级：全量兜底
        } else {
          setToken(dir, sid, page.nextSince)
          syncState = 'SYNCED'
          deltaFailCount = 0
          clearAuxBackoff()
        }
      } else if (page.nextSince !== undefined) {
        // 服务端 reset 正常路径：全量形状替换（pagedDeep 时不动深层游标）
        messages.value = mergeFirstPage(page.items, undefined, seq) // requestSeq=差分发起时代次（不 bump，≤当时水位 → 保守不判 post-freeze）
        if (!pagedDeep) {
          nextCursor = page.nextCursor
          hasMore.value = page.nextCursor !== null
        }
        setToken(dir, sid, page.nextSince)
        syncState = 'SYNCED'
        deltaFailCount = 0
        clearAuxBackoff()
        console.info('[useMessages] since 差分返回全量形状（服务端 reset）→ 已全量替换并滚动 token')
      } else {
        dropToken(dir, sid)
        syncState = 'DEGRADED'
        scheduleRefresh('refresh') // 畸形：全量兜底
      }
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      if (err instanceof ApiError && err.httpStatus === 400) {
        console.error(
          '[useMessages] since 差分 400 invalid_params（token 失效/sid 失配/since+before 同现/超长）→ 熔断 + 全量兜底：',
          errMsg(err),
        )
        dropToken(dir, sid)
        sinceBlocked = true
        syncState = 'DEGRADED'
        scheduleRefresh('refresh')
      } else {
        // 网络失败：token 保留（服务端状态没变），回 SYNCED；连续失败降级
        deltaFailCount += 1
        syncState = deltaFailCount >= DELTA_FAIL_LIMIT ? 'DEGRADED' : 'SYNCED'
        noteAuxBackoff(err) // P6：503 auxiliary/Retry-After → 自动重发退避
      }
    } finally {
      if (my !== deltaEpoch) return // 新差分已接管（切会话后重启序列）：零触碰
      deltaInFlight = false
      if (gen === epoch && seq === refreshSeq) {
        // 闸门内尾随（终轮 BLOCK②）：先清 pendingDelta 账目，再统一走退避感知
        // 分发 dispatchSyncTrigger——旧实现 SYNCED 即 void fetchDelta()，绕过
        // inAuxBackoff()：503 catch 置退避后 finally 仍在 Retry-After 窗口内立即
        // 续发差分（持续 digest + 快速 503 → 连续重试链）。窗内分发降级为
        // scheduleRefresh('refresh')：到期一次全量恢复（F1 因果留痕不丢），成功
        // 页经 adoptTokenFromFullPage 清零退避并落新 token；窗外 SYNCED 语义
        // 不变（token 在 → 续一次差分），DEGRADED 仍由全量兜底（合并进同一节流窗）。
        const trailing = pendingDelta
        pendingDelta = false
        if (trailing) dispatchSyncTrigger()
      } else {
        // 代次切换：状态由接管者归位（resetForNewSession → NO_TOKEN；全量钩子
        // → 落 token 不写标签）。此处按 token 存在性归一标签，防 DELTA_IN_FLIGHT
        // 卡死（仅当仍在本会话域时——跨会话不越界触碰）。
        pendingDelta = false
        if (sid === sessionId.value && syncState === 'DELTA_IN_FLIGHT') {
          syncState = getToken(dir, sid) !== undefined ? 'SYNCED' : 'NO_TOKEN'
        }
      }
    }
  }

  /**
   * P1 触发矩阵分发（revision 前进 / 无 revision 帧的差分优先）：在途差分
   * 合并尾随；SYNCED 且 token 可用 → 差分；NO_TOKEN/DEGRADED（含 token 已
   * 被 clearSyncTokens 清空的边缘态）→ 全量（经 token 钩子同时拿新 token）。
   */
  function dispatchSyncTrigger(): void {
    if (deltaInFlight) {
      pendingDelta = true
      return
    }
    // rev-1 BLOCK2（方案 A）：权威全量/恢复在途（loading/refreshing/
    // recovering——覆盖 loadInitial/refresh/refreshImmediate/barrier 读/
    // resyncRecovery）→ digest **不直启 delta**：并发差分先落地会推进 token，
    // 晚归的在途全量再整体替换并经 adoptTokenFromFullPage 把 token 回退到
    // 旧页 → digest 数据永久丢失（delta 分支无 trailing 补偿）。降级走
    // scheduleRefresh('refresh') 留因果痕：pendingRefreshGen 快照 ≥ 在途
    // 结算 gen → consumePending('resync') 在恢复结算点补偿一次全量；
    // 'list' 结算（loadInitial/refresh/barrier）由共享定时器窗口补偿。
    // 全量/恢复 ⊇ 差分，无信息损失。
    if (loading.value || refreshing.value || recovering.value) {
      scheduleRefresh('refresh')
      return
    }
    // P6：auxiliary 退避期内不做差分——降级走 scheduleRefresh 的退避感知定时器
    //（保留 F1 因果留痕，到期后一次全量刷新重建同步）。
    if (inAuxBackoff()) {
      scheduleRefresh('refresh')
      return
    }
    if (syncState === 'SYNCED' && !sinceBlocked) {
      const d = opts?.directory?.value
      if (typeof d === 'string' && d !== '' && getToken(d, sessionId.value) !== undefined) {
        void fetchDelta()
        return
      }
      // token 已不在（clearSyncTokens 后）或目录不可得：降全量经钩子重建
    }
    scheduleRefresh('refresh')
  }

  /**
   * trailing 节流 ≤1/5s（复用 useRecentSessions 模式）：窗口内多次 digest/resync
   * 合并为一次（resync 升级覆盖 refresh——权威恢复优先级高）；权威加载在途时
   * 到达的帧挂起补偿，不丢弃。
   */
  function scheduleRefresh(action: 'refresh' | 'resync'): void {
    if (action === 'resync') {
      pendingAction = 'resync' // 升级
      pendingResyncGen = refreshSeq // 帧到达时代的代次快照（恢复结算时判 happens-before）
    } else {
      // F1（rev 第十轮）：digest 因果独立留痕——即使 pendingAction 已被旧
      // resync 占据（共享合并定时器）也必须记录到达代次；否则该 digest 的
      // 存在无痕，恢复结算吸收旧 resync 时被连带丢弃。
      pendingRefreshGen = refreshSeq
      if (pendingAction === null) pendingAction = 'refresh'
    }
    if (digestTimer !== null) return // 已在窗口内 → 合并
    // P6：auxiliary 退避感知——窗口至少推到退避到期（F1 因果留痕不丢，仅延后执行）。
    let wait = Math.max(0, REFRESH_THROTTLE_MS - (Date.now() - lastFetchAt))
    const backoffRem = auxBackoffUntil - Date.now()
    if (backoffRem > wait) wait = backoffRem
    digestTimer = setTimeout(fireDigestTimer, wait)
  }

  /** digest 共享定时器实体（P6 从内联箭头抽出：退避被延长时可自重排）。 */
  function fireDigestTimer(): void {
    {
      const rem = auxBackoffUntil - Date.now()
      if (rem > 0) {
        // P6：调度后退避被延长（新 503）→ 自重排到新到期点，pending 动作保留。
        digestTimer = setTimeout(fireDigestTimer, rem + 50)
        return
      }
      digestTimer = null
      // F1（rev 第七/八轮）：resync 是更高优先级的权威动作——最迟本节流窗口
      // 到期时必须能接管在途的任何首页拉取/旧恢复（loading/refreshing/
      // recovering），不再无界等待其 finally（无 AbortSignal，永不结算的请求
      // 会阻塞断网重连恢复出口——含病态挂起的旧恢复）。接管即 resyncRecovery：
      // 入口 bumpSeq 同步作废在途请求（晚到响应被代次校验丢弃、其 finally
      // 所有权检查跳过闸门释放）。新 resync 帧代表新代次权威事件（又一次
      // 断网重连），不是旧恢复的重复。
      if (
        pendingAction === 'resync' &&
        (loading.value || refreshing.value || recovering.value)
      ) {
        pendingAction = null
        pendingDigest = false // 恢复覆盖待补偿 digest（合并：恢复后不重复刷新）
        void resyncRecovery()
        return
      }
      // F2（rev 第六轮）：普通 digest 在权威加载在途时维持合并等待——由在途
      // 操作的结算 finally 消费（防刷新饥饿/请求堆积）。
      if (loading.value || refreshing.value || recovering.value) {
        pendingDigest = true // 权威加载在途：完成后补偿（保留 pendingAction）
        return
      }
      const act = pendingAction
      pendingAction = null
      // resync（含 !loaded——unloaded 恢复路径）统一走 resyncRecovery：结算
      // 含 consumePending('resync') → pendingBarrier 补发（rev-1 BLOCK1；
      // 旧「!loaded → loadInitial」分支会把 resync 结算吞成 list 语义）。
      if (act === 'resync') void resyncRecovery()
      else if (!loaded) void loadInitial() // 初始曾失败 → 帧驱动整页重试
      else void refresh()
    }
  }

  /**
   * 权威加载结算后的补偿调度。
   *  settled='resync'（恢复结算，成功/失败同规——finally 单点）：resync 与
   *   digest 的到达因果（gen 快照）**分别判定、互不连带**（rev 第十轮 F1）：
   *   - resync：pendingAction==='resync' 且 pendingResyncGen >= settledGen
   *    （帧在恢复启动后/同代次到达=新权威事件）→ 必须执行 trailing 恢复 B；
   *    < → 吸收（恢复请求晚于帧，已覆盖其语义——仅「帧挂起后直调恢复接管」场景）。
   *   - digest：pendingRefreshGen >= settledGen（digest 在恢复请求启动后到达
   *    → 恢复响应不保证含其数据）→ **必须保留并补偿一次 refresh**；
   *    < → 一并吸收（恢复已覆盖）。
   *   - 需 trailing 恢复时不再另补 refresh（恢复 ⊇ 刷新：B 的请求晚于 digest
   *    到达，覆盖之）。全部吸收 → 撤销共享定时器即可。
   *  其余（settled='list'）：pendingDigest 挂起 → 补偿一次（合并语义不变）。
   */
  function consumePending(settled: 'resync' | 'list' = 'list', settledGen = 0): void {
    if (settled === 'resync') {
      let next: 'resync' | 'refresh' | null = null
      if (pendingAction === 'resync' && pendingResyncGen >= settledGen) next = 'resync'
      else if (pendingRefreshGen !== 0 && pendingRefreshGen >= settledGen) next = 'refresh'
      pendingAction = null
      pendingDigest = false
      pendingRefreshGen = 0 // 因果已判定，结算完毕（补偿分支经 scheduleRefresh 重快照）
      cancelDigestTimer() // 撤销共享定时器（其挂起因果已全部结算；trailing 分支重设）
      if (next !== null) scheduleRefresh(next)
      // Q1（question-sync）：resync 结算（成功/失败同规——失败恢复没满足任何
      // 事件，与上面 pendingResyncGen 快照判定同理）补发挂起的 barrier 读，
      // 否则 barrier 场景饿死：原 bug 里消息层正好停在「resync 失败 → 页面
      // 陈旧」状态，question 终稿行必须仍能落地。
      if (pendingBarrier !== null) {
        const barrier = pendingBarrier
        pendingBarrier = null
        void runBarrierRead(barrier.kind, barrier.hintMessageID)
      }
      return
    }
    if (!pendingDigest) return
    pendingDigest = false
    const action = pendingAction
    pendingAction = null
    scheduleRefresh(action ?? 'refresh')
  }

  function onDigest(payload: DigestPayload): void {
    // Phase A→B（slimapi 4.11.0 messagesRevision）：带 revision 的本会话帧走
    // 差分去重——仅前进（rev > 已见）才分发，重复/回退忽略，消化完即返回；
    // 无 revision 键（旧 sidecar / session-only digest）→ 旧语义分支（但
    // SYNCED 时同样差分优先）。
    const rev = payload.messagesRevision
    if (typeof rev === 'number' && payload.sessionID === sessionId.value) {
      if (rev > lastSeenRevision) {
        lastSeenRevision = rev
        dispatchSyncTrigger() // 状态机分发：SYNCED 差分 / NO_TOKEN、DEGRADED 全量 / 在途合并尾随
      }
      return
    }
    if (payload.sessionID !== sessionId.value) return // 他会话忽略
    // 旧语义降级（无 revision 键）：SYNCED 时差分优先（有 token 走 fetchDelta
    // 而非全量），其余状态维持全量节流路径。
    dispatchSyncTrigger()
  }

  function onResync(): void {
    // 服务端重启边界的客户端镜像：revision 进程级单调、不跨重启比较——resync
    // 即「连续性断裂 + 权威恢复」信号，先复位水位再调度（否则新进程从低位
    // 重新计数的 revision 会被 rev > lastSeenRevision 判回退吞掉 → 漏刷新）。
    lastSeenRevision = -1
    // Q3：可见会话 continuity resync 即时恢复——退避窗外**零延迟** coalesce
    // 一次 resyncRecovery（queueMicrotask 级合并：同批帧合一）；退避窗内降级
    // 回 scheduleRefresh('resync')（退避感知路径照旧，C3 落点）。
    if (inAuxBackoff()) {
      scheduleRefresh('resync')
      return
    }
    // 先同步落 pendingAction='resync'（对同批后续 syncAfterBarrier 入口可见
    // → barrier 立即挂起，不被恢复 bump 作废后在途空转）；microtask 分发时
    // 吸收（恢复 ⊇ 刷新/恢复，与 fireDigestTimer 接管分支同规）。
    pendingAction = 'resync'
    pendingResyncGen = refreshSeq
    if (resyncMicrotaskQueued) return // 同批合并：本帧归入已排队的恢复
    resyncMicrotaskQueued = true
    const queuedEpoch = epoch
    const queuedSid = sessionId.value // rev-1 建议①：session watcher 默认异步
    // flush——epoch 递增晚于 sessionId 变更。同时捕获排队时会话，分发时比对，
    // 避免切换窗口向新 SID 发旧因果请求。
    queueMicrotask(() => {
      resyncMicrotaskQueued = false
      // 会话切换 / 作用域终结后排队的分发直接丢弃（新会话由 watcher 的
      // loadInitial 覆盖；旧会话的恢复不再有意义）。
      if (scopeDisposed || epoch !== queuedEpoch || sessionId.value !== queuedSid) return
      // 吸收挂起的调度因果：本恢复发起晚于帧到达，覆盖其语义（与
      // consumePending('resync') / fireDigestTimer 接管分支同一套字段），
      // 并撤销共享定时器（其挂起因果已全部结算）。
      pendingAction = null
      pendingDigest = false
      pendingRefreshGen = 0
      cancelDigestTimer()
      // rev-1 BLOCK1：统一入口 resyncRecovery（含 !loaded 分支——作废在途
      // 初始请求 + resync 结算语义），不再经 loadInitial（防重入守卫吞分发、
      // 结算不含 pendingBarrier 补发）。
      void resyncRecovery()
    })
  }

  function resetForNewSession(): void {
    epoch += 1
    cancelDigestTimer()
    stopCatchUp() // T5：会话切换 → 清兜底对账 interval
    cancelLiveClosure() // β 二轮 BLOCK-A：/full 收口读随会话域废止（尾随触发 resolve(null)）
    pendingDigest = false
    pendingAction = null
    pendingResyncGen = 0
    pendingRefreshGen = 0
    // Q1：barrier 状态随会话终结（在途链由 barrierChain/epoch 双校验终止）。
    cancelBarrierRetry()
    barrierChain += 1
    pendingBarrier = null
    barrierPending = false
    activeBarrierHint = undefined // BLOCK3/rev-2：继承源随会话域终结
    barrierPendingHint = undefined // rev-2 BLOCK2：requirement 记录随会话域终结
    questionBarrierKeys.clear()
    lastSeenRevision = -1 // 新会话从零观察 revision（进程级单调不跨会话延续）
    // P1：新会话差分状态从零（token Map 不清——key 自带域隔离，切回可续）。
    syncState = 'NO_TOKEN'
    deltaEpoch += 1 // 在途旧差分所有权废止（同 bumpSeq）：finally 因序列号失配零触碰
    deltaInFlight = false
    pendingDelta = false
    deltaFailCount = 0
    sinceBlocked = false
    midIndex = null
    pendingRecoveryCtx = null
    loaded = false
    pagedDeep = false
    pagesLoaded = 0
    nextCursor = null
    messages.value = []
    expanded.value = new Set()
    expanding.value = new Set()
    expandingSeq.clear()
    expandErrors.value = {}
    hasMore.value = false
    error.value = null
    recoveryError.value = null
    loading.value = false
    loadingMore.value = false
    refreshing.value = false
    recovering.value = false
  }

  watch(sessionId, () => {
    resetForNewSession()
    void loadInitial()
  })

  onScopeDispose(() => {
    cancelDigestTimer()
    stopCatchUp() // T5：组件卸载 → 清兜底对账 interval
    cancelLiveClosure() // β 二轮 BLOCK-A：作用域终结 → 废止 /full 收口读与尾随触发
    // Q3：排队的即时恢复分发弃用。
    scopeDisposed = true
    // Q1：barrier 状态随作用域终结（在途链由 barrierChain/epoch 双校验终止）。
    cancelBarrierRetry()
    barrierChain += 1
    pendingBarrier = null
    barrierPending = false
    activeBarrierHint = undefined // BLOCK3/rev-2：继承源随作用域终结
    barrierPendingHint = undefined // rev-2 BLOCK2：requirement 记录随作用域终结
    questionBarrierKeys.clear()
  })

  // 创建即冷启动拉取（与 useDirectories 同款；ready 门控由集成层负责）。
  void loadInitial()

  return {
    messages,
    loading,
    loadingMore,
    refreshing,
    recovering,
    error,
    recoveryError,
    hasMore,
    expanded,
    expanding,
    expandErrors,
    authorityWrite,
    authorityRequestSeq,
    loadInitial,
    loadMore,
    refresh,
    refreshImmediate,
    expandMessage,
    fetchFullForLiveClosure, // β（修订六终态收口）：live 消息 /full 对账读
    adoptLiveClosureFull, // CQ-003：handover 前把 closure /full 终稿原位替换进列表
    onDigest,
    onResync,
    syncAfterBarrier,
    onQuestionSettled,
    retireBarrierHint,
    retryRecovery,
  }
}

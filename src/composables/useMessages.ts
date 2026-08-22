/**
 * 消息主视图 composable（M1，mvp-plan §4 屏 2 + §8 M1 出口）。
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
 *    同 useDirectories/useRecentSessions 的 trailing 合并模式）；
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
 *    loadingMore / refreshing / expanding / expandingSeq / recovering；
 *    调用方随后各自重新占用所需闸门）。此后任何在途旧请求：响应落地被
 *    (gen, seq) 校验整包丢弃零副作用（含失败分支）；
 *  - 代次跟随者（loadMore / fetchAndSwapFull）：入口捕获当前代次、不切换；
 *    首页加载/刷新/恢复在途期间 loadMore 被守卫拒绝（loading / refreshing /
 *    recovering 任一为真——游标未稳）；旧翻页/旧 full 晚到一律按代次丢弃；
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
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { getMessageFull, getMessages, type MessagesQuery } from '../api/endpoints'
import type { DigestPayload, MessageSkeleton, Page } from '../api/protocol'

const PAGE_LIMIT = 50
/** 首开分页：loadInitial 首屏一次取 100 条（服务端 messages limit 上限 200，
 *  100 为首开体验与载荷的折中），滚到底经 loadMore（before 游标，body
 *  nextCursor）继续向旧翻页。loadMore 与 refresh/resyncRecovery 首页仍用
 *  PAGE_LIMIT（drain 预算与首页刷新深度不变）。 */
const INITIAL_LIMIT = 100
const REFRESH_THROTTLE_MS = 5_000
/** T5 兜底对账间隔：覆盖 message.removed 不进 digest 与 SSE 断连两盲区。 */
const CATCH_UP_INTERVAL_MS = 60_000
const DIR_MISSING_LIST_MSG = '缺少会话目录，无法加载消息'
const DIR_MISSING_FULL_MSG = '缺少会话目录，无法加载全文'

export interface UseMessagesOptions {
  /** 会话工作目录（运行时空串/缺失由 dirOrFail 拦截）。 */
  directory?: Ref<string>
  /** 服务端在预算内展开首页/分页 placeholder；失败时首屏一次性回退 skeleton。 */
  serverMerge?: boolean
  /** 权威首页/冷启动结算后的通知；不改变既有加载语义，仅供交接补偿。 */
  onAuthoritySettled?: () => void
}

export type ImmediateRefreshResult =
  | { status: 'refreshed'; freshIds: Set<string> }
  | { status: 'skipped-pending-resync' }
  | { status: 'failed' }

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
  /** SSE session.digest 帧入口（上层负责 JSON.parse frame.data）。 */
  onDigest(payload: DigestPayload): void
  /** SSE server.connected / resync 帧入口：节流后的权威冷启动恢复。 */
  onResync(): void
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

  /**
   * 代次切换原子点（统一策略）：自增 refreshSeq 作废一切在途旧请求，并同步
   * **归还全部旧代次闸门**——loading / loadingMore / refreshing / expanding /
   * expandingSeq / recovering。调用方（代次切换者：loadInitial / refresh /
   * resyncRecovery）随后各自重新占用所需闸门；旧请求的 finally 按所有权
   * 校验跳过释放——永不结算的旧请求不再永久占用任何闸门。
   */
  function bumpSeq(): number {
    const seq = ++refreshSeq
    loading.value = false
    loadingMore.value = false
    refreshing.value = false
    recovering.value = false
    expanding.value = new Set()
    expandingSeq.clear()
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

  /** T5：启动兜底对账 interval（会话稳定后每 60s 一次背景条件对账）。 */
  function startCatchUp(): void {
    stopCatchUp()
    catchUpTimer = setInterval(() => {
      void catchUpPoll()
    }, CATCH_UP_INTERVAL_MS)
  }

  /** T5：停止兜底对账 interval。 */
  function stopCatchUp(): void {
    if (catchUpTimer !== null) {
      clearInterval(catchUpTimer)
      catchUpTimer = null
    }
  }

  /**
   * T5：兜底对账（60s interval tick）。跳过繁忙期（已有刷新/恢复在途），
   * 复用 refresh 路径走既有代次闸门落地。覆盖 message.removed 不进 digest
   * 与 SSE 断连两盲区。
   */
  async function catchUpPoll(): Promise<void> {
    if (loading.value || refreshing.value || recovering.value) return
    // 目录缺失：对账无意义，跳过（F3 fail-closed 不报错）
    const dir = dirOrFail('catchUpPoll')
    if (dir === null) return
    const gen = epoch
    const seq = refreshSeq
    try {
      const page = await getMessages(sessionId.value, { limit: PAGE_LIMIT, directory: dir })
      if (gen !== epoch || seq !== refreshSeq) return
      // 与当前首页末 PAGE_LIMIT 条比对 id 集：全同 → 无变更，跳过落地
      const tailStart = Math.max(0, messages.value.length - PAGE_LIMIT)
      const current = new Set<string>()
      for (let i = tailStart; i < messages.value.length; i++) {
        const id = midOf(messages.value[i])
        if (id !== undefined) current.add(id)
      }
      const fresh = new Set<string>()
      for (const m of page.items) {
        const id = midOf(m)
        if (id !== undefined) fresh.add(id)
      }
      if (current.size === fresh.size && [...current].every((id) => fresh.has(id))) {
        return // 304 等价：视图零变更
      }
      // 200 等价：有变更 → 走 refresh 闸门落地（bumpSeq + mergeFirstPage）
      await refresh()
    } catch {
      // 对账失败静默（网络瞬断不污染 error）
    }
  }

  /**
   * 锚点合并（digest 路径专用）：fresh（最新首页）+ 旧列表中「比 fresh 最旧
   * 重叠消息更旧」的部分（深层翻页数据）。已展开消息按 id 用旧 full 对象替换
   * fresh skeleton（digest = 增量追加语义，已展开内容不回退；删除走 resync）。
   * 无重叠（如一次性涌入 >50 条新消息）→ 全量保留旧列表在前（旧消息更旧）。
   */
  function mergeFirstPage(fresh: MessageSkeleton[], replaceExpandedID?: string): MessageSkeleton[] {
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
  function applyOlderPage(page: Page<MessageSkeleton>): void {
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
    // 首开分页：首屏 = INITIAL_LIMIT=100；loadMore 仍按 PAGE_LIMIT 预算向旧翻页。
    const q: MessagesQuery = { ...messagesQuery(dir), limit: INITIAL_LIMIT }
    try {
      let page: Page<MessageSkeleton>
      try {
        page = await getMessages(sessionId.value, q)
      } catch (err) {
        // serverMerge 仅在首屏 loadInitial 的这一次请求失败时回退；
        // 复用同一 (gen, seq)，且后续调用仍按 serverMerge=true 乐观重试。
        if (opts?.serverMerge !== true || gen !== epoch || seq !== refreshSeq) throw err
        page = await getMessages(
          sessionId.value,
          { ...messagesQuery(dir, undefined, false), limit: INITIAL_LIMIT },
        )
      }
      if (gen !== epoch || seq !== refreshSeq) return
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
      applyOlderPage(page)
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
      messages.value = mergeFirstPage(page.items)
      if (!pagedDeep) {
        // 从未深翻页：首页游标随最新快照更新；已深翻页则保留深层游标。
        nextCursor = page.nextCursor
        hasMore.value = page.nextCursor !== null
      }
      loaded = true
      error.value = null
      // 补偿消费在 finally 单点执行（成功/失败两路统一，合并语义）。
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return
      error.value = errMsg(err) // 刷新失败不动列表（stale-but-valid）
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
      messages.value = mergeFirstPage(page.items, replaceExpandedID)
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
   * full 拉取 + 原位替换（expandMessage 与 resync 重验证共用；无防重闸——闸在上游）。
   * F1（rev 第四轮）：入口捕获代次；await 返回后、**任何状态突变前**
   * （写 expanded / messages / expandErrors——含失败分支）校验代次未变，
   * 变则整包静默丢弃零副作用。恢复内部重验证在恢复 bumpSeq 之后发起，
   * 天然绑定恢复代次——并发 loadInitial 作废恢复时，其 full 响应晚到即被丢弃。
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
      expanded.value = new Set(expanded.value).add(mid)
      const idx = messages.value.findIndex((m) => midOf(m) === mid)
      if (idx !== -1) {
        const next = messages.value.slice()
        next[idx] = full // full 整体替换 skeleton（parts 含全量文本）
        messages.value = next
      }
    } catch (err) {
      if (gen !== epoch || seq !== refreshSeq) return // stale 失败同样零副作用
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
    const prevExpanded = new Set(expanded.value)
    const anchor = pendingRecoveryCtx?.anchor ?? midOf(messages.value[0]) // drain 覆盖目标
    // 之前页深 = 预算上限（loadInitial 的 100 条首屏已折算为 2 页，drain 不截断）
    const pageCap = pendingRecoveryCtx?.pageCap ?? Math.max(1, pagesLoaded)
    pendingRecoveryCtx = { anchor, pageCap } // 失败后保留供重试复用
    recovering.value = true
    recoveryError.value = null
    lastFetchAt = Date.now()
    try {
      const first = await getMessages(sessionId.value, messagesQuery(dir))
      if (gen !== epoch || seq !== refreshSeq) return
      messages.value = first.items // 权威首页整体替换（无锚点合并）
      nextCursor = first.nextCursor
      hasMore.value = first.nextCursor !== null
      pagesLoaded = 1
      let covered = anchor !== undefined && first.items.some((m) => midOf(m) === anchor)
      while (!covered && pagesLoaded < pageCap && nextCursor !== null) {
        const page = await getMessages(sessionId.value, messagesQuery(dir, nextCursor))
        if (gen !== epoch || seq !== refreshSeq) return
        applyOlderPage(page)
        if (anchor !== undefined && page.items.some((m) => midOf(m) === anchor)) covered = true
      }
      pagedDeep = pagesLoaded > 1
      loaded = true
      error.value = null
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
    } finally {
      // 所有权释放：仅当前代次持有时清 recovering 并补偿调度（stale 恢复的
      // finally 不得误清接管者的标志——其闸已在接管者的 bumpSeq 归还）。
      if (gen === epoch && seq === refreshSeq) {
        recovering.value = false
        // F1（rev 第九轮）：按 gen 判定挂起的 resync 帧——帧先于本恢复启动
        //（gen < seq）→ 吸收（本恢复已覆盖）；帧在启动后/同代次到达（>=）→
        // **必须** trailing 恢复（新权威事件；成功与失败同规——失败恢复没满足
        // 任何事件）。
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
    const wait = Math.max(0, REFRESH_THROTTLE_MS - (Date.now() - lastFetchAt))
    digestTimer = setTimeout(() => {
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
      if (!loaded) void loadInitial() // 初始曾失败 → 帧驱动整页重试
      else if (act === 'resync') void resyncRecovery()
      else void refresh()
    }, wait)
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
      return
    }
    if (!pendingDigest) return
    pendingDigest = false
    const action = pendingAction
    pendingAction = null
    scheduleRefresh(action ?? 'refresh')
  }

  function onDigest(payload: DigestPayload): void {
    if (payload.sessionID !== sessionId.value) return // 他会话忽略
    scheduleRefresh('refresh')
  }

  function onResync(): void {
    scheduleRefresh('resync')
  }

  function resetForNewSession(): void {
    epoch += 1
    cancelDigestTimer()
    stopCatchUp() // T5：会话切换 → 清兜底对账 interval
    pendingDigest = false
    pendingAction = null
    pendingResyncGen = 0
    pendingRefreshGen = 0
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
    loadInitial,
    loadMore,
    refresh,
    refreshImmediate,
    expandMessage,
    onDigest,
    onResync,
    retryRecovery,
  }
}

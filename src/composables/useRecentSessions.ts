/**
 * 「近期任务」聚合（m4-plan §2 M4A + **B5b-1 v4 全局列表 + consumer 状态机**）：
 *
 * 双模式（模式判定 detectApiMode() + v4FeatureEnabled('globalSessions')，模块级缓存）：
 * - **v4 全局模式**（selectedWireVersion===4 且能力键 true）：单次全局
 *   `getSessions({parent:'none', limit:500})` 起步 + cursor 续页；客户端按
 *   normalizeDirKey(item.directory) 分组 → 各收藏组 top-N + 全局 RECENT 合并
 *   （desc(time.updated),desc(id) 平局规则不变）；getSessionStatus() 全局一次
 *   （B5a-4）。**绝不携带 directory 参数**（v4 → 400 directory_retired_in_v4）。
 * - **legacy 扇出模式**（v2 / v3——含 §5.3 回滚开关降回 v3）：并收藏目录
 *   getSessions(directory=)（服务端 v3 无单目录上限，2026-08-19 实测；客户端
 *   不自设 limit），行为与 B5a 现状逐字节一致。
 *
 * ## v4 consumer 状态机（工单 §2.2 B5b-1 ③ 冻结判据，逐条实现）
 * ① **精确判据**：精确 count/空组判定仅 `complete===true && degraded!==true`
 *   （precise）后成立；所有收藏组已满 top-N 可提前停（免拉剩余页）；任一组
 *   不足 N → cursor 续读到精确终点（nextCursor===null / complete）。
 * ② **页数硬上限 5 页**（≤2500 行）：未 complete → 未满组标 partial +
 *   hasMore（UI「加载更多」入口，loadMore() 手动续拉，不复用自动循环）。
 * ③ **cursor 三分支**：
 *   - 503 auxiliary_unavailable（带 cursor 续拉时）→ 清 cursor 取无 cursor
 *     降级页（§4.2 Class A → 200+degraded:true）+ degraded + partial +
 *     **不清零未覆盖收藏组**（此前累积条目按 id 去重保留，空组不判「无会话」）；
 *   - 400 invalid_cursor → 丢 cursor 重拉首页 + 指数退避防循环（R9：250ms *
 *     2^(n-1)，上限 3 次）；退避上限后降级为无 cursor 全量 limit=500 单页；
 *   - 正常 → nextCursor 续拉。
 * ④ **首屏直接 degraded**（200+degraded:true）：不判精确空组、不精确计数；
 *   degraded 旗标暴露给视图层（「数据源降级，排序可能非全局精确」/
 *   「数据可能不完整」文案）。
 * ⑤ **组内三分类**（视图层结合 /directories 数据）：无会话（precise 后为空）/
 *   继续加载（未 complete）/ 不可用未知（/directories 缺失或请求失败——统一
 *   状态，无逐目录授权数据源，§5.3）。
 *
 * 数据所有权（M4A-001，F4 跨目录模式；B5b-1 失败面从「目录扇出」改为
 * 「全局请求」语义）：sessions/statuses/partial 只属于最近一次**成功落地**的
 * 收藏集（normalize 键集合签名）。收藏集变化的新代拉取发起时立即清空旧代
 * 数据（诚实空 + loading）；新代全部失败 → 保留清空态并置 error；同一收藏集
 * 的刷新失败 → 保留旧列表 + error（面板不空白）。
 *
 * 刷新触发：收藏集变化 → 立刻重拉（取消在途 trailing timer，M4A-002）；
 * digest / resync → 5s trailing 节流。statuses 键 `directory\0sid`（M4A-003；
 * v4 全局模式下用 item 自身 directory 组键）；activityByKey（N2 活动排序）
 * 从全局数据（截断前快照）派生。
 *
 * B2（rev-cgpt）：`sessions`（全局 RECENT top-N）仅供近期列表消费；项目展开
 * 数据源改用 `projectGroups`（normalizeDirKey → 完整已加载分组，不截断）；
 * `partial` 键统一 normalizeDirKey，且「成功但可能被分页/合并上限截断」也算不完整。
 */
import { computed, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import { ApiError } from '../api/client'
import { getSessions, getSessionStatus, isGlobalSessionsMode } from '../api/endpoints'
import type { DigestPayload, SessionSkeleton, SessionStatusEntry, SessionsPage } from '../api/protocol'
import { normalizeDirKey } from './useProjectFavorites'
import { lookupSidDirectory, recordSidDirectory } from './sidDirectoryCache'
import { fetchSessionSkeletonCached } from './skeletonFetchCache'

/** 权威判定：status 精确等于 'busy' 或 'idle'（与 useSessionList 同款）。 */
function isAuthoritativeStatus(status: string | undefined): boolean {
  return status === 'busy' || status === 'idle'
}

const THROTTLE_MS = 5_000
const RECENT_TOP = 10

/* ---------------- v4 全局模式常量（工单 §2.2 B5b-1 ①②③） ---------------- */

/** 单页 limit（v4-contract §4.1 域 1..500；工单：默认取 500）。 */
const GLOBAL_PAGE_LIMIT = 500
/** 自动翻页硬上限 5 页（≤2500 行）；超限 partial + 手动「加载更多」。 */
const GLOBAL_PAGE_HARD_CAP = 5
/** invalid_cursor 丢 cursor 重拉首页的最大重试次数（R9 指数退避防循环）。 */
const CURSOR_RETRY_MAX = 3
/** invalid_cursor 指数退避基数（ms）：base * 2^(attempt-1)。 */
const CURSOR_RETRY_BASE_MS = 250
/**
 * 任务 2（changed-refinement）：global changed 定向精拉目标数上限。与
 * useSessionList 的 CHANGED_DISCOVERY_LIMIT 保持一致——wire=4 契约下 changed
 * 恒单元素，聚合形状（未来预留）超过该阈值即回退全量刷新，防打爆单查。
 */
const CHANGED_DISCOVERY_LIMIT = 20

export interface UseRecentSessionsOptions {
  favorites: Ref<string[]>
  /** 合并后保留条数（缺省 10；两模式共用——v4 各收藏组 top-N 同值）。 */
  top?: number
}

export interface UseRecentSessionsReturn {
  sessions: Ref<SessionSkeleton[]>
  /** 跨目录状态表：键 `directory\0sid`（M4A-003；v4 全局模式用 item 自身 directory）。 */
  statuses: Ref<Record<string, SessionStatusEntry>>
  loading: Ref<boolean>
  error: Ref<string | null>
  /**
   * 未完整覆盖目录（B2 后统一 **normalizeDirKey 键**）：
   * - legacy = 请求失败目录（服务端 v3 无单目录上限，2026-08-19 实测；客户端不自设
   *   limit，页长不携带截断信息。若未来服务端引入上限，需恢复 limit 参数 + 截断披露）；
   * - v4 = 非精确态（!complete || degraded）下未满 top-N 的收藏组 + 触达全局翻页
   *   硬上限（capped，全局合并限制）时全部收藏组。
   */
  partial: Ref<string[]>
  /**
   * 请求失败目录的 normalizeDirKey 集合（仅 legacy 路径使用）。
   * v4 全局模式下恒为空——v4 全局模式生产禁用，列表完整性由 degraded/capped 表达。
   * 用于全局提示「列表可能不完整」的判据：degraded || failedDirs.length > 0。
   */
  failedDirs: Ref<string[]>
  /**
   * B2：项目展开数据源——按 normalizeDirKey 索引的**完整已加载**分组（不随全局
   * RECENT top-N 截断；v4 = 全局快照全量目录分组，legacy = 收藏扇出合并全量分组）。
   * 展开「已加载 N / 服务器有效 M」语义的 N 即分组长度（N<M → 可能不完整）。
   */
  projectGroups: ComputedRef<Record<string, SessionSkeleton[]>>
  /**
   * N2（rev-sgpt stage 复审)：收藏目录最近活动表（normalizeDirKey → max(time.updated)），
   * 从**截断前**的全量数据派生（v4 全局模式 = 全局累积快照；legacy = 收藏 merged）。
   */
  activityByKey: ComputedRef<Record<string, number>>
  /** v4 全局模式当前是否启用（false = legacy 扇出路径，行为与现状一致）。 */
  globalMode: Ref<boolean>
  /** v4：数据源降级（首屏 degraded / 503 降级页）→ 视图层「数据可能不完整」。 */
  degraded: Ref<boolean>
  /** T1（v4-adoption）：页级降级旗标（envelope degraded 透出；ContextTab sessionPageDegraded 数据源）。 */
  pageDegraded: Ref<boolean>
  /** v4：已到精确终点（最后一次续页 complete && !degraded；空组/精确计数判据）。 */
  precise: Ref<boolean>
  /** v4：触达页数硬上限（partial +「加载更多」入口；loadMore() 手动续拉）。 */
  hasMore: Ref<boolean>
  /** v4：收藏组数据（normalize 目录键 → 该目录非 archived 根会话 desc；Sidebar 收藏行数据源）。 */
  groupsByKey: Ref<Record<string, SessionSkeleton[]>>
  /** 立刻重拉（代次守卫内；收藏集空 → 清空状态）。取消在途节流 timer。 */
  refresh(): Promise<void>
  /** v4：手动续拉（「加载更多」；从已存 cursor 继续，累积去重；不复用自动循环）。 */
  loadMore(): Promise<void>
  /** digest 帧入口：消费 payload 内嵌 status + deleted 帧；directory 不可解析
   *  时跳过 status 写（不触发全量兜底）。三分支定向刷新见 T3。 */
  onDigest(payload: DigestPayload): void
  /** server.connected / resync 帧入口：与 digest 共用同一节流窗口。 */
  onResync(): void
}

function updatedTs(s: SessionSkeleton): number {
  const u = s.time?.updated
  if (typeof u !== 'string') return 0
  const t = Date.parse(u)
  return Number.isNaN(t) ? 0 : t
}

/** 合并排序（服务端 desc(time_updated),desc(id) 平局规则，两模式共用）。 */
function compareDesc(a: SessionSkeleton, b: SessionSkeleton): number {
  const d = updatedTs(b) - updatedTs(a)
  if (d !== 0) return d
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

/** 收藏集签名：normalize 键去重排序（顺序无关——MRU 头插不改变集合语义）。 */
function dirsSignature(dirs: string[]): string {
  return [...new Set(dirs.map(normalizeDirKey))].sort().join('\u0001')
}

/** v4 全局翻页一趟执行结果（runGlobalLoop）。 */
interface GlobalRunResult {
  /** 中途被新代次作废（不落地任何状态）。 */
  aborted: boolean
  /** 累积条目（跨页按 id 去重，后者覆盖前者）。 */
  items: SessionSkeleton[]
  /** 最后成功页 complete（best-effort：degraded 时不作精确判据）。 */
  complete: boolean
  /** 任一成功页 degraded:true，或经 503→无 cursor 降级页。 */
  degraded: boolean
  /** 触达页数硬上限（未 complete 而止；hasMore 依据）。 */
  capped: boolean
  /** 续拉游标（capped 时非 null；loadMore 起点）。 */
  cursor: string | null
}

export function useRecentSessions(opts: UseRecentSessionsOptions): UseRecentSessionsReturn {
  const top = opts.top ?? RECENT_TOP

  const sessions = ref<SessionSkeleton[]>([])
  /** N2：截断前全量快照（activityByKey 数据源；随 sessions 同代落地/清空）。 */
  const fullMerged = ref<SessionSkeleton[]>([])
  const statuses = ref<Record<string, SessionStatusEntry>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const partial = ref<string[]>([])
  /** 请求失败目录的 normalizeDirKey 集合（仅 legacy 路径使用；v4 恒空）。 */
  const failedDirs = ref<string[]>([])
  const globalMode = ref(false)
  const degraded = ref(false)
  /** T1（v4-adoption）：页级降级旗标——global 加载器解析 envelope degraded 透出，
   *  与 degraded 同源；独立暴露供 ContextTab 的 sessionPageDegraded prop 消费。 */
  const pageDegraded = ref(false)
  const precise = ref(false)
  const hasMore = ref(false)
  /** v4 收藏组（normalize 键 → desc 会话数组）。 */
  const groupsByKey = ref<Record<string, SessionSkeleton[]>>({})

  /** 代次守卫：每次 refresh/loadMore 自增；收藏集变化在途的旧响应按代次丢弃。 */
  let gen = 0
  let pendingRefresh = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFetchAt = 0
  /** 最近一次成功落地的收藏集签名（数据所有权判据，M4A-001）。 */
  let lastSuccessKey: string | null = null
  /** v4 续拉状态（跨 loadMore 保留；refresh 重置）。 */
  let globalCursor: string | null = null
  let globalItems: SessionSkeleton[] = []
  /** T3：per-dir trailing 节流状态（收藏目录定向刷新）。 */
  const dirTimers: Record<string, ReturnType<typeof setTimeout>> = {}
  const dirLastFetch: Record<string, number> = {}

  /** 取消在途 trailing timer（强制 refresh 前置，M4A-002）。 */
  function cancelScheduled(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingRefresh = false
  }

  /** T3：取消全部定向刷新 timer（full refresh / dispose 前置）。 */
  function cancelAllDirTimers(): void {
    for (const k of Object.keys(dirTimers)) {
      clearTimeout(dirTimers[k])
      delete dirTimers[k]
    }
  }

  /** 清空全部落地状态（收藏集空 / 新代解绑，M4A-001；含 v4 旗标）。 */
  function clearData(): void {
    sessions.value = []
    fullMerged.value = []
    statuses.value = {}
    partial.value = []
    failedDirs.value = []
    groupsByKey.value = {}
    degraded.value = false
    precise.value = false
    hasMore.value = false
  }

  /**
   * ③ 停止规则：所有收藏组的非 archived 条目均 ≥ top-N → 提前停（免拉剩余页；
   * 全局排序 desc(time_updated) 下组内前 N 条已入累积，RECENT top-N 亦已确定）。
   */
  function allGroupsFull(items: SessionSkeleton[], dirs: string[]): boolean {
    const need = new Set(dirs.map(normalizeDirKey))
    if (need.size === 0) return true
    const have = new Map<string, number>()
    for (const s of items) {
      // F2 会话定义收紧：归档 / subagent（parentID 非空）不计入「会话」。
      if (s.time?.archived || s.parentID) continue
      const k = normalizeDirKey(s.directory)
      have.set(k, (have.get(k) ?? 0) + 1)
    }
    for (const k of need) {
      if ((have.get(k) ?? 0) < top) return false
    }
    return true
  }

  /**
   * v4 全局 cursor 翻页循环（③ 三分支 + ①② 冻结判据）：
   * - 正常页：累积（Map 按 id 去重，后者覆盖）→ complete 止 / 组满提前停 /
   *   nextCursor 续拉；页数触硬上限 → capped。
   * - 503 auxiliary_unavailable（带 cursor 时）：清 cursor 取无 cursor 降级页
   *   （§4.2 Class A）；已累积数据保留（不清零未覆盖收藏组）。
   * - 400 invalid_cursor：丢 cursor 重拉首页 + 指数退避（R9）；重试超上限 →
   *   降级为无 cursor 全量 limit=500 单页。
   * - 其余错误：上抛（整体失败语义，M4A-001/004 框架沿用）。
   * 代次守卫：每个 await 后检查，新代已发 → aborted 返回，不落地状态。
   */
  async function runGlobalLoop(
    myGen: number,
    start: { items?: SessionSkeleton[]; cursor?: string } = {},
  ): Promise<GlobalRunResult> {
    const byId = new Map<string, SessionSkeleton>()
    for (const s of start.items ?? []) byId.set(s.id, s)
    let pages = 0
    let cursor: string | undefined = start.cursor
    let degradedAny = false
    let completeFlag = false
    let capped = false
    let cursorRetries = 0
    for (;;) {
      if (pages >= GLOBAL_PAGE_HARD_CAP) {
        capped = true
        break
      }
      let page: SessionsPage
      try {
        page = await getSessions({ parent: 'none', limit: GLOBAL_PAGE_LIMIT, cursor })
      } catch (err) {
        if (myGen !== gen) {
          return { aborted: true, items: [], complete: false, degraded: false, capped: false, cursor: null }
        }
        if (
          err instanceof ApiError &&
          err.code === 'auxiliary_unavailable' &&
          cursor !== undefined
        ) {
          // ③ 503 分支：清 cursor 取无 cursor 降级页；累积保留（不清零未覆盖组）。
          degradedAny = true
          cursor = undefined
          continue
        }
        if (err instanceof ApiError && err.code === 'invalid_cursor' && cursor !== undefined) {
          cursorRetries += 1
          if (cursorRetries > CURSOR_RETRY_MAX) {
            // R9 退避上限：降级为无 cursor 全量 limit=500 单页。
            const single = await getSessions({ parent: 'none', limit: GLOBAL_PAGE_LIMIT })
            if (myGen !== gen) {
              return { aborted: true, items: [], complete: false, degraded: false, capped: false, cursor: null }
            }
            for (const s of single.items) byId.set(s.id, s)
            if (single.degraded === true) degradedAny = true
            completeFlag = single.complete
            capped = !single.complete
            cursor = single.nextCursor ?? undefined
            break
          }
          // 指数退避（250ms * 2^(n-1)）→ 丢 cursor 重拉首页（清空累积，重新开始）。
          await new Promise((resolve) => setTimeout(resolve, CURSOR_RETRY_BASE_MS * 2 ** (cursorRetries - 1)))
          if (myGen !== gen) {
            return { aborted: true, items: [], complete: false, degraded: false, capped: false, cursor: null }
          }
          cursor = undefined
          byId.clear()
          pages = 0
          continue
        }
        throw err
      }
      if (myGen !== gen) {
        return { aborted: true, items: [], complete: false, degraded: false, capped: false, cursor: null }
      }
      pages += 1
      for (const s of page.items) byId.set(s.id, s)
      if (page.degraded === true) degradedAny = true
      if (page.complete) {
        completeFlag = true
        cursor = page.nextCursor ?? undefined
        break
      }
      if (allGroupsFull([...byId.values()], opts.favorites.value)) {
        // ① 提前停：收藏组已满 top-N（游标留存备 loadMore 兜底）。
        cursor = page.nextCursor ?? undefined
        break
      }
      const next = page.nextCursor
      if (next === null || next === undefined || next === '') break
      cursor = next
    }
    return {
      aborted: false,
      items: [...byId.values()],
      complete: completeFlag,
      degraded: degradedAny,
      capped,
      cursor: cursor ?? null,
    }
  }

  /** v4 落地：分组/RECENT/状态旗标/partial/statuses（M4A-003：item 自身 directory 组键）。 */
  function settleGlobal(
    run: GlobalRunResult,
    statusMap: Record<string, SessionStatusEntry> | null,
    dirs: string[],
    myKey: string,
  ): void {
    globalItems = run.items
    globalCursor = run.capped ? run.cursor : null
    // F2 会话定义收紧（防御纵深）：服务端 parent='none' 为主过滤，客户端再剔除
    // archived / subagent（parentID 非空）——「只有未归档的 primary 会话才称为会话」。
    const nonArchived = run.items.filter((s) => !s.time?.archived && !s.parentID)
    // 客户端分组：normalize 目录键（工单 §2.2 B5b-1 ②）。
    const groups: Record<string, SessionSkeleton[]> = {}
    for (const s of nonArchived) {
      const k = normalizeDirKey(s.directory)
      ;(groups[k] ??= []).push(s)
    }
    for (const k of Object.keys(groups)) groups[k].sort(compareDesc)
    const favKeys = new Set(dirs.map(normalizeDirKey))
    const favGroups: Record<string, SessionSkeleton[]> = {}
    for (const k of favKeys) {
      if (groups[k] !== undefined) favGroups[k] = groups[k]
    }
    groupsByKey.value = favGroups
    // RECENT 合并：收藏目录会话合并 desc 取 top（语义保留）。
    const favSessions = nonArchived.filter((s) => favKeys.has(normalizeDirKey(s.directory)))
    favSessions.sort(compareDesc)
    fullMerged.value = nonArchived // N2：截断前全局快照（activity 从全局数据派生）
    sessions.value = favSessions.slice(0, top)
    // v4 状态旗标（③④ 冻结判据暴露）。
    degraded.value = run.degraded
    pageDegraded.value = run.degraded
    precise.value = run.complete && !run.degraded
    hasMore.value = run.capped
    // partial（B2：键统一 normalizeDirKey）：非精确态（!complete || degraded）下
    // 未满 top-N 的收藏组（含未覆盖空组——503 降级页「不清零未覆盖收藏组」的披露面）；
    // 触达全局翻页硬上限（capped，全局合并限制）→ 所有收藏组都可能未读全，一并披露。
    const partialDirs: string[] = []
    if (!run.complete || run.degraded || run.capped) {
      for (const d of dirs) {
        const key = normalizeDirKey(d)
        if (run.capped || (favGroups[key]?.length ?? 0) < top) partialDirs.push(key)
      }
    }
    partial.value = partialDirs
    // v4 全局模式：failedDirs 恒空（列表完整性由 degraded/capped 表达）。
    failedDirs.value = []
    // statuses：全局单次 status（B5a-4）映射收藏组条目；失败静默降级（{}）。
    const statusOut: Record<string, SessionStatusEntry> = {}
    if (statusMap !== null) {
      for (const s of favSessions) {
        const entry = statusMap[s.id]
        if (entry !== undefined) {
          statusOut[`${s.directory}\u0000${s.id}`] = entry // M4A-003（v4：item 自身 directory）
        }
      }
    }
    statuses.value = statusOut
    lastSuccessKey = myKey
    error.value = null
  }

  /** v4：全局 status 单次拉取（失败静默 → null）。 */
  async function fetchStatus(): Promise<Record<string, SessionStatusEntry> | null> {
    try {
      return await getSessionStatus()
    } catch {
      return null // 徽标缺省即可，不阻塞会话列表
    }
  }

  /** v4 全局刷新（refresh 路径：从首页开始，重置累积）。 */
  async function refreshGlobal(myGen: number, myKey: string, dirs: string[]): Promise<void> {
    globalItems = []
    globalCursor = null
    const [run, statusMap] = await Promise.all([runGlobalLoop(myGen), fetchStatus()])
    if (myGen !== gen || run.aborted) return
    settleGlobal(run, statusMap, dirs, myKey)
  }

  /** v4 手动续拉（loadMore：从已存 cursor 续读，累积去重；不复用自动循环触发）。 */
  async function loadMoreGlobal(myGen: number, myKey: string, dirs: string[]): Promise<void> {
    const [run, statusMap] = await Promise.all([
      runGlobalLoop(myGen, { items: globalItems, cursor: globalCursor ?? undefined }),
      fetchStatus(),
    ])
    if (myGen !== gen || run.aborted) return
    settleGlobal(run, statusMap, dirs, myKey)
  }

  /** legacy 扇出路径（v2/v3——含 §5.3 开关降回 v3；行为与 B5a 现状一致）。 */
  async function refreshLegacy(myGen: number, myKey: string, dirs: string[]): Promise<void> {
    // v4 旗标复位（模式互斥；legacy 落地不含全局分组数据）。
    degraded.value = false
    precise.value = false
    hasMore.value = false
    groupsByKey.value = {}
    // 逐目录隔离失败：sessions 失败进 partial/error；全局 status 失败仅静默降级。
    const statusP = fetchStatus()
    const pagesP = Promise.all(
      dirs.map(async (d) => {
        try {
          const page = await getSessions({
            directory: d,
            roots: true, // 排除 subagent/task（v2 契约 §2）
            // 服务端 v3 无单目录上限（2026-08-19 实测），客户端不自设 limit；
            // 若未来服务端引入上限，需恢复 limit 参数 + 截断披露。
          })
          return { dir: d, page: { ok: true as const, items: page.items } }
        } catch (err) {
          return {
            dir: d,
            page: { ok: false as const, message: err instanceof Error ? err.message : String(err) },
          }
        }
      }),
    )
    const [results, status] = await Promise.all([pagesP, statusP])
    if (myGen !== gen) return // 收藏集已变（或新 refresh 已发）→ 在途作废
    const rawFailedDirs = results.filter((r) => !r.page.ok).map((r) => r.dir)
    const anyOk = rawFailedDirs.length < results.length
    if (!anyOk) {
      // 全部失败（M4A-001/M4A-004）：新收藏集 → 诚实空；同集刷新 → 保留旧列表。
      if (myKey !== lastSuccessKey) {
        sessions.value = []
        fullMerged.value = []
        statuses.value = {}
      }
      partial.value = []
      failedDirs.value = []
      const first = results.find((r) => !r.page.ok)
      error.value = first && !first.page.ok ? first.page.message : '近期任务拉取失败'
    } else {
      // 部分失败（M4A-004）：成功目录照常落地，失败目录进 partial 细提示。
      // B2 partial 语义（legacy）：仅含请求失败目录（服务端 v3 无单目录上限，
      // 2026-08-19 实测；客户端不自设 limit，页长不携带截断信息）。若未来服务端
      // 引入单目录上限，需恢复 limit 参数 + 截断启发式（items.length >= limit）。
      // failedDirs：仅记录请求失败目录（normalize 键），供全局提示「列表可能不完整」。
      const failedKeys = rawFailedDirs.map(normalizeDirKey)
      failedDirs.value = [...new Set(failedKeys)]
      partial.value = [...new Set(failedKeys)]
      error.value = null
      // 客户端收藏过滤（与 v4 路径同款不变量）：legacy 扇出按目录逐收藏拉取，
      // 服务端 directory 过滤仅是约定——非收藏/缺 directory 的会话在渲染前
      // 即被排除（新左栏按收藏目录分组落地，不存在「行渲染但目录无主」态）。
      // F2 会话定义收紧（防御纵深）：roots=true 为主过滤，客户端再剔除
      // archived / subagent（parentID 非空），与服务端参数失效时兜底。
      const favKeys = new Set(dirs.map(normalizeDirKey))
      const merged = results
        .flatMap((r) => (r.page.ok ? r.page.items : []))
        .filter((s) => !s.time?.archived && !s.parentID)
        .filter((s) => favKeys.has(normalizeDirKey(s.directory)))
      merged.sort(compareDesc)
      fullMerged.value = merged // N2：截断前快照（activityByKey 不随 top 截断丢失）
      sessions.value = merged.slice(0, top)
      const statusMap: Record<string, SessionStatusEntry> = {}
      for (const r of results) {
        if (status === null) continue
        for (const session of r.page.ok ? r.page.items : []) {
          const entry = status[session.id]
          if (entry !== undefined) {
            statusMap[`${r.dir}\u0000${session.id}`] = entry // 目录隔离键（M4A-003）
          }
        }
      }
      statuses.value = statusMap
      lastSuccessKey = myKey
    }
  }

  /**
   * T3：定向刷新单个收藏目录（legacy 模式用）。per-dir 5s trailing 节流由
   * scheduleDirectionalRefresh 控制。代次守卫：捕获 gen + 收藏集签名，任一变则丢弃。
   * failedDirs 仅增删目标目录。
   */
  async function directionalRefreshLegacy(dir: string): Promise<void> {
    const myGen = gen
    const myDirs = opts.favorites.value
    const myKey = dirsSignature(myDirs)
    const norm = normalizeDirKey(dir)
    dirLastFetch[norm] = Date.now()
    try {
      const page = await getSessions({ directory: dir, roots: true })
      if (myGen !== gen || myKey !== dirsSignature(opts.favorites.value)) return
      // 收藏过滤：仅保留属于当前收藏集的条目
      const favKeys = new Set(myDirs.map(normalizeDirKey))
      const newItems = page.items
        .filter((s) => !s.time?.archived && !s.parentID)
        .filter((s) => favKeys.has(normalizeDirKey(s.directory)))
      // 替换该目录在 fullMerged 中的条目 + 重派生 sessions top-N
      const merged = fullMerged.value.filter((s) => normalizeDirKey(s.directory) !== norm)
      merged.push(...newItems)
      merged.sort(compareDesc)
      fullMerged.value = merged
      sessions.value = merged.slice(0, top)
      // 从 failedDirs 清除该目录
      const fd = new Set(failedDirs.value)
      fd.delete(norm)
      failedDirs.value = [...fd]
      // 从 partial 清除该目录
      const pd = new Set(partial.value)
      pd.delete(norm)
      partial.value = [...pd]
    } catch {
      if (myGen !== gen || myKey !== dirsSignature(opts.favorites.value)) return
      // 加入 failedDirs + partial
      failedDirs.value = [...new Set([...failedDirs.value, norm])]
      partial.value = [...new Set([...partial.value, norm])]
    }
  }

  /** T3：安排定向刷新（per-dir 5s trailing 节流）。 */
  function scheduleDirectionalRefresh(dir: string): void {
    const norm = normalizeDirKey(dir)
    // 取消旧 timer → 扩展窗口
    const prev = dirTimers[norm]
    if (prev !== undefined) clearTimeout(prev)
    const last = dirLastFetch[norm] ?? 0
    const wait = Math.max(0, THROTTLE_MS - (Date.now() - last))
    dirTimers[norm] = setTimeout(() => {
      delete dirTimers[norm]
      void directionalRefreshLegacy(dir)
    }, wait)
  }

  async function refresh(): Promise<void> {
    const myGen = ++gen
    cancelScheduled() // M4A-002：强制刷新作废已排定的节流触发
    cancelAllDirTimers() // T3：全量刷新作废全部定向 timer
    const dirs = opts.favorites.value
    const myKey = dirsSignature(dirs)
    if (dirs.length === 0) {
      clearData()
      loading.value = false
      error.value = null
      return
    }
    // 模式判定（协商缓存同步读取；§5.3 开关在协商层已降回 v3 → legacy）。
    const isGlobal = isGlobalSessionsMode()
    if (myGen !== gen) return
    globalMode.value = isGlobal
    if (myKey !== lastSuccessKey) {
      // M4A-001：新收藏集与旧数据解绑——发起即清空（诚实空 + loading）。
      clearData()
      error.value = null
    }
    loading.value = true
    lastFetchAt = Date.now()
    try {
      if (isGlobal) {
        await refreshGlobal(myGen, myKey, dirs)
      } else {
        await refreshLegacy(myGen, myKey, dirs)
      }
    } catch (err) {
      if (myGen !== gen) return
      // 全局请求/目录扇出整体失败（失败面语义按模式，框架沿用 M4A-001/004）。
      if (myKey !== lastSuccessKey) {
        clearData()
      }
      partial.value = []
      failedDirs.value = []
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (myGen === gen) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (!globalMode.value || !hasMore.value || loading.value) return
    const myGen = ++gen // 与 refresh 同规代次守卫（作废在途代次）
    cancelScheduled()
    const dirs = opts.favorites.value
    const myKey = dirsSignature(dirs)
    loading.value = true
    lastFetchAt = Date.now()
    try {
      await loadMoreGlobal(myGen, myKey, dirs)
    } catch (err) {
      if (myGen !== gen) return
      // 手动续拉失败：保留既有列表（不空白）+ error；hasMore 保持可重试。
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (myGen === gen) loading.value = false
    }
  }

  /** N2：活动排序数据源——全量数据（截断前）按目录取最新 time.updated（非法/archived 已排除）。 */
  const activityByKey: ComputedRef<Record<string, number>> = computed(() => {
    // N6（rev-sgpt stage 复审）：无原型对象——目录键为 `__proto__`/`constructor` 等
    // 时避免读到继承属性（否则该目录活动丢失 + Math.max 得 NaN），自身属性照常。
    const m: Record<string, number> = Object.create(null) as Record<string, number>
    for (const s of fullMerged.value) {
      const t = updatedTs(s)
      if (t === 0) continue
      const k = normalizeDirKey(s.directory)
      if (t > (m[k] ?? 0)) m[k] = t
    }
    return m
  })

  /**
   * B2：项目展开完整分组——从 fullMerged（截断前全量快照）派生，不随全局 RECENT
   * top-N 截断；N6 同款无原型对象（`__proto__` 等目录键不碰撞）。
   */
  const projectGroups: ComputedRef<Record<string, SessionSkeleton[]>> = computed(() => {
    const groups: Record<string, SessionSkeleton[]> = Object.create(null) as Record<string, SessionSkeleton[]>
    for (const s of fullMerged.value) {
      if (s.time?.archived || s.parentID) continue
      const k = normalizeDirKey(s.directory)
      ;(groups[k] ??= []).push(s)
    }
    for (const k of Object.keys(groups)) groups[k].sort(compareDesc)
    return groups
  })

  /** 5s trailing 节流（useSessionList.scheduleRecovery 同款窗口）。 */
  function scheduleThrottled(): void {
    pendingRefresh = true
    if (timer !== null) return // 窗口内 → 合并
    const wait = Math.max(0, THROTTLE_MS - (Date.now() - lastFetchAt))
    timer = setTimeout(() => {
      timer = null
      if (pendingRefresh) void refresh()
    }, wait)
  }

  /**
   * 任务 2（changed-refinement）：global 模式单 skeleton 定向 upsert 落地。
   *
   * - 归档真值 / subagent（parentID，F2 防御纵深）→ 从 fullMerged 移除（同
   *   deleted 的移除路径，不插入）；
   * - directory 经 normalizeDirKey 不在收藏域 → 跳过不插入（settleGlobal
   *   现行收藏域过滤语义，不得引入域外会话）；
   * - 同 id 替换 / 不存在插入 → compareDesc 重排（settleGlobal 同一 comparator，
   *   勿写第二套排序）；
   * - 原子重派生 sessions top-N + groupsByKey 定点更新（参照 deleted 定点移除
   *   的展开方式）；activityByKey / projectGroups 为 fullMerged 的 computed
   *   派生视图 → 自动随动。
   */
  function applySessionUpsert(skeleton: SessionSkeleton): void {
    const favKeys = new Set(opts.favorites.value.map(normalizeDirKey))
    const norm = normalizeDirKey(skeleton.directory)
    const eligible = !skeleton.time?.archived && !skeleton.parentID && favKeys.has(norm)
    const prev = fullMerged.value.find((s) => s.id === skeleton.id)
    if (!eligible && prev === undefined) return // 域外/归档新 sid → 零副作用
    // fullMerged 定点替换（维持「未归档 primary」不变量；域外/归档 → 移除）
    const merged = fullMerged.value.filter((s) => s.id !== skeleton.id)
    if (eligible) merged.push(skeleton)
    merged.sort(compareDesc)
    fullMerged.value = merged
    sessions.value = merged.slice(0, top)
    // groupsByKey 定点更新（deleted 移除同款展开方式：旧键移除 + 新键插入）
    const nextGroups = { ...groupsByKey.value }
    if (prev !== undefined) {
      const oldNorm = normalizeDirKey(prev.directory)
      const oldGroup = nextGroups[oldNorm]
      if (oldGroup !== undefined) {
        nextGroups[oldNorm] = oldGroup.filter((s) => s.id !== skeleton.id)
      }
    }
    if (eligible) {
      const group = [...(nextGroups[norm] ?? [])]
      group.push(skeleton)
      group.sort(compareDesc)
      nextGroups[norm] = group
    }
    groupsByKey.value = nextGroups
  }

  /**
   * 任务 2（changed-refinement）：global 模式 changed 定向精拉调度。
   *
   * 全量 fallback 触发（任一命中 → scheduleThrottled，不精拉）：
   * 1. targets > CHANGED_DISCOVERY_LIMIT（聚合形状打爆单查）；
   * 2. refresh 在途（loading——全量落地自带新数据，精拉会被覆盖）；
   * 3. 任一 target directory 解析失败（解析序：fullMerged 该 sid 条目 →
   *    lookupSidDirectory(sid) → targets.length===1 且有帧 directory → null）；
   * 4. 精拉任一 reject（一次性兜底，不重试风暴）。
   *
   * 精拉经任务 1 共享层（fetchSessionSkeletonCached——与 useSessionList 的
   * discoverChanged 同帧合并）；apply 前 gen/收藏集签名双守卫，迟到结果整批丢弃。
   */
  async function discoverChangedGlobal(targets: string[], frameDirectory?: string): Promise<void> {
    if (targets.length > CHANGED_DISCOVERY_LIMIT || loading.value) {
      scheduleThrottled()
      return
    }
    const resolved: Array<{ sid: string; directory: string }> = []
    for (const sid of targets) {
      const known = fullMerged.value.find((s) => s.id === sid)?.directory
      const directory =
        known ??
        lookupSidDirectory(sid) ??
        (targets.length === 1 && typeof frameDirectory === 'string' ? frameDirectory : null)
      if (typeof directory !== 'string' || directory === '') {
        scheduleThrottled() // 解析失败 → 全量兜底
        return
      }
      resolved.push({ sid, directory })
    }
    const myGen = gen
    const myKey = dirsSignature(opts.favorites.value)
    try {
      const skeletons = await Promise.all(
        resolved.map(({ sid, directory }) => fetchSessionSkeletonCached(sid, directory)),
      )
      if (myGen !== gen || myKey !== dirsSignature(opts.favorites.value)) return // 迟到整批丢弃
      for (const skeleton of skeletons) {
        recordSidDirectory(skeleton.id, skeleton.directory)
        applySessionUpsert(skeleton)
      }
    } catch {
      if (myGen !== gen || myKey !== dirsSignature(opts.favorites.value)) return
      scheduleThrottled() // 一次性兜底，不重试风暴
    }
  }

  /**
   * T2/T3：digest 帧消费 status + deleted + 定向刷新。
   *
   * directory 解析链：payload.directory → sidDirectoryCache → 不可解析（跳过 status 写）。
   * deleted 帧 → 双 store 清 key + 列表移除。
   *
   * T3 三分支（legacy 模式定向刷新）：
   * 1. 收藏目录 → per-dir 5s trailing 定向 getSessions({directory,roots:true})
   *    + 替换 fullMerged 该键 + 原子重派生 sessions/projectGroups/activityByKey。
   * 2. 已知非收藏目录 → 零请求忽略。
   * 3. directory 缺失且不可解析 → 节流全量刷新（现状兜底）。
   */
  function handleDigest(payload: DigestPayload): void {
    const dir = payload.directory ?? lookupSidDirectory(payload.sessionID)

    // deleted 帧：从 fullMerged 移除 + 清 statuses（v3/v4 通用定点移除，零网络）
    if (payload.deleted === true) {
      fullMerged.value = fullMerged.value.filter((s) => s.id !== payload.sessionID)
      if (dir !== null) {
        const key = `${dir}\u0000${payload.sessionID}`
        const next = { ...statuses.value }
        delete next[key]
        statuses.value = next
        // T1 global-first：global 列表下 groupsByKey 亦为全量派生视图 → 同步定点移除
        const norm = normalizeDirKey(dir)
        const group = groupsByKey.value[norm]
        if (group !== undefined) {
          groupsByKey.value = {
            ...groupsByKey.value,
            [norm]: group.filter((s) => s.id !== payload.sessionID),
          }
        }
      }
      // 重派生 sessions top-N
      sessions.value = fullMerged.value.slice(0, top)
      return
    }

    // T1 global-first（v4-adoption B1）+ 任务 2（changed-refinement）：wire=4 下
    // digest 绝不进 legacy 定向刷新——changed 命中时 per-sid 定向精拉 upsert，
    // 否则（缺省 changed / 各类 fallback）连续 digest 经 5s trailing 合并为一次
    // global refresh（复用既有 refresh 的 ETag 条件请求）；deleted 已在上面提前
    // 返回（定点移除）。
    if (globalMode.value) {
      if (dir !== null && isAuthoritativeStatus(payload.status)) {
        const key = `${dir}\u0000${payload.sessionID}`
        const entry: SessionStatusEntry = {
          type: payload.status as 'busy' | 'idle',
          turnIncarnation: payload.turnIncarnation,
          turn: payload.turn,
        }
        if (Object.hasOwn(payload, 'lastError')) {
          if (!(payload.status === 'busy' && payload.lastError === null)) {
            entry.lastError = payload.lastError
          }
        }
        statuses.value = { ...statuses.value, [key]: entry }
      }
      // 任务 2（changed-refinement）：wire=4 契约 §7.2——digest 帧出现即该 sid
      // 变更，changed 恒单元素 [帧sid]（数组形状为聚合预留）。命中时走 per-sid
      // 定向精拉 upsert（经任务 1 共享层，与 useSessionList 同帧合并）；超限/
      // 在途/解析失败/精拉失败一律一次性回退全量节流。缺省 changed = 旧
      // sidecar → 保留现行 scheduleThrottled() 全量 fallback。
      if (Array.isArray(payload.changed)) {
        const targets = [
          ...new Set(payload.changed.filter((c): c is string => typeof c === 'string' && c !== '')),
        ]
        if (targets.length > 0) {
          void discoverChangedGlobal(targets, payload.directory)
          return
        }
      }
      scheduleThrottled()
      return
    }

    // 权威 status → 写 recent.statuses（directory 不可解析 → 跳过，不触发全量兜底）
    if (dir !== null && isAuthoritativeStatus(payload.status)) {
      const key = `${dir}\u0000${payload.sessionID}`
      const entry: SessionStatusEntry = {
        type: payload.status as 'busy' | 'idle',
        turnIncarnation: payload.turnIncarnation,
        turn: payload.turn,
      }
      if (Object.hasOwn(payload, 'lastError')) {
        if (!(payload.status === 'busy' && payload.lastError === null)) {
          entry.lastError = payload.lastError
        }
      }
      statuses.value = { ...statuses.value, [key]: entry }
      // fall through to T3 directional refresh (不 return)
    }

    // T3 三分支：directory 不可解析 → 全量兜底
    if (dir === null) {
      scheduleThrottled()
      return
    }

    // T3 分支 1/2：directory 可解析 → 收藏定向 / 非收藏忽略
    const norm = normalizeDirKey(dir)
    const dirs = opts.favorites.value
    const favKeys = new Set(dirs.map(normalizeDirKey))
    if (favKeys.has(norm)) {
      // 分支 1：收藏目录 → per-dir 5s trailing 定向刷新（重取该目录完整列表 + 替换 fullMerged 键）
      scheduleDirectionalRefresh(dir)
    }
    // 分支 2：已知非收藏目录 → 零请求忽略（不做任何事）
  }

  // 收藏集变化（数组整体替换，useProjectFavorites toggle 语义）→ 立刻重拉。
  watch(opts.favorites, () => {
    void refresh()
  })

  // 创建即冷启动（ReadyShell ready 门控内创建，卸载即清理）。
  void refresh()

  onScopeDispose(() => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    cancelAllDirTimers()
  })

  return {
    sessions,
    statuses,
    loading,
    error,
    partial,
    failedDirs,
    activityByKey,
    projectGroups,
    globalMode,
    degraded,
    pageDegraded,
    precise,
    hasMore,
    groupsByKey,
    refresh,
    loadMore,
    onDigest: handleDigest,
    onResync: scheduleThrottled,
  }
}

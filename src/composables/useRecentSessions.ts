/**
 * 「近期任务」聚合（m4-plan §2 M4A，D11 客户端聚合；rev-1 修复版）：
 * 收藏集（useProjectFavorites.favorites）→ 并收藏目录并行
 * getSessions(directory=, limit=20) + one global getSessionStatus() → 过滤
 * archived → 合并按 time.updated desc（平局按 id desc，对齐服务端
 * desc(time_updated),desc(id)）→ 取前 10。
 *
 * 数据所有权（M4A-001，F4 跨目录模式）：sessions/statuses/partial 只属于最近
 * 一次**成功落地**的收藏集（按 normalize 键集合签名）。收藏集变化的新代拉取
 * 发起时立即清空旧代数据（诚实空 + loading）；新代全部失败 → 保留清空态并置
 * error（不展示旧收藏数据）。同一收藏集的刷新失败 → 保留旧列表 + error
 * （面板不空白）。
 *
 * 刷新触发：
 * - 收藏集变化（增删）→ 立刻重拉（先取消在途 trailing timer，M4A-002）；
 * - digest / resync → 5s trailing 节流（复用 useSessionList 同款窗口模式）。
 * 强制 refresh 会取消已排定的节流 timer——refresh 后到达的 digest 重新走
 * 完整 5s 窗口（不重复拉取）。
 *
 * 部分失败（M4A-004）：任一目录失败但 anyOk → partial=[失败目录原始路径]，
 * error 清空、成功目录照常落地（视图层给「部分目录加载失败」细提示）；全部
 * 失败才置 error。全局 status 拉取失败仅静默降级徽标（不进 partial/error）。
 *
 * 跨目录状态（M4A-003）：statuses 键 = `directory\0sid`
 * （目录隔离，防同 sid 冲突），随 sessions 同代落地/作废；与 useSessionList
 * 的当前目录 status 各自独立。
 */
import { computed, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import { getSessions, getSessionStatus } from '../api/endpoints'
import type { SessionSkeleton, SessionStatusEntry } from '../api/protocol'
import { normalizeDirKey } from './useProjectFavorites'

const THROTTLE_MS = 5_000
const PER_DIRECTORY_LIMIT = 20
const RECENT_TOP = 10

export interface UseRecentSessionsOptions {
  favorites: Ref<string[]>
  /** 每收藏目录拉取上限（缺省 20）。 */
  perDirectoryLimit?: number
  /** 合并后保留条数（缺省 10）。 */
  top?: number
}

export interface UseRecentSessionsReturn {
  sessions: Ref<SessionSkeleton[]>
  /** 跨目录状态表：键 `directory\0sid`（M4A-003）。 */
  statuses: Ref<Record<string, SessionStatusEntry>>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 部分失败目录（原始路径；anyOk 时非空，M4A-004）。 */
  partial: Ref<string[]>
  /**
   * N2（rev-sgpt stage 复审)：收藏目录最近活动表（normalizeDirKey → max(time.updated)），
   * 从**截断前**的全量 merged 派生——top-10 截断不再丢活动排序数据源（收藏上限 30，
   * 超 10 个活跃项目时较早项目仍按真实会话活动排序，零新增请求）。随刷新同代更新。
   */
  activityByKey: ComputedRef<Record<string, number>>
  /** 立刻重拉（代次守卫内；收藏集空 → 清空状态）。取消在途节流 timer。 */
  refresh(): Promise<void>
  /** digest 帧入口：5s trailing 节流合并。 */
  onDigest(): void
  /** server.connected / resync 帧入口：与 digest 共用同一节流窗口。 */
  onResync(): void
}

function updatedTs(s: SessionSkeleton): number {
  const u = s.time?.updated
  if (typeof u !== 'string') return 0
  const t = Date.parse(u)
  return Number.isNaN(t) ? 0 : t
}

/** 收藏集签名：normalize 键去重排序（顺序无关——MRU 头插不改变集合语义）。 */
function dirsSignature(dirs: string[]): string {
  return [...new Set(dirs.map(normalizeDirKey))].sort().join('\u0001')
}

export function useRecentSessions(opts: UseRecentSessionsOptions): UseRecentSessionsReturn {
  const perDirectoryLimit = opts.perDirectoryLimit ?? PER_DIRECTORY_LIMIT
  const top = opts.top ?? RECENT_TOP

  const sessions = ref<SessionSkeleton[]>([])
  /** N2：截断前全量 merged 快照（activityByKey 数据源；随 sessions 同代落地/清空）。 */
  const fullMerged = ref<SessionSkeleton[]>([])
  const statuses = ref<Record<string, SessionStatusEntry>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const partial = ref<string[]>([])

  /** 代次守卫：每次 refresh 自增；收藏集变化在途的旧响应按代次丢弃。 */
  let gen = 0
  let pendingRefresh = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFetchAt = 0
  /** 最近一次成功落地的收藏集签名（数据所有权判据，M4A-001）。 */
  let lastSuccessKey: string | null = null

  /** 取消在途 trailing timer（强制 refresh 前置，M4A-002）。 */
  function cancelScheduled(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingRefresh = false
  }

  async function refresh(): Promise<void> {
    const myGen = ++gen
    cancelScheduled() // M4A-002：强制刷新作废已排定的节流触发
    const dirs = opts.favorites.value
    const myKey = dirsSignature(dirs)
    if (dirs.length === 0) {
      sessions.value = []
      fullMerged.value = []
      statuses.value = {}
      partial.value = []
      loading.value = false
      error.value = null
      return
    }
    if (myKey !== lastSuccessKey) {
      // M4A-001：新收藏集与旧数据解绑——发起即清空（诚实空 + loading）。
      sessions.value = []
      fullMerged.value = []
      statuses.value = {}
      partial.value = []
      error.value = null
    }
    loading.value = true
    lastFetchAt = Date.now()
    try {
      // 逐目录隔离失败：sessions 失败进 partial/error；全局 status 失败仅静默降级。
      const statusP = (async () => {
        try {
          return { ok: true as const, map: await getSessionStatus() }
        } catch {
          return { ok: false as const } // 徽标缺省即可，不阻塞会话列表
        }
      })()
      const pagesP = Promise.all(
        dirs.map(async (d) => {
          try {
            const page = await getSessions({
              directory: d,
              roots: true, // 排除 subagent/task（v2 契约 §2）
              limit: perDirectoryLimit,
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
      const failedDirs = results.filter((r) => !r.page.ok).map((r) => r.dir)
      const anyOk = failedDirs.length < results.length
      if (!anyOk) {
        // 全部失败（M4A-001/M4A-004）：新收藏集 → 诚实空；同集刷新 → 保留旧列表。
        if (myKey !== lastSuccessKey) {
          sessions.value = []
          fullMerged.value = []
          statuses.value = {}
        }
        partial.value = []
        const first = results.find((r) => !r.page.ok)
        error.value = first && !first.page.ok ? first.page.message : '近期任务拉取失败'
      } else {
        // 部分失败（M4A-004）：成功目录照常落地，失败目录进 partial 细提示。
        partial.value = failedDirs
        error.value = null
        const merged = results
          .flatMap((r) => (r.page.ok ? r.page.items : []))
          .filter((s) => !s.time?.archived)
        merged.sort((a, b) => {
          const d = updatedTs(b) - updatedTs(a)
          if (d !== 0) return d
          return a.id < b.id ? 1 : a.id > b.id ? -1 : 0 // 服务端平局规则 desc(id)
        })
        fullMerged.value = merged // N2：截断前快照（activityByKey 不随 top 截断丢失）
        sessions.value = merged.slice(0, top)
        const statusMap: Record<string, SessionStatusEntry> = {}
        for (const r of results) {
          if (!status.ok) continue
          for (const session of r.page.ok ? r.page.items : []) {
            const entry = status.map[session.id]
            if (entry !== undefined) {
              statusMap[`${r.dir}\u0000${session.id}`] = entry // 目录隔离键（M4A-003）
            }
          }
        }
        statuses.value = statusMap
        lastSuccessKey = myKey
      }
    } finally {
      if (myGen === gen) loading.value = false
    }
  }

  /** N2：活动排序数据源——全量 merged（截断前）按目录取最新 time.updated（非法/archived 已排除于 merged）。 */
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
  })

  return {
    sessions,
    statuses,
    loading,
    error,
    partial,
    activityByKey,
    refresh,
    onDigest: scheduleThrottled,
    onResync: scheduleThrottled,
  }
}

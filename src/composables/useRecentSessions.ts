/**
 * 「近期任务」聚合（m4-plan §2 M4A，D11 客户端聚合）：
 * 收藏集（useProjectFavorites.favorites）→ 并行 getSessions(directory=, limit=20)
 * → 过滤 archived → 合并按 time.updated desc（平局按 id desc，对齐服务端
 * desc(time_updated),desc(id)）→ 取前 10。
 *
 * 刷新触发：
 * - 收藏集变化（增删）→ 立刻重拉，代次 seq 守卫（在途旧收藏集响应作废）；
 * - digest / resync → 5s trailing 节流（复用 useSessionList 同款窗口模式）。
 *
 * 部分目录失败不阻塞：成功目录的会话照常落地；全部失败才置 error（保留旧列表，
 * 面板不空白）。本 composable 只读 getSessions，会话点击由视图层接线。
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { getSessions } from '../api/endpoints'
import type { SessionSkeleton } from '../api/protocol'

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
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 立刻重拉（代次守卫内；收藏集空 → 清空状态）。 */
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

export function useRecentSessions(opts: UseRecentSessionsOptions): UseRecentSessionsReturn {
  const perDirectoryLimit = opts.perDirectoryLimit ?? PER_DIRECTORY_LIMIT
  const top = opts.top ?? RECENT_TOP

  const sessions = ref<SessionSkeleton[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  /** 代次守卫：每次 refresh 自增；收藏集变化在途的旧响应按代次丢弃。 */
  let gen = 0
  let pendingRefresh = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFetchAt = 0

  async function refresh(): Promise<void> {
    const myGen = ++gen
    pendingRefresh = false
    const dirs = opts.favorites.value
    if (dirs.length === 0) {
      sessions.value = []
      loading.value = false
      error.value = null
      return
    }
    loading.value = true
    lastFetchAt = Date.now()
    try {
      // 逐目录隔离失败：Promise.all + 内层 try（部分失败不拖垮整体）。
      const results = await Promise.all(
        dirs.map(async (d) => {
          try {
            const page = await getSessions({
              directory: d,
              roots: true, // 排除 subagent/task（v2 契约 §2）
              limit: perDirectoryLimit,
            })
            return { ok: true as const, items: page.items }
          } catch (err) {
            return { ok: false as const, message: err instanceof Error ? err.message : String(err) }
          }
        }),
      )
      if (myGen !== gen) return // 收藏集已变（或新 refresh 已发）→ 在途作废
      const anyOk = results.some((r) => r.ok)
      if (!anyOk) {
        // 全部失败：保留旧列表（面板不空白），置错误提示。
        const first = results.find((r) => !r.ok)
        error.value = first && !first.ok ? first.message : '近期任务拉取失败'
      } else {
        error.value = null
        const merged = results
          .flatMap((r) => (r.ok ? r.items : []))
          .filter((s) => !s.time?.archived)
        merged.sort((a, b) => {
          const d = updatedTs(b) - updatedTs(a)
          if (d !== 0) return d
          return a.id < b.id ? 1 : a.id > b.id ? -1 : 0 // 服务端平局规则 desc(id)
        })
        sessions.value = merged.slice(0, top)
      }
    } finally {
      if (myGen === gen) loading.value = false
    }
  }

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

  return { sessions, loading, error, refresh, onDigest: scheduleThrottled, onResync: scheduleThrottled }
}

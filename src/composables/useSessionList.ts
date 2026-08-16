/**
 * 会话列表 composable（M1，mvp-plan §4 屏 1 + §6 步骤 3-4）。
 *
 * 持有：directory（null = sidecar 默认目录）、search（300ms 去抖）、
 * sessions Page 状态、statuses（busy/idle/retry 表）、loading/error。
 *
 * SSE 驱动（由上层接线）：暴露 onDigest(payload)。收到 session.digest 帧——
 *  - sessionID 不在当前列表 → 不处理（列表本身已按当前 directory 拉取，
 *    异目录 digest 天然不在其中；列表新增走用户刷新或后续迭代，任务规格）；
 *  - digest 帧不含 type；出现 turnIncarnation/turn ⇒ 会话正在跑 turn →
 *    乐观标 busy，随后节流重拉的权威 status 表覆盖；
 *  - status 重拉节流 ≤1/5s（trailing 合并：窗口内的多次 digest 只触发一次）。
 *
 * 竞态防护：load/refreshStatuses 各带自增 seq，目录切换后旧响应丢弃。
 */
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import {
  getDirectories,
  getSessionStatus,
  getSessions,
  type SessionsQuery,
} from '../api/endpoints'
import type {
  DirectoryEntry,
  DigestPayload,
  SessionSkeleton,
  SessionStatusEntry,
} from '../api/protocol'

const SEARCH_DEBOUNCE_MS = 300
const STATUS_THROTTLE_MS = 5_000
const SESSION_LIMIT = 100

export interface UseSessionListReturn {
  directories: Ref<DirectoryEntry[]>
  /** 当前目录；null = sidecar 默认目录。 */
  directory: Ref<string | null>
  /** 搜索框原文（去抖后触发 load）。 */
  search: Ref<string>
  sessions: Ref<SessionSkeleton[]>
  statuses: Ref<Record<string, SessionStatusEntry>>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** Page.complete === false → 列表可能截断（§3.1 X-Complete 提示）。 */
  truncated: Ref<boolean>
  /** 拉取会话列表 + status 表（directory/search 当前值）。 */
  load(): Promise<void>
  loadDirectories(): Promise<void>
  selectDirectory(d: string | null): void
  /** SSE session.digest 帧入口（上层负责 JSON.parse）。 */
  onDigest(payload: DigestPayload): void
}

export function useSessionList(): UseSessionListReturn {
  const directories = ref<DirectoryEntry[]>([])
  const directory = ref<string | null>(null)
  const search = ref('')
  const sessions = ref<SessionSkeleton[]>([])
  const statuses = ref<Record<string, SessionStatusEntry>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const truncated = ref(false)

  let loadSeq = 0
  let statusSeq = 0
  let lastStatusFetchAt = 0
  let statusTimer: ReturnType<typeof setTimeout> | null = null
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function cancelStatusTimer(): void {
    if (statusTimer !== null) {
      clearTimeout(statusTimer)
      statusTimer = null
    }
  }

  /** 拉取 status 表（独立 seq：节流刷新与 load 并发时旧响应丢弃）。失败静默保持旧表。 */
  async function refreshStatuses(): Promise<void> {
    const dir = directory.value ?? undefined
    const seq = ++statusSeq
    lastStatusFetchAt = Date.now()
    try {
      const st = await getSessionStatus(dir)
      if (seq !== statusSeq) return
      statuses.value = st
    } catch {
      // 状态刷新失败不打断列表主流程；下一次 digest / load 会再试。
    }
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq
    cancelStatusTimer() // 丢弃悬挂的节流刷新（目录/过滤条件已变，避免旧竞态）
    loading.value = true
    error.value = null
    const q: SessionsQuery = {
      directory: directory.value ?? undefined,
      roots: true, // 排除 subagent/task（v2 契约 §2）
      search: search.value.trim() || undefined,
      limit: SESSION_LIMIT,
    }
    try {
      const [page] = await Promise.all([getSessions(q), refreshStatuses()])
      if (seq !== loadSeq) return
      sessions.value = page.items
      truncated.value = !page.complete
    } catch (err) {
      if (seq !== loadSeq) return
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  async function loadDirectories(): Promise<void> {
    try {
      directories.value = await getDirectories()
    } catch {
      // 目录数据失败不阻塞会话列表；切换器呈现空态，刷新按钮可重试。
    }
  }

  function selectDirectory(d: string | null): void {
    if (directory.value === d) return
    directory.value = d
    if (searchTimer !== null) {
      clearTimeout(searchTimer)
      searchTimer = null
    }
    cancelStatusTimer()
    void load()
  }

  /** digest → status 重拉节流（≤1/5s，trailing 合并）。 */
  function scheduleStatusRefresh(): void {
    if (statusTimer !== null) return // 已有 trailing 刷新在途 → 合并
    const wait = Math.max(0, STATUS_THROTTLE_MS - (Date.now() - lastStatusFetchAt))
    statusTimer = setTimeout(() => {
      statusTimer = null
      void refreshStatuses()
    }, wait)
  }

  function onDigest(payload: DigestPayload): void {
    const sid = payload.sessionID
    if (!sessions.value.some((s) => s.id === sid)) return
    if (payload.turnIncarnation !== undefined || payload.turn !== undefined) {
      const prev = statuses.value[sid]
      statuses.value = {
        ...statuses.value,
        [sid]: {
          type: 'busy',
          turnIncarnation: payload.turnIncarnation ?? prev?.turnIncarnation,
          turn: payload.turn ?? prev?.turn,
        },
      }
    }
    scheduleStatusRefresh()
  }

  watch(search, () => {
    if (searchTimer !== null) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      searchTimer = null
      void load()
    }, SEARCH_DEBOUNCE_MS)
  })

  onScopeDispose(() => {
    if (searchTimer !== null) clearTimeout(searchTimer)
    cancelStatusTimer()
  })

  // 创建即冷启动拉取（本 composable 只在 ready 门控内创建，见 HomeView）。
  void loadDirectories()
  void load()

  return {
    directories,
    directory,
    search,
    sessions,
    statuses,
    loading,
    error,
    truncated,
    load,
    loadDirectories,
    selectDirectory,
    onDigest,
  }
}

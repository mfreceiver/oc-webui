/**
 * 会话列表 composable（M1，mvp-plan §4 屏 1 + §6 步骤 3-4 + :169-176 控制事件）。
 *
 * 持有：directory（null = sidecar 默认目录）、search（300ms 去抖）、
 * sessions Page 状态、statuses（busy/idle/retry 表）、loading/error。
 *
 * SSE 驱动（由上层接线，HomeView）：
 *  - onDigest(payload)：session.digest 帧。
 *      · F6：帧携带 directory 且与显式选中的目录不同 → 忽略（选中为 null =
 *        sidecar 默认目录时无法在客户端比对路径，交由列表成员守卫兜底）；
 *      · F4（R5 watermark）：按 sessionID 维护 (updatedAt, messageID) 水位，
 *        仅严格前进的 digest 触发乐观 busy + 节流重拉；重复/回退/相等抑制；
 *      · digest 不含 type：出现 turnIncarnation/turn ⇒ 会话在跑 turn →
 *        乐观标 busy，权威 status 表随后覆盖；
 *      · 列表里不存在的 sessionID → 不处理且**不消耗 watermark**（成员判定
 *        先于 watermark 推进，rev-sgpt F3 复审；被截断/过滤的会话被后续列表
 *        代次纳入后，相同 digest 重放仍能正常触发）；列表刷新走用户操作或 resync；
 *      · F5（加载代次）：digest 到达时若列表不在 ready 态（load 在途）→
 *        不推进 watermark、无副作用，缓冲到 pendingDigests；load() 成功落地
 *        后重放判定（watermark + 乐观 busy）并立刻补偿 refreshStatuses 一次。
 *        目录切换 / 搜索重载窗口同样适用（旧列表代次的数据不做成员判定）。
 *  - onResync()：server.connected（SSE 建连/重连）与 resync 帧 → 恢复流程
 *    重拉 directories + sessions + statuses，与 digest 的 status 重拉共用
 *    同一个 ≤1/5s 节流窗口（trailing 合并，'full' 升级覆盖 'status'）。
 *    心跳帧不触发重拉（连接活性由心跳超时判定，见 connect.ts）。
 *
 * F5：refreshStatuses 失败时清除全部乐观 busy（回退未知——无徽标），
 * 下次成功拉取的权威表覆盖。
 *
 * 竞态防护：load/refreshStatuses/loadDirectories 各带自增 seq，条件变更后
 * 旧响应丢弃。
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
import { advanceWatermark, type Watermark } from '../sse/watermark'

const SEARCH_DEBOUNCE_MS = 300
const STATUS_THROTTLE_MS = 5_000
const SESSION_LIMIT = 100

type RecoveryLevel = 'status' | 'full'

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
  /** SSE session.digest 帧入口（上层负责 JSON.parse frame.data）。 */
  onDigest(payload: DigestPayload): void
  /** SSE server.connected / resync 帧入口：节流恢复流程（重拉全部）。 */
  onResync(): void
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
  let dirsSeq = 0
  /**
   * F5（rev-sgpt，加载代次）：ready = 「当前代次的列表已落地」。每次 load()
   * 开始置 false（目录切换 / 搜索重载 / 恢复全量拉取同样开窗）；成功落地后
   * 置 true 并消费窗口期早到的帧。
   */
  let ready = false
  /** F5：!ready 期间早到的 digest——不推进 watermark、无任何副作用，落地后重放。 */
  let pendingDigests: DigestPayload[] = []
  /** F5：!ready 期间早到的 resync/server.connected——落地后 trailing 全量恢复兜底。 */
  let pendingResync = false
  /** F4：sessionID → watermark（严格前进才消费）。 */
  const watermarks = new Map<string, Watermark>()
  /** F5：乐观 busy 的 sid 集合（status 拉取失败时清除）。 */
  const optimisticBusy = new Set<string>()
  /** 节流窗口内待执行的恢复级别；null = 无待执行动作。 */
  let pendingRecovery: RecoveryLevel | null = null
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null
  let lastStatusFetchAt = 0
  let searchTimer: ReturnType<typeof setTimeout> | null = null

  function cancelRecoveryTimer(): void {
    if (recoveryTimer !== null) {
      clearTimeout(recoveryTimer)
      recoveryTimer = null
    }
    pendingRecovery = null
  }

  /** F5：失败时剥除乐观 busy（未知态=无徽标）；成功时权威表整体覆盖。 */
  async function refreshStatuses(): Promise<void> {
    const dir = directory.value ?? undefined
    const seq = ++statusSeq
    lastStatusFetchAt = Date.now()
    try {
      const st = await getSessionStatus(dir)
      if (seq !== statusSeq) return
      statuses.value = st
      optimisticBusy.clear()
    } catch {
      if (seq !== statusSeq) return
      if (optimisticBusy.size > 0) {
        const next = { ...statuses.value }
        for (const sid of optimisticBusy) delete next[sid]
        statuses.value = next
        optimisticBusy.clear()
      }
      // 状态刷新失败不打断列表主流程；下一次 digest / resync / load 会再试。
    }
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq
    cancelRecoveryTimer() // 丢弃悬挂的节流恢复（目录/过滤条件已变，避免旧竞态）
    ready = false // F5：新代次开始——窗口期 digest 缓冲（见 onDigest）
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
      ready = true
      // F5：消费窗口期早到的帧——digest 逐条重放（watermark 判定 + 乐观 busy，
      // 调度 defer：随后的立刻补偿刷新已覆盖），resync 走 trailing 全量恢复。
      const digests = pendingDigests
      const wasResync = pendingResync
      pendingDigests = []
      pendingResync = false
      for (const p of digests) consumeDigest(p, true)
      if (digests.length > 0) void refreshStatuses() // 立刻补偿一次
      if (wasResync) scheduleRecovery('full')
    } catch (err) {
      if (seq !== loadSeq) return
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  async function loadDirectories(): Promise<void> {
    // F7：独立 seq——快速连续刷新时旧响应不得覆盖新结果。
    const seq = ++dirsSeq
    try {
      const dirs = await getDirectories()
      if (seq !== dirsSeq) return
      directories.value = dirs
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
    cancelRecoveryTimer()
    watermarks.clear() // watermark 随目录视图切换重置（会话空间已变）
    optimisticBusy.clear()
    // F5：切目录即换视图——上一视图窗口期缓冲的帧属旧目录，随代次作废
    //（新视图以新 load 的权威数据为准；切换后新到的 digest 才进入新窗口）。
    pendingDigests = []
    pendingResync = false
    void load()
  }

  /**
   * 节流恢复调度（digest 与 server.connected/resync 共用同一 5s 窗口）：
   * trailing 合并——窗口内多次触发只执行一次，'full' 升级覆盖 'status'。
   */
  function scheduleRecovery(level: RecoveryLevel): void {
    if (level === 'full') pendingRecovery = 'full'
    else if (pendingRecovery === null) pendingRecovery = 'status'
    if (recoveryTimer !== null) return // 已在窗口内 → 合并
    const wait = Math.max(0, STATUS_THROTTLE_MS - (Date.now() - lastStatusFetchAt))
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      const action = pendingRecovery
      pendingRecovery = null
      if (action === 'full') {
        void loadDirectories()
        void load() // sessions + statuses（幂等恢复，plan :169-176「复用冷启动」）
      } else if (action === 'status') {
        void refreshStatuses()
      }
    }, wait)
  }

  /**
   * 消费一条 digest（已过 ready 门 / 落地重放共用）：
   * F6 目录过滤 → F4 watermark 幂等 → 列表成员 → 乐观 busy → 节流调度。
   * deferSchedule：落地重放时为 true（紧跟的立即补偿刷新已覆盖调度需求）。
   */
  function consumeDigest(payload: DigestPayload, deferSchedule = false): void {
    // F6：显式选中目录时，异目录 digest 直接忽略（null=默认目录无法比对，
    // 由下方列表成员守卫兜底——异目录会话本就不在当前列表里）。
    if (
      typeof payload.directory === 'string' &&
      typeof directory.value === 'string' &&
      payload.directory !== directory.value
    ) {
      return
    }
    const sid = payload.sessionID
    if (!sid) return
    // rev-sgpt F3 复审：成员判定先于 watermark 推进——被过滤 / 截断（limit）/
    // 未列出的会话不消耗 watermark；否则该会话被后续列表代次纳入后，相同
    // digest 重放会被 watermark 误抑制。pendingDigests 落地重放路径（F5）
    // 同经此处，语义一致：重放时按落地后的新列表做成员判定。
    if (!sessions.value.some((s) => s.id === sid)) return
    // F4（R5）：watermark 幂等——重复/回退/相等 payload 一律抑制。
    const wm = advanceWatermark(watermarks.get(sid) ?? null, payload)
    if (wm === null) return
    watermarks.set(sid, wm)
    if (payload.turnIncarnation !== undefined || payload.turn !== undefined) {
      const prev = statuses.value[sid]
      optimisticBusy.add(sid)
      statuses.value = {
        ...statuses.value,
        [sid]: {
          type: 'busy',
          turnIncarnation: payload.turnIncarnation ?? prev?.turnIncarnation,
          turn: payload.turn ?? prev?.turn,
        },
      }
    }
    if (!deferSchedule) scheduleRecovery('status')
  }

  function onDigest(payload: DigestPayload): void {
    // F5：加载窗口期（load 在途，旧列表仍是旧代次数据）——不推进 watermark、
    // 无任何副作用，缓冲到 pendingDigests，待新列表落地后重放判定。
    if (!ready) {
      pendingDigests.push(payload)
      return
    }
    consumeDigest(payload)
  }

  function onResync(): void {
    // F5：窗口期早到的 resync/server.connected——in-flight load 本身就是新数据，
    // 落地后再做一次 trailing 全量恢复兜底（幂等，plan :169-176）。
    if (!ready) {
      pendingResync = true
      return
    }
    scheduleRecovery('full')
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
    cancelRecoveryTimer()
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
    onResync,
  }
}

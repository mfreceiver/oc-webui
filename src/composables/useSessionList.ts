/**
 * 会话列表 composable（M1，mvp-plan §4 屏 1 + §6 步骤 3-4 + :169-176 控制事件）。
 *
 * 持有：directory（null = sidecar 默认目录）、search（300ms 去抖）、
 * sessions Page 状态、statuses（busy/idle/retry 表）、loading/error。
 *
 * SSE 驱动（由上层接线，HomeView）：
 *  - onDigest(payload)：session.digest 帧。
 *      · F6：帧携带 directory 且与显式选中的目录不同 → 忽略（选中为 null =
 *        sidecar 默认目录时无法在客户端比对路径）；changed 集合另行按帧/缓存目录
 *        做 per-sid skeleton 精拉；
 *      · F4（R5 watermark）：按 sessionID 维护 (updatedAt, messageID) 水位，
 *        仅严格前进的 digest 触发乐观 busy + 节流重拉；重复/回退/相等抑制；
 *      · digest 不含 type：出现 turnIncarnation/turn ⇒ 会话在跑 turn →
 *        乐观标 busy，权威 status 表随后覆盖；
 *      · 列表里不存在的 sessionID → 旧 digest 不处理且**不消耗 watermark**（成员
 *        判定先于 watermark 推进，rev-sgpt F3 复审）；带 changed 的 digest 绕过
 *        该成员守卫以发现新会话；列表刷新走用户操作或 resync；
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
import { ApiError } from '../api/client'
import {
  getDirectories,
  getSessionStatus,
  getSessions,
  isGlobalSessionsMode,
  type SessionsQuery,
} from '../api/endpoints'
import type {
  DirectoryEntry,
  DigestPayload,
  SessionSkeleton,
  SessionStatusEntry,
} from '../api/protocol'
import { advanceWatermark, type Watermark } from '../sse/watermark'
import { normalizeDirKey } from './useProjectFavorites'
import { lookupSidDirectory, recordSidDirectory } from './sidDirectoryCache'
import { fetchSessionSkeletonCached } from './skeletonFetchCache'

const SEARCH_DEBOUNCE_MS = 300
const STATUS_THROTTLE_MS = 5_000
const SESSION_LIMIT = 100
const CHANGED_DISCOVERY_LIMIT = 20

/* ----- B5b-1 v4 当前目录列表常量（工单 §2.2 B5b-1 useSessionList 行） ----- */
/** v4 全局页 limit（§4.1 域上限 500）。 */
const V4_LIST_PAGE_LIMIT = 500
/** v4 翻页硬上限（与 useRecentSessions 同规 5 页）。 */
const V4_LIST_PAGE_CAP = 5

type RecoveryLevel = 'status' | 'full'

function sessionUpdatedAt(session: SessionSkeleton): number {
  const updated = session.time?.updated
  if (typeof updated !== 'string') return 0
  const timestamp = Date.parse(updated)
  return Number.isNaN(timestamp) ? 0 : timestamp
}

function compareSessions(a: SessionSkeleton, b: SessionSkeleton): number {
  const byUpdated = sessionUpdatedAt(b) - sessionUpdatedAt(a)
  if (byUpdated !== 0) return byUpdated
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

export interface UseSessionListReturn {
  directories: Ref<DirectoryEntry[]>
  /**
   * /directories 权威状态（rev-sgpt B5b 终审 F4）：pending/loaded/failed——
   * 收藏组精确空组判定的显式依据（pending/failed → 统一 unknown）。
   */
  directoriesState: Ref<'pending' | 'loaded' | 'failed'>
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
  /** B5a-5：sessionID → skeleton 精拉请求代次；新请求会使旧响应失效。 */
  const skeletonRequestGenerations = new Map<string, number>()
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
    const seq = ++statusSeq
    lastStatusFetchAt = Date.now()
    try {
      const st = await getSessionStatus()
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

  /**
   * B5b-1 v4 当前目录列表：parent=none 全局页 + cursor 翻页 + 客户端 directory
   * 过滤（工单 §2.2 B5b-1）。翻页停止条件：全局 complete / 当前目录视图已集满
   * SESSION_LIMIT（截断披露）/ 5 页硬上限。**默认目录（directory=null）无 v4
   * 服务端过滤通道**（v4 无 directory 参数）→ 呈现全局根会话视图（偏离点：
   * v3 时代由 sidecar 按默认目录服务端过滤）。search 透传服务端（§4.1 标题
   * 字面子串，语义同 v3）+ 客户端目录过滤叠加。
   */
  async function loadV4Sessions(): Promise<{ items: SessionSkeleton[]; truncated: boolean }> {
    const targetKey = typeof directory.value === 'string' ? normalizeDirKey(directory.value) : null
    const collected: SessionSkeleton[] = []
    const seen = new Set<string>()
    let cursor: string | undefined
    let pages = 0
    let completeFlag = false
    for (;;) {
      if (pages >= V4_LIST_PAGE_CAP) break
      const page = await getSessions({
        parent: 'none',
        limit: V4_LIST_PAGE_LIMIT,
        cursor,
        search: search.value.trim() || undefined,
      })
      pages += 1
      for (const s of page.items) {
        if (seen.has(s.id)) continue // 续页/降级页重叠去重
        if (targetKey === null || normalizeDirKey(s.directory) === targetKey) {
          seen.add(s.id)
          collected.push(s)
        }
      }
      if (page.complete) {
        completeFlag = true
        break
      }
      if (collected.length >= SESSION_LIMIT) break // 视图已集满（截断披露）
      const next = page.nextCursor
      if (next === null || next === '') break
      cursor = next
    }
    collected.sort(compareSessions)
    return {
      items: collected.slice(0, SESSION_LIMIT),
      truncated: !completeFlag, // 全局未枚举完 = 目录视图可能不完整
    }
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq
    cancelRecoveryTimer() // 丢弃悬挂的节流恢复（目录/过滤条件已变，避免旧竞态）
    ready = false // F5：新代次开始——窗口期 digest 缓冲（见 onDigest）
    loading.value = true
    error.value = null
    // B5b-1：协商选 v4 且 globalSessions 能力键 true → v4 全局列表形态
    // （parent=none + cursor 翻页 + 客户端 directory 过滤）；否则 legacy
    // directory 形态（v2/v3 逐字节不变，§5.3 开关降回 v3 亦走此路）。
    // 模式判定读协商缓存（同步零探测——consumer 只跟随启动协商结果）。
    const globalV4 = isGlobalSessionsMode()
    try {
      if (globalV4) {
        const [page] = await Promise.all([loadV4Sessions(), refreshStatuses()])
        if (seq !== loadSeq) return
        sessions.value = page.items
        truncated.value = page.truncated
      } else {
        const q: SessionsQuery = {
          directory: directory.value ?? undefined,
          roots: true, // 排除 subagent/task（v2 契约 §2）
          search: search.value.trim() || undefined,
          limit: SESSION_LIMIT,
        }
        const [page] = await Promise.all([getSessions(q), refreshStatuses()])
        if (seq !== loadSeq) return
        sessions.value = page.items
        truncated.value = !page.complete
      }
      ready = true
      // F5：消费窗口期早到的帧——digest 逐条重放（watermark 判定 + 乐观 busy，
      // 调度 defer：随后的立刻补偿刷新已覆盖），resync 走 trailing 全量恢复。
      const digests = pendingDigests
      const wasResync = pendingResync
      pendingDigests = []
      pendingResync = false
      const authResults = digests.map((p) => consumeDigest(p, true))
      if (authResults.some((r) => !r)) void refreshStatuses() // 存在非权威帧 → 补偿一次
      if (wasResync) scheduleRecovery('full')
    } catch (err) {
      if (seq !== loadSeq) return
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (seq === loadSeq) loading.value = false
    }
  }

  /**
   * /directories 权威状态（rev-sgpt B5b 终审 F4）：pending（未完成）/ loaded
   * （成功）/ failed（失败）。directories 数组本身无法区分「初始 []」「失败
   * 后的 []」与「成功空列表」——收藏组精确空组判定（Sidebar recentGroupState）
   * 必须以显式状态为准：pending/failed → 统一 unknown，不得判「无会话」。
   */
  const directoriesState = ref<'pending' | 'loaded' | 'failed'>('pending')

  async function loadDirectories(): Promise<void> {
    // F7：独立 seq——快速连续刷新时旧响应不得覆盖新结果。
    const seq = ++dirsSeq
    try {
      const dirs = await getDirectories()
      if (seq !== dirsSeq) return
      directories.value = dirs
      directoriesState.value = 'loaded'
    } catch {
      // 目录数据失败不阻塞会话列表；切换器呈现空态，刷新按钮可重试。
      // F4：失败显式落状态（directories 保持旧值，但权威性已失——空组判定
      // 须回退 unknown，不得把旧数据当作精确依据）。
      if (seq === dirsSeq) directoriesState.value = 'failed'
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
   * B5a-5：对 changed 集合做 per-sid skeleton 精拉。
   *
   * 入口必须保持同步；请求 fire-and-forget。每个请求捕获发起时的 loadSeq 与
   * sid 请求代次；目录切换/搜索重载后 loadSeq 变化，或同 sid 新请求发起后，
   * 迟到响应一律丢弃。
   */
  function discoverChanged(changed: string[], frameDirectory?: string): void {
    const uniqueSids = [...new Set(changed)]
    if (uniqueSids.length > CHANGED_DISCOVERY_LIMIT) {
      void load()
      return
    }

    const targets: Array<{ sid: string; directory: string }> = []
    if (typeof frameDirectory === 'string') {
      for (const sid of uniqueSids) targets.push({ sid, directory: frameDirectory })
    } else {
      for (const sid of uniqueSids) {
        const cachedDirectory = lookupSidDirectory(sid)
        if (cachedDirectory === null) {
          // fail-open：缓存不完整时以权威全量列表恢复，不猜 sid 的目录。
          void load()
          return
        }
        targets.push({ sid, directory: cachedDirectory })
      }
    }

    const targetsWithGeneration = targets.map((target) => {
      const gen = (skeletonRequestGenerations.get(target.sid) ?? 0) + 1
      skeletonRequestGenerations.set(target.sid, gen)
      return { ...target, gen }
    })
    const seq = loadSeq
    void Promise.allSettled(
      targetsWithGeneration.map(({ sid, directory: targetDirectory, gen }) =>
        // 任务 1（changed-refinement）：经共享去重层精拉——与 useRecentSessions
        // 的 changed 定向 upsert 合并同帧重复单查；自身 seq/gen 守卫不变。
        fetchSessionSkeletonCached(sid, targetDirectory).then((skeleton) => ({
          sid,
          targetDirectory,
          gen,
          skeleton,
        })),
      ),
    ).then((results) => {
      if (seq !== loadSeq) return

      results.forEach((result, index) => {
        const target = targetsWithGeneration[index]
        if (target === undefined || skeletonRequestGenerations.get(target.sid) !== target.gen) return

        if (result.status === 'fulfilled') {
          const { skeleton, targetDirectory } = result.value
          recordSidDirectory(skeleton.id, skeleton.directory)

          // 缺 directory 的 digest 只能经缓存定位；若当前显式目录与缓存目标
          // 不同，保持 F6 的当前视图不变。默认目录视图（null）不做此比较。
          if (typeof directory.value === 'string' && targetDirectory !== directory.value) {
            return
          }

          if (skeleton.directory !== targetDirectory) {
            sessions.value = sessions.value.filter((session) => session.id !== skeleton.id)
            return
          }

          const next = sessions.value.filter((session) => session.id !== skeleton.id)
          next.push(skeleton)
          next.sort(compareSessions)
          sessions.value = next
          return
        }

        // 404 表示 skeleton 已删除，成员/非成员统一 remove；其它失败只隔离
        // 当前 sid，不改变列表和整体 error/loading 状态。
        if (result.reason instanceof ApiError && result.reason.httpStatus === 404) {
          sessions.value = sessions.value.filter((session) => session.id !== target.sid)
        }
      })
    })
  }

  /**
   * 权威判定：status 精确等于 'busy' 或 'idle' 才算权威帧；
   * 未知字符串 / 缺失 → 旧 sidecar 路径（走补偿），杜绝把噪音当权威。
   */
  function isAuthoritativeStatus(status: string | undefined): boolean {
    return status === 'busy' || status === 'idle'
  }

  /**
   * 消费一条 digest（已过 ready 门 / 落地重放共用）：
   * F6 目录过滤 → 帧 sid 的 F4 watermark/乐观 busy/节流调度；changed 集合
   * 另行做 per-sid skeleton 精拉（不受成员守卫影响）。
   * deferSchedule：落地重放时为 true（紧跟的立刻补偿刷新已覆盖调度需求）。
   * 返回 true 表示本帧携带权威 status 且已被消费覆盖（补偿门判据）。
   */
  function consumeDigest(payload: DigestPayload, deferSchedule = false): boolean {
    const sid = payload.sessionID
    if (!sid) return false

    // digest 帧是确定性 sid→directory 事实来源；即使当前显式目录过滤掉了
    // 该帧，也可以安全回填缓存，供后续缺 directory 帧使用。
    if (typeof payload.directory === 'string') {
      recordSidDirectory(sid, payload.directory)
    }

    // F6：显式选中目录时，异目录 digest 直接忽略（null=默认目录无法比对）。
    if (
      typeof payload.directory === 'string' &&
      typeof directory.value === 'string' &&
      payload.directory !== directory.value
    ) {
      return false
    }

    const changed = Array.isArray(payload.changed)
      ? [...new Set(payload.changed.filter((changedSid): changedSid is string => typeof changedSid === 'string' && changedSid !== ''))]
      : []
    const hasChanged = changed.length > 0
    const isMember = sessions.value.some((s) => s.id === sid)

    // 旧 digest 的成员守卫保持不变；changed 路径本身不受该守卫阻断，因而能
    // 发现尚未进入当前列表的新 sid。
    if (!isMember && !hasChanged) return false

    // deleted 帧 → 从列表移除 + 清 status
    if (payload.deleted === true) {
      if (isMember) {
        sessions.value = sessions.value.filter((s) => s.id !== sid)
        optimisticBusy.delete(sid)
        const next = { ...statuses.value }
        delete next[sid]
        statuses.value = next
      }
      if (hasChanged) discoverChanged(changed, payload.directory)
      // deleted 帧视为权威（无需补偿刷新）
      return true
    }

    // 权威 status 帧：写 statuses.value[sid] 直接覆盖（不走乐观 busy）
    if (isAuthoritativeStatus(payload.status)) {
      if (isMember) {
        const wm = advanceWatermark(watermarks.get(sid) ?? null, payload)
        if (wm !== null) {
          watermarks.set(sid, wm)
          const entry: SessionStatusEntry = {
            type: payload.status as 'busy' | 'idle',
            turnIncarnation: payload.turnIncarnation,
            turn: payload.turn,
          }
          // lastError 三态：Object.hasOwn 区分缺失与显式值
          if (Object.hasOwn(payload, 'lastError')) {
            // busy + 显式 null → 清除 sticky（不设 lastError 字段）
            if (!(payload.status === 'busy' && payload.lastError === null)) {
              entry.lastError = payload.lastError
            }
          }
          optimisticBusy.delete(sid)
          statuses.value = { ...statuses.value, [sid]: entry }
        }
      }
      if (hasChanged) discoverChanged(changed, payload.directory)
      return true
    }

    // 非权威帧：现有乐观 busy 逻辑（走补偿刷新）
    if (isMember) {
      // F4（R5）：watermark 幂等——重复/回退/相等 payload 一律抑制旧副作用。
      const wm = advanceWatermark(watermarks.get(sid) ?? null, payload)
      if (wm !== null) {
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
    }

    if (hasChanged) discoverChanged(changed, payload.directory)
    return false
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
    directoriesState,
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

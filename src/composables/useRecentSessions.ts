/**
 * 「近期任务」聚合（m4-plan §2 M4A + **B5b-1 v4 全局列表 + consumer 状态机**）：
 *
 * v4-only（协商层 detectApiMode 门闿保证 globalSessions）：单次全局
 * `getSessions({parent:'none', limit:500})` 起步 + cursor 续页；客户端按
 * normalizeDirKey(item.directory) 分组 → 各收藏组 top-N + 全局 RECENT 合并
 * （desc(time.updated),desc(id) 平局规则不变）；getSessionStatus() 全局一次
 * （B5a-4）。**绝不携带 directory 参数**（v4 → 400 directory_retired_in_v4）。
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
 * 数据所有权（M4A-001，F4 跨目录模式；B5b-1 失败面 = 「全局请求」语义）：
 * sessions/statuses/partial 只属于最近一次**成功落地**的收藏集
 * （normalize 键集合签名）。收藏集变化的新代拉取发起时立即清空旧代数据
 * （诚实空 + loading）；新代全部失败 → 保留清空态并置 error；同一收藏集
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
import { computed, onScopeDispose, reactive, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { ApiError } from '../api/client'
import { getSessions, getSessionStatus } from '../api/endpoints'
import type { DigestPayload, SessionSkeleton, SessionStatusEntry, SessionsPage } from '../api/protocol'
import { normalizeDirKey } from './useProjectFavorites'
import { lookupSidDirectory, recordSidDirectory } from './sidDirectoryCache'
import { fetchSessionSkeletonCached } from './skeletonFetchCache'
import { toTs } from '../utils/time'

/** 权威判定：status 精确等于 'busy' 或 'idle'。 */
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
 * 既有全局刷新回退阈值保持一致——wire=4 契约下 changed
 * 恒单元素，聚合形状（未来预留）超过该阈值即回退全量刷新，防打爆单查。
 */
const CHANGED_DISCOVERY_LIMIT = 20

/* ---------------- T7（ux-batch-d #6）：composite busy 拓扑 ---------------- */

/** 拓扑分页单页 limit（与全局列表同值；v4-contract §4.1 域 1..500）。 */
const TOPOLOGY_PAGE_LIMIT = 500
/** 拓扑翻页硬上限 10 页（≤5000 会话）；超限 → partial + topologyComplete=false。 */
const TOPOLOGY_PAGE_MAX = 10

/** T7 统一复合键 `${directory}\u0000${sid}`（Global Constraints；禁止手写拼接）。 */
export type SessionKey = `${string}\u0000${string}`

/** T7 复合键构造 helper（唯一合法构造途径，防分隔符漂移）。 */
export function sessionKey(directory: string, sid: string): SessionKey {
  return `${directory}\u0000${sid}`
}

/** T7：复合忙碌状态（selfBusy=自身 busy；busy* = 子树内 busy 后代聚合）。 */
export interface CompositeStatus {
  selfBusy: boolean
  busyChildCount: number
  /** ≤3 个 busy 后代原始标题样本（不掺「另 N 个」文案）。 */
  busyChildTitleSamples: string[]
  /** = max(0, busy 后代总数 - 3)。 */
  busyChildOverflowCount: number
}

/** 拓扑索引孩子条目（subagentIndex 值元素）。 */
interface TopoChild {
  id: string
  parentID: string
  directory: string
  title?: string
}

/** 邻接最小接口（rollup 消费；便于测试以计数代理包装）。 */
interface TopoAdjacency {
  get(key: SessionKey): TopoChild[] | undefined
  values(): IterableIterator<TopoChild[]>
}

/** busy 后代聚合（只累计 count/≤3 标题样本/overflow，不保存后代集合）。 */
interface BusyAgg {
  count: number
  samples: string[]
  overflow: number
}

/**
 * T7 迭代 postorder rollup（三色环防护，O(V+E)，每节点至多两次邻接 get）：
 * 对 nodes ∪ 拓扑引用节点 计算 CompositeStatus。纯函数（可独立 spy 测试）。
 * 语义：busyChildCount/samples/overflow = 子树内 busy **后代**（不含自身）。
 */
export function rollupCompositeStatuses(
  nodes: Array<{ key: SessionKey; sid: string; title?: string }>,
  adjacency: TopoAdjacency,
  raw: Record<string, SessionStatusEntry>,
): Map<SessionKey, CompositeStatus> {
  const registry = new Map<SessionKey, { sid: string; title?: string }>()
  for (const n of nodes) if (!registry.has(n.key)) registry.set(n.key, { sid: n.sid, title: n.title })
  // 拓扑引用的 child/parent 节点也入 registry（中间节点与未入列表的根都要有 entry）。
  for (const children of adjacency.values()) {
    for (const c of children) {
      const ck = sessionKey(c.directory, c.id)
      if (!registry.has(ck)) registry.set(ck, { sid: c.id, title: c.title })
      const pk = sessionKey(c.directory, c.parentID)
      if (!registry.has(pk)) registry.set(pk, { sid: c.parentID })
    }
  }
  const busy = (sid: string): boolean => raw[sid]?.type === 'busy'
  const EMPTY: BusyAgg = { count: 0, samples: [], overflow: 0 }
  // 三色：1=gray（在栈上）2=black（agg 已算毕）；absent=white。
  const color = new Map<SessionKey, 1 | 2>()
  const agg = new Map<SessionKey, BusyAgg>()
  for (const startKey of [...registry.keys()]) {
    if (color.has(startKey)) continue
    const stack: Array<[SessionKey, 0 | 1]> = [[startKey, 0]]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      const key = frame[0]
      if (frame[1] === 0) {
        if (color.has(key)) {
          stack.pop() // gray=环回边跳过 / black=已算毕（共享子树）
          continue
        }
        color.set(key, 1)
        frame[1] = 1
        const seen = new Set<SessionKey>()
        for (const ch of adjacency.get(key) ?? []) {
          const ck = sessionKey(ch.directory, ch.id)
          if (seen.has(ck)) continue // 重复边去重
          seen.add(ck)
          if (!color.has(ck)) stack.push([ck, 0])
        }
      } else {
        stack.pop()
        let count = 0
        let overflow = 0
        const samples: string[] = []
        const seen = new Set<SessionKey>()
        for (const ch of adjacency.get(key) ?? []) {
          const ck = sessionKey(ch.directory, ch.id)
          if (seen.has(ck)) continue
          seen.add(ck)
          const childAgg = agg.get(ck) ?? EMPTY
          count += childAgg.count
          overflow += childAgg.overflow
          for (const t of childAgg.samples) {
            if (samples.length < 3) samples.push(t)
            else overflow += 1
          }
          if (busy(ch.id)) {
            count += 1
            if (samples.length < 3) samples.push(ch.title ?? '')
            else overflow += 1
          }
        }
        agg.set(key, { count, samples, overflow })
        color.set(key, 2)
      }
    }
  }
  const out = new Map<SessionKey, CompositeStatus>()
  for (const [key, node] of registry) {
    const a = agg.get(key) ?? EMPTY
    out.set(key, {
      selfBusy: busy(node.sid),
      busyChildCount: a.count,
      busyChildTitleSamples: a.samples,
      busyChildOverflowCount: a.overflow,
    })
  }
  return out
}

export interface UseRecentSessionsOptions {
  favorites: Ref<string[]>
  /** 合并后保留条数（缺省 10；两模式共用——v4 各收藏组 top-N 同值）。 */
  top?: number
  /**
   * T7（ux-batch-d #6）：启用 composite busy 拓扑（默认关闭）。
   * 开启后 refresh 追加 `parent:'all'` 拓扑分页请求，并暴露
   * compositeStatuses/topologyComplete。关闭时零额外请求（既有消费者不变）。
   */
  topology?: boolean
}

export interface UseRecentSessionsReturn {
  sessions: Ref<SessionSkeleton[]>
  /** 截断前全量快照（N2/projectGroups 数据源；MainShell id-only 兜底匹配消费）。 */
  fullMerged: Ref<SessionSkeleton[]>
  /** 跨目录状态表：键 `directory\0sid`（M4A-003；用 item 自身 directory）。 */
  statuses: Ref<Record<string, SessionStatusEntry>>
  loading: Ref<boolean>
  error: Ref<string | null>
  /**
   * 未完整覆盖目录（B2 后统一 **normalizeDirKey 键**）：非精确态
   * （!complete || degraded）下未满 top-N 的收藏组 + 触达全局翻页硬上限
   * （capped，全局合并限制）时全部收藏组。
   */
  partial: Ref<string[]>
  /**
   * B2：项目展开数据源——按 normalizeDirKey 索引的**完整已加载**分组（不随全局
   * RECENT top-N 截断；= 全局快照全量目录分组）。「已加载 N / 服务器有效 M」
   * 语义的 N 即分组长度（N<M → 可能不完整）。
   */
  projectGroups: ComputedRef<Record<string, SessionSkeleton[]>>
  /**
   * N2（rev-sgpt stage 复审)：收藏目录最近活动表（normalizeDirKey → max(time.updated)），
   * 从**截断前**的全局累积快照派生。
   */
  activityByKey: ComputedRef<Record<string, number>>
  /** 数据源降级（首屏 degraded / 503 降级页）→ 视图层「数据可能不完整」。 */
  degraded: Ref<boolean>
  /** T1（v4-adoption）：页级降级旗标（envelope degraded 透出；ContextTab sessionPageDegraded 数据源）。 */
  pageDegraded: Ref<boolean>
  /** 已到精确终点（最后一次续页 complete && !degraded；空组/精确计数判据）。 */
  precise: Ref<boolean>
  /** 触达页数硬上限（partial +「加载更多」入口；loadMore() 手动续拉）。 */
  hasMore: Ref<boolean>
  /** 收藏组数据（normalize 目录键 → 该目录非 archived 根会话 desc；Sidebar 收藏行数据源）。 */
  groupsByKey: Ref<Record<string, SessionSkeleton[]>>
  /** 立刻重拉（代次守卫内；收藏集空 → 清空状态）。取消在途节流 timer。 */
  refresh(): Promise<void>
  /** 手动续拉（「加载更多」；从已存 cursor 继续，累积去重；不复用自动循环）。 */
  loadMore(): Promise<void>
  /** digest 帧入口：消费 payload 内嵌 status + deleted 帧 + changed 定向精拉。 */
  onDigest(payload: DigestPayload): void
  /** server.connected / resync 帧入口：与 digest 共用同一节流窗口。 */
  onResync(): void
  /**
   * 返回指定根会话的子活动提升时间戳，若无返回 null。调用方自行与 updated 取 max。
   * 供 UI 车道在排序/展示时使用。
   */
  childActivityOf(directory: string, rootSid: string): number | null
  /**
   * 本地即时更新标题（sessions/fullMerged/groupsByKey 三处同步）。
   * 返回是否命中条目。SSE digest 后续到达时自然校正。
   */
  updateLocalTitle(sid: string, title: string): boolean
  /**
   * T7（ux-batch-d #6）：复合忙碌状态表（键 sessionKey(directory,sid)）。
   * selfBusy=自身；busy* = 子树内 busy 后代聚合（迭代 postorder，O(V+E)）。
   */
  compositeStatuses: ComputedRef<Map<SessionKey, CompositeStatus>>
  /**
   * T7：拓扑快照完整性（全局属性，不藏在 map entry 里）。初始 false；
   * refreshTopology 进行中 false；仅完整快照原子提交后 true；clearData 清空。
   */
  topologyComplete: Readonly<Ref<boolean>>
}

/** updated → epoch ms；缺失/非法 → 0（沉底语义，既有断言见 useRecentSessions.test.ts）。
 *  wire v4 为 epoch ms 数字（{"updated":1787233344774}），string 为上游旧形状
 *  容忍——统一经 toTs 归一（数字直取 / ISO+纯数字串走解析）。 */
function updatedTs(s: SessionSkeleton): number {
  return toTs(s.time?.updated) ?? 0
}

/** Lane E1：子会话活动提升版 comparator——effectiveUpdated = max(s.time.updated,
 *  childActivityByRootKey.get(directory\u0000sid))，降序、tie-break id。只影响根列表排序。 */
function compareDescWithChildActivity(
  a: SessionSkeleton,
  b: SessionSkeleton,
  childMap: Map<string, number>,
): number {
  const keyA = `${normalizeDirKey(a.directory)}\u0000${a.id}`
  const keyB = `${normalizeDirKey(b.directory)}\u0000${b.id}`
  const aEff = Math.max(updatedTs(a), childMap.get(keyA) ?? -Infinity)
  const bEff = Math.max(updatedTs(b), childMap.get(keyB) ?? -Infinity)
  const d = bEff - aEff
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
  const topologyEnabled = opts.topology === true

  const sessions = ref<SessionSkeleton[]>([])
  /** N2：截断前全量快照（activityByKey 数据源；随 sessions 同代落地/清空）。 */
  const fullMerged = ref<SessionSkeleton[]>([])
  const statuses = ref<Record<string, SessionStatusEntry>>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const partial = ref<string[]>([])
  const degraded = ref(false)
  /** T1（v4-adoption）：页级降级旗标——global 加载器解析 envelope degraded 透出，
   *  与 degraded 同源；独立暴露供 ContextTab 的 sessionPageDegraded prop 消费。 */
  const pageDegraded = ref(false)
  const precise = ref(false)
  const hasMore = ref(false)
  /** 收藏组（normalize 键 → desc 会话数组）。 */
  const groupsByKey = ref<Record<string, SessionSkeleton[]>>({})

  /** Lane E1：子会话活动提升根排序——key=`directory\u0000rootSid`，value=子会话 time.updated 时间戳。
   *  子会话被删除时保留值（简化语义）。全量刷新时清空。 */
  const childActivityByRootKey = reactive(new Map<string, number>())

  /** 代次守卫：每次 refresh/loadMore 自增；收藏集变化在途的旧响应按代次丢弃。 */
  let gen = 0
  let pendingRefresh = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastFetchAt = 0
  /** 最近一次成功落地的收藏集签名（数据所有权判据，M4A-001）。 */
  let lastSuccessKey: string | null = null
  /** 续拉状态（跨 loadMore 保留；refresh 重置）。 */
  let globalCursor: string | null = null
  let globalItems: SessionSkeleton[] = []

  /* ---------------- T7（ux-batch-d #6）：composite busy 状态源 ---------------- */

  /**
   * 原始状态表（严格以 wire sid 为键，不调 sessionKey()）：全量 status 请求
   * 原子替换（gen+epoch 双门）；digest authoritative/deleted 直接增删；
   * clearData 清空并 ++epoch（清理前的迟到全量响应不得回填）。
   */
  const rawStatusesBySid = shallowRef<Record<string, SessionStatusEntry>>({})
  /** epoch 防覆盖竞态：digest/deleted/clearData 写表前自增；全量响应按捕获值比对。 */
  let rawStatusEpoch = 0

  /** digest 帧驱动的 raw 表增删（先 ++epoch 再写——压过在途全量响应的整表替换）。 */
  function applyRawStatusDigest(sid: string, entry: SessionStatusEntry | null): void {
    rawStatusEpoch++
    const next = { ...rawStatusesBySid.value }
    if (entry === null) delete next[sid]
    else next[sid] = entry
    rawStatusesBySid.value = next
  }

  /** 子会话拓扑索引（parent 键一律 sessionKey(child.directory, child.parentID)）。 */
  const subagentIndex = shallowRef<Map<SessionKey, TopoChild[]>>(new Map())
  /** 拓扑完整性（全局属性；初始 false——首份完整快照提交前不得显示确定 idle）。 */
  const topologyComplete = ref(false)
  /** 拓扑代次：refreshTopology 自增；迟到轮在联合提交门整轮丢弃（index+complete 一并）。 */
  let topoGen = 0

  /**
   * T7 独立拓扑刷新：分页 `parent:'all'` 取全量（含子会话）至取完/硬上限 10 页。
   * 提交策略：局部临时 Map 构建 → 一次性原子提交；页失败重试一次，仍失败 →
   * 提交 partial + complete=false；10 页截断 → partial + complete=false。
   * 触发：初次 load / digest 节流刷新 / 手工 refresh（favorites 非空路径）。
   */
  async function refreshTopology(): Promise<void> {
    const myGen = ++topoGen
    topologyComplete.value = false // 刷新期间 incomplete（防间隙短暂误报完整）
    const next = new Map<SessionKey, TopoChild[]>()
    let cursor: string | undefined
    let complete = false
    let pages = 0
    for (;;) {
      if (pages >= TOPOLOGY_PAGE_MAX) break // 截断：complete 保持 false
      let page: SessionsPage | null = null
      for (let attempt = 0; attempt <= 1 && page === null; attempt++) {
        try {
          const p = await getSessions({ parent: 'all', limit: TOPOLOGY_PAGE_LIMIT, cursor })
          if (myGen !== topoGen) return
          if (p === null || typeof p !== 'object' || !Array.isArray(p.items)) {
            throw new TypeError('bad topology page')
          }
          page = p
        } catch {
          page = null // 本attempt失败；attempt<=1 → 同 cursor 重试一次
        }
      }
      if (page === null) break // 两连败 → 停止翻页，提交本轮 partial
      pages += 1
      for (const s of page.items) {
        if (!s.parentID) continue // 根会话不入孩子索引（其忙碌经 raw 表 selfBusy 表达）
        const pk = sessionKey(s.directory, s.parentID)
        const list = (next.get(pk) ?? []).filter((c) => c.id !== s.id) // 跨页同 id 后者覆盖
        list.push({ id: s.id, parentID: s.parentID, directory: s.directory, title: s.title })
        next.set(pk, list)
      }
      if (page.complete) {
        complete = true
        break
      }
      const nxt = page.nextCursor
      if (nxt === null || nxt === undefined || nxt === '') break
      cursor = nxt
    }
    // generation 联合提交门（三种结束路径统一经此段；迟到轮 index+complete 一并丢弃）
    if (myGen !== topoGen) return
    subagentIndex.value = next
    topologyComplete.value = complete
  }

  /** 取消在途 trailing timer（强制 refresh 前置，M4A-002）。 */
  function cancelScheduled(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingRefresh = false
  }

  /** 清空全部落地状态（收藏集空 / 新代解绑，M4A-001；含降级旗标）。 */
  function clearData(): void {
    sessions.value = []
    fullMerged.value = []
    statuses.value = {}
    partial.value = []
    groupsByKey.value = {}
    degraded.value = false
    precise.value = false
    hasMore.value = false
    childActivityByRootKey.clear()
    // T7：raw 状态表 + 拓扑同步清空；epoch/topoGen 递增使清理前的迟到响应全部作废。
    rawStatusEpoch++
    rawStatusesBySid.value = {}
    topoGen++
    subagentIndex.value = new Map()
    topologyComplete.value = false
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
    // N6：原型键目录名（__proto__/constructor）下普通 {} 的赋值会改写原型而非
    // 落自有键——分组表必须用 null 原型对象（与 projectGroups/activityByKey 同规）。
    const groups = Object.create(null) as Record<string, SessionSkeleton[]>
    for (const s of nonArchived) {
      const k = normalizeDirKey(s.directory)
      ;(groups[k] ??= []).push(s)
    }
    for (const k of Object.keys(groups)) groups[k].sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
    const favKeys = new Set(dirs.map(normalizeDirKey))
    const favGroups = Object.create(null) as Record<string, SessionSkeleton[]>
    for (const k of favKeys) {
      if (groups[k] !== undefined) favGroups[k] = groups[k]
    }
    groupsByKey.value = favGroups
    // RECENT 合并：收藏目录会话合并 desc 取 top（语义保留）。
    const favSessions = nonArchived.filter((s) => favKeys.has(normalizeDirKey(s.directory)))
    favSessions.sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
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
    const requestEpoch = rawStatusEpoch // T7：全量 status 请求发出前捕获 epoch
    const [run, statusMap] = await Promise.all([runGlobalLoop(myGen), fetchStatus()])
    if (myGen !== gen || run.aborted) return
    // T7：全量刷新落地即触发拓扑刷新（settle 之前发出请求；独立 topoGen，
    // fire-and-forget）。仅在显式开启 topology 时（默认关闭——既有消费者零变化）。
    if (topologyEnabled) void refreshTopology()
    // T7 epoch 门：请求窗口内无 digest 写入（epoch 未变）→ 原子替换 raw 表；
    // 失败（null）不替换（保留 digest 已写入的更新鲜状态）。迟到 epoch → 静默丢弃。
    if (statusMap != null && requestEpoch === rawStatusEpoch) {
      rawStatusesBySid.value = statusMap
    }
    settleGlobal(run, statusMap, dirs, myKey)
  }

  /** 手动续拉（loadMore：从已存 cursor 续读，累积去重；不复用自动循环触发）。 */
  async function loadMoreGlobal(myGen: number, myKey: string, dirs: string[]): Promise<void> {
    const requestEpoch = rawStatusEpoch
    const [run, statusMap] = await Promise.all([
      runGlobalLoop(myGen, { items: globalItems, cursor: globalCursor ?? undefined }),
      fetchStatus(),
    ])
    if (myGen !== gen || run.aborted) return
    if (statusMap !== null && requestEpoch === rawStatusEpoch) {
      rawStatusesBySid.value = statusMap
    }
    settleGlobal(run, statusMap, dirs, myKey)
  }

  async function refresh(): Promise<void> {
    const myGen = ++gen
    cancelScheduled() // M4A-002：强制刷新作废已排定的节流触发
    childActivityByRootKey.clear() // 全量刷新清空子活动提升，接受后端顺序
    const dirs = opts.favorites.value
    const myKey = dirsSignature(dirs)
    if (dirs.length === 0) {
      clearData()
      loading.value = false
      error.value = null
      return
    }
    if (myGen !== gen) return
    if (myKey !== lastSuccessKey) {
      // M4A-001：新收藏集与旧数据解绑——发起即清空（诚实空 + loading）。
      clearData()
      error.value = null
    }
    loading.value = true
    lastFetchAt = Date.now()
    try {
      await refreshGlobal(myGen, myKey, dirs)
    } catch (err) {
      if (myGen !== gen) return
      // 全局请求整体失败（失败面语义，框架沿用 M4A-001/004）。
      if (myKey !== lastSuccessKey) {
        clearData()
      }
      partial.value = []
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      if (myGen === gen) loading.value = false
    }
  }

  async function loadMore(): Promise<void> {
    if (!hasMore.value || loading.value) return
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
    for (const k of Object.keys(groups)) groups[k].sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
    return groups
  })

  /** 5s trailing 节流（与 useDirectories 恢复窗口同款）。 */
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
   * T7：复合忙碌状态表——依赖 rawStatusesBySid（sid 直查）+ subagentIndex（SessionKey
   * 邻接）→ 迭代 postorder rollup；节点集 = fullMerged 根会话 ∪ 拓扑引用节点。
   */
  const compositeStatuses: ComputedRef<Map<SessionKey, CompositeStatus>> = computed(() =>
    rollupCompositeStatuses(
      fullMerged.value.map((s) => ({ key: sessionKey(s.directory, s.id), sid: s.id, title: s.title })),
      subagentIndex.value,
      rawStatusesBySid.value,
    ),
  )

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
    merged.sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
    fullMerged.value = merged
    sessions.value = merged.slice(0, top)
    // groupsByKey 定点更新（deleted 移除同款展开方式：旧键移除 + 新键插入）
    const nextGroups = Object.assign(Object.create(null) as Record<string, SessionSkeleton[]>, groupsByKey.value)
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
      group.sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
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
   * 精拉经任务 1 共享层（fetchSessionSkeletonCached）；apply 前 gen/收藏集
   * 签名双守卫，迟到结果整批丢弃。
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
      let childActivityRecorded = false
      for (const skeleton of skeletons) {
        recordSidDirectory(skeleton.id, skeleton.directory)
        // Lane E1：子会话 skeleton 带 parentID → 若父根在列表，提升其排序位置
        if (skeleton.parentID) {
          const parent = fullMerged.value.find(
            (s) => s.id === skeleton.parentID && !s.parentID,
          )
          if (parent) {
            const key = `${normalizeDirKey(skeleton.directory)}\u0000${skeleton.parentID}`
            const ts = updatedTs(skeleton)
            if (ts > 0) {
              childActivityByRootKey.set(key, Math.max(childActivityByRootKey.get(key) ?? 0, ts))
              childActivityRecorded = true
            }
          }
        }
        applySessionUpsert(skeleton)
      }
      // 若子活动已记录但 applySessionUpsert 因子会话不可插入（parentID 过滤）未触发重排，
      // 显式重排所有视图以反映提升后的排序
      if (childActivityRecorded) {
        const merged = [...fullMerged.value].sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
        fullMerged.value = merged
        sessions.value = merged.slice(0, top)
        const nextGroups = Object.assign(Object.create(null) as Record<string, SessionSkeleton[]>, groupsByKey.value)
        for (const k of Object.keys(nextGroups)) {
          nextGroups[k] = [...nextGroups[k]].sort((a, b) => compareDescWithChildActivity(a, b, childActivityByRootKey))
        }
        groupsByKey.value = nextGroups
      }
    } catch {
      if (myGen !== gen || myKey !== dirsSignature(opts.favorites.value)) return
      scheduleThrottled() // 一次性兜底，不重试风暴
    }
  }

  /**
   * digest 帧消费 status + deleted + changed 定向精拉。
   *
   * directory 解析链：payload.directory → sidDirectoryCache → 不可解析（跳过 status 写）。
   * deleted 帧 → 清 statuses key + 列表/groupsByKey 定点移除。
   * changed 命中 → per-sid 定向精拉 upsert；否则（缺省 changed / 各类 fallback）
   * 连续 digest 经 5s trailing 合并为一次 global refresh（复用既有 refresh 的
   * ETag 条件请求）。
   */
  function handleDigest(payload: DigestPayload): void {
    const dir = payload.directory ?? lookupSidDirectory(payload.sessionID)

    // deleted 帧：从 fullMerged 移除 + 清 statuses（定点移除，零网络）
    if (payload.deleted === true) {
      fullMerged.value = fullMerged.value.filter((s) => s.id !== payload.sessionID)
      applyRawStatusDigest(payload.sessionID, null) // T7：raw 表同步删除（先 ++epoch）
      if (dir !== null) {
        const key = `${dir}\u0000${payload.sessionID}`
        const next = { ...statuses.value }
        delete next[key]
        statuses.value = next
        // global 列表下 groupsByKey 亦为全量派生视图 → 同步定点移除
        const norm = normalizeDirKey(dir)
        const group = groupsByKey.value[norm]
        if (group !== undefined) {
          groupsByKey.value = Object.assign(
            Object.create(null) as Record<string, SessionSkeleton[]>,
            groupsByKey.value,
            { [norm]: group.filter((s) => s.id !== payload.sessionID) },
          )
        }
      }
      // 重派生 sessions top-N
      sessions.value = fullMerged.value.slice(0, top)
      return
    }

    // T7：raw 表按 sid 直写（directory 不可解析也写入——raw 表以 sid 为键，
    // 先 ++epoch 压过在途全量响应的整表替换）。
    if (isAuthoritativeStatus(payload.status)) {
      applyRawStatusDigest(payload.sessionID, {
        type: payload.status as 'busy' | 'idle',
        turnIncarnation: payload.turnIncarnation,
        turn: payload.turn,
      })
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
    }

    // 任务 2（changed-refinement）：wire=4 契约 §7.2——digest 帧出现即该 sid
    // 变更，changed 恒单元素 [帧sid]（数组形状为聚合预留）。命中时走 per-sid
    // 定向精拉 upsert（经任务 1 共享层）；超限/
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

  /** Lane E1：返回子活动提升时间戳或 null，调用方自行与 updated 取 max。 */
  function childActivityOf(directory: string, rootSid: string): number | null {
    const val = childActivityByRootKey.get(`${normalizeDirKey(directory)}\u0000${rootSid}`)
    return val ?? null
  }

  /** Lane E1：本地即时更新标题（sessions/fullMerged/groupsByKey 三处同步）。
   *  返回是否命中条目。SSE digest 后续到达时自然校正。 */
  function updateLocalTitle(sid: string, title: string): boolean {
    let hit = false
    for (const s of sessions.value) {
      if (s.id === sid) { s.title = title; hit = true }
    }
    for (const s of fullMerged.value) {
      if (s.id === sid) { s.title = title; hit = true }
    }
    for (const group of Object.values(groupsByKey.value)) {
      for (const s of group) {
        if (s.id === sid) { s.title = title; hit = true }
      }
    }
    return hit
  }

  return {
    sessions,
    fullMerged,
    statuses,
    loading,
    error,
    partial,
    activityByKey,
    projectGroups,
    degraded,
    pageDegraded,
    precise,
    hasMore,
    groupsByKey,
    refresh,
    loadMore,
    onDigest: handleDigest,
    onResync: scheduleThrottled,
    childActivityOf,
    updateLocalTitle,
    compositeStatuses,
    topologyComplete,
  }
}

<script lang="ts">
// 模块级状态（组件重建不重置——ocdroid 展开记忆模式 + 轻量列表缓存）。
// 键统一为 normalize 后的目录键（M4A-005）；原始路径仅展示与 API 扇出。
// SessionSkeleton 类型来自下方 <script setup> 的 import（两块共享模块作用域）。
import { normalizeDirKey } from '../composables/useProjectFavorites'

/** 目录级折叠记忆：键 = normalize 目录键（默认目录 = DEFAULT_ROW_KEY）。 */
const moduleExpanded = new Map<string, boolean>()
/** 非当前目录的 project 会话轻量缓存（键 = normalize 目录键）。 */
const moduleLightSessions = new Map<string, SessionSkeleton[]>()
/**
 * F2（rev stage）：每目录轻量请求代次（键 = normalize 目录键）。ReadyShell 重建
 * 期旧实例的迟到响应代次落后 → 写缓存前丢弃，不覆盖新实例已落地的新数据。
 */
const moduleLightSeq = new Map<string, number>()
/**
 * N9（rev-sgpt 终判）：每目录缓存代次——写入 moduleLightSessions 时记录当时的
 * moduleLightSeq 值。缓存有效性 = cacheSeq 与当前 moduleLightSeq 一致：某次 bump
 * （卸载/切走作废在途）后缓存代次落后 → 视为 stale，ensureIfStale 必重拉。
 * 解 N9 交错：resync 在途期间卸载时旧缓存 C0 不被误当有效（不丢刷新义务），
 * 同时保留缓存（冷缓存快速重展开体验不受损，仅强制重验）。
 */
const moduleCacheSeq = new Map<string, number>()

/** 仅供测试复位模块级记忆（HomeView.test / 组件测试 beforeEach 调用）。 */
export function __resetSidebarMemory(): void {
  moduleExpanded.clear()
  moduleLightSessions.clear()
  moduleLightSeq.clear()
  moduleCacheSeq.clear()
}
</script>

<script setup lang="ts">
// 侧栏两区重构（m4-plan §2 M4A）：§近期任务（useRecentSessions 平铺 + 相对时间
// + 状态徽标）+ §projects（收藏 project 折叠树：basename 消歧 + 会话数 + 排序
// 切换 + 展开记忆）。当前目录行（含 sidecar 默认目录）置顶，复用 SessionList
// 单目录形态（搜索/徽标/loading 由 useSessionList 供给）；其余收藏目录展开时
// 轻量拉取（getSessions limit=50，模块级缓存）。本组件持本地 UI 状态（排序/
// 折叠/轻量缓存），数据源仍由 HomeView 的 useSessionList + useRecentSessions 供给。
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { getSessions } from '../api/endpoints'
import type {
  DirectoryEntry,
  SessionSkeleton,
  SessionStatusEntry,
} from '../api/protocol'
import { dirBasename, disambiguateByParent } from '../utils/path'
import { formatRelativeTime } from '../utils/time'
import DirectorySwitcher from './DirectorySwitcher.vue'
import SessionList from './SessionList.vue'

const props = defineProps<{
  directories: DirectoryEntry[]
  /** 当前目录；null = sidecar 默认目录（语义不变，useSessionList 供给）。 */
  directory: string | null
  /** 当前目录会话（useSessionList.sessions——当前目录行复用 SessionList）。 */
  sessions: SessionSkeleton[]
  statuses: Record<string, SessionStatusEntry>
  loading?: boolean
  error?: string | null
  truncated?: boolean
  search: string
  /** 近期任务（useRecentSessions.sessions，跨收藏目录合并）。 */
  recentSessions: SessionSkeleton[]
  /** 近期任务状态表（useRecentSessions.statuses；键 `directory\0sid`，M4A-003）。 */
  recentStatuses?: Record<string, SessionStatusEntry>
  /** 近期任务部分失败目录（useRecentSessions.partial，原始路径，M4A-004）。 */
  recentPartial?: string[]
  recentLoading?: boolean
  recentError?: string | null
  /** 收藏原始路径（MRU 序，useProjectFavorites.favorites）。 */
  favorites: string[]
  /** 收藏 normalize 键集合（DirectorySwitcher 星标态）。 */
  favoriteKeys: Set<string>
  /**
   * F2（rev stage）：digest / 手动刷新信号（递增计数）。变化 → 展开收藏行
   * 5s trailing 重拉（新鲜度；resync 之外的慢路径）。
   */
  refreshSignal?: number
  /** F2（rev stage）：resync 信号（递增计数）。变化 → 展开收藏行立即全量重拉。 */
  resyncSignal?: number
  /**
   * N2（rev-sgpt stage 复审）：收藏目录最近活动表（useRecentSessions.activityByKey，
   * 从截断前全量 merged 派生，覆盖 top-10 之外的活跃收藏目录）。键 = normalize 目录键。
   */
  recentActivityByKey?: Record<string, number>
  /**
   * B5b-1 v4 全局模式旗标（useRecentSessions.globalMode）：true 时收藏行数据源
   * 切换到 recentGroupsByKey 全局分组结果——展开收藏行**零独立请求**（§5.1 验收：
   * Sidebar 0 独立拉取）；false = legacy 轻量拉取路径（现状行为，非收藏场景保留）。
   */
  recentGlobalMode?: boolean
  /** B5b-1 v4：数据源降级（首屏 degraded / 503 降级页）→「数据可能不完整」。 */
  recentDegraded?: boolean
  /** B5b-1 v4：已到精确终点（complete && !degraded；真空组判据）。 */
  recentPrecise?: boolean
  /** B5b-1 v4：触达页数硬上限（「加载更多」入口，手动续拉）。 */
  recentHasMore?: boolean
  /** B5b-1 v4：收藏组数据（normalize 键 → desc 会话；useRecentSessions.groupsByKey）。 */
  recentGroupsByKey?: Record<string, SessionSkeleton[]>
  /**
   * F4（rev-sgpt B5b 终审）：/directories 权威状态（useSessionList.
   * directoriesState：pending/loaded/failed）。缺省时从数组形状保守推断
   * （非空 → loaded，空 → pending）——显式状态经本 prop 传递后推断不再参与。
   */
  directoriesState?: 'pending' | 'loaded' | 'failed'
}>()

const emit = defineEmits<{
  'update:directory': [d: string | null]
  'update:search': [v: string]
  select: [s: SessionSkeleton]
  refresh: []
  toggleFavorite: [d: string]
  /** B5b-1 v4：「加载更多」手动续拉（HomeView 接 recent.loadMore）。 */
  loadMoreRecent: []
}>()

/* ----- 折叠记忆：模块级 Map 持久 + 本地响应式镜像（键 = normalize 目录键） ----- */

const DEFAULT_ROW_KEY = '\u0000default'
function rowKey(dir: string | null): string {
  return dir === null ? DEFAULT_ROW_KEY : normalizeDirKey(dir)
}

const expandedRows = ref(new Set<string>())

function isExpanded(key: string): boolean {
  return expandedRows.value.has(key)
}

function setExpanded(key: string, open: boolean, remember = true): void {
  const next = new Set(expandedRows.value)
  if (open) next.add(key)
  else next.delete(key)
  expandedRows.value = next
  if (remember) moduleExpanded.set(key, open)
}

/** 恢复记忆；未见过的键缺省折叠（当前目录行例外——缺省展开，首屏即有会话）。 */
function hydrateExpanded(keys: string[]): void {
  for (const k of keys) {
    if (moduleExpanded.has(k)) setExpanded(k, moduleExpanded.get(k) === true, false)
    else if (k === rowKey(props.directory)) setExpanded(k, true)
  }
}

// M4A-005：统一 normalize 键（map 内为 normalize 键，favorites 需先 rowKey——原 setup 路径漏 map 致重建后折叠）。
hydrateExpanded([rowKey(null), ...props.favorites.map(rowKey)])

// 收藏增删 → 新行按记忆（无记忆=折叠）恢复；切目录 → 该行自动展开。
// F1（rev stage）：折叠/收藏/目录任一变化后扫描展开收藏行——cache 无效即自动
// 拉取（切走的当前目录以展开态重现时不再错显「暂无会话」）。
watch(
  () => props.favorites,
  (favs) => {
    hydrateExpanded(favs.map(rowKey))
    ensureOpenFavoriteRows()
  },
)
watch(
  () => props.directory,
  (d, oldD) => {
    // N1（rev-sgpt stage 复审）：切走的旧当前目录其 light 缓存失效——当前目录期间
    // digest 可能已产生新会话（当前目录行走 SessionList，不经 light cache，缓存滞留旧
    // 数据）；切走后该目录若以展开态重现，过期缓存会令 ensureIfStale 拒绝补拉。
    // 失效后由下方 ensureOpenFavoriteRows 扫描自动补拉（F1 联动）。
    if (typeof oldD === 'string') {
      const oldKey = rowKey(oldD)
      moduleLightSessions.delete(oldKey)
      moduleCacheSeq.delete(oldKey) // N9：缓存代次随缓存删除同步清
      lightError.delete(oldKey)
      // N3（rev-sgpt stage 复审）：同目录在途请求一并作废——旧请求开始于该目录成为
      // 当前目录之前（或在途期间新活动已发生），其结果不含当前目录期间的新状态；
      // bump 代次使旧请求结算时通过不了 seq 检查、无法回写旧快照。若该目录切走后仍
      // 以展开收藏行重现，标记待补拉 → 由旧请求 finally 结算触发 force 补拉拿新代
      // 权威数据（无在途时 ensureOpenFavoriteRows 扫描路径已覆盖）。
      moduleLightSeq.set(oldKey, (moduleLightSeq.get(oldKey) ?? 0) + 1)
      if (lightLoading.get(oldKey) === true && isLightRefreshTarget(oldKey)) {
        lightPendingRefresh.add(oldKey)
      }
    }
    setExpanded(rowKey(d), true)
    ensureOpenFavoriteRows()
  },
)
watch(expandedRows, ensureOpenFavoriteRows)

/* ----- 近期任务：相对时间 60s 心跳（lib-1：递增粒度 + 60s 刷新） ----- */

const nowTick = ref(Date.now())
const tickTimer = setInterval(() => {
  nowTick.value = Date.now()
}, 60_000)
onUnmounted(() => clearInterval(tickTimer))

function titleOf(s: SessionSkeleton): string {
  return s.title && s.title.length > 0 ? s.title : s.id.slice(0, 12)
}

/** 近期任务徽标源：跨目录 statusMap（`directory\0sid` 键，M4A-003）。 */
function recentStatusType(s: SessionSkeleton): string | null {
  return props.recentStatuses?.[`${s.directory}\u0000${s.id}`]?.type ?? null
}

/* ----- projects 区：行模型 + 排序 ----- */

type SortMode = 'activity' | 'name-asc' | 'name-desc'
const SORT_LABELS: Record<SortMode, string> = {
  activity: '最近活动',
  'name-asc': '名称 ↑',
  'name-desc': '名称 ↓',
}
const SORT_ORDER: SortMode[] = ['activity', 'name-asc', 'name-desc']
const sortMode = ref<SortMode>('activity')

function cycleSort(): void {
  sortMode.value = SORT_ORDER[(SORT_ORDER.indexOf(sortMode.value) + 1) % SORT_ORDER.length]
}

const dirByPath = computed(() => {
  const m = new Map<string, DirectoryEntry>()
  for (const d of props.directories) m.set(normalizeDirKey(d.directory), d)
  return m
})

/**
 * /directories 权威状态（F4，rev-sgpt B5b 终审）：显式 prop 优先；未传递时
 * 从数组形状保守推断（非空 → loaded；空 → pending——宁可 unknown 也不误判
 * 精确空组）。HomeView 接线 directoriesState 后推断分支即退役。
 */
const dirAuthority = computed<'pending' | 'loaded' | 'failed'>(() => {
  if (props.directoriesState !== undefined) return props.directoriesState
  return props.directories.length > 0 ? 'loaded' : 'pending'
})

function countOf(dir: string): number | null {
  const e = dirByPath.value.get(normalizeDirKey(dir))
  if (e === undefined) return null
  return e.activeRootSessionCount ?? e.rootSessionCount ?? null
}

/** 当前目录行（置顶）：directory=null 即 sidecar 默认目录。 */
const currentRow = computed(() => {
  const dir = props.directory
  return {
    key: rowKey(dir),
    dir,
    display: dir === null ? '默认目录（sidecar）' : dirBasename(dir),
    count: dir === null ? null : countOf(dir),
    isCurrent: true,
  }
})

/** 收藏行（当前目录已收藏时由置顶行承载，不在重复列出）。 */
interface FavoriteRow {
  key: string
  dir: string
  display: string
  count: number | null
}

const favoriteRows = computed<FavoriteRow[]>(() => {
  // 当前目录已收藏时由置顶行承载，不在重复列出（normalize 键等价判定，M4A-005）。
  const curKey = rowKey(props.directory)
  const favs = props.favorites.filter((d) => rowKey(d) !== curKey)
  const displays = disambiguateByParent(favs)
  return favs.map((d, i) => ({
    key: rowKey(d),
    dir: d,
    display: displays[i] ?? dirBasename(d),
    count: countOf(d),
  }))
})

/**
 * N3/N4（rev-sgpt stage 复审）：目录当前是否仍是「本实例展开的非当前收藏行」——
 * 待补拉结算后的 force 补拉目标复查（用户折叠/取消收藏/切为当前后不再是目标；
 * 卸载后 disposed 亦排除）。
 */
function isLightRefreshTarget(key: string): boolean {
  return !disposed && isExpanded(key) && favoriteRows.value.some((r) => r.key === key)
}

const sortedFavoriteRows = computed<FavoriteRow[]>(() => {
  const rows = [...favoriteRows.value]
  if (sortMode.value === 'name-asc') {
    rows.sort((a, b) => a.display.localeCompare(b.display, 'zh'))
  } else if (sortMode.value === 'name-desc') {
    rows.sort((a, b) => b.display.localeCompare(a.display, 'zh'))
  } else {
    // 最近活动倒序（DirectoryEntry.lastUpdated；未知活动沉底，名称稳定平局）。
    rows.sort(
      (a, b) => activityTs(b.dir) - activityTs(a.dir) || a.display.localeCompare(b.display, 'zh'),
    )
  }
  return rows
})

/* ----- 非当前目录的轻量会话拉取（展开触发 + 模块级缓存） ----- */

const LIGHT_LIMIT = 50
const lightLoading = reactive(new Map<string, boolean>())
const lightError = reactive(new Map<string, string>())
/**
 * N1（rev-sgpt stage 复审）：在途压实标记——刷新信号（refreshSignal trailing 到期 /
 * resyncSignal 立即）到达时目录已有旧请求在途 → 记待补拉（per-dir）；旧请求 finally
 * 结算后清标记并立即补拉一次（代次照常保护；补拉期间的新信号同理累积，同窗口合并）。
 */
const lightPendingRefresh = new Set<string>()
/** N1：本实例发起过 light 请求的目录键（onUnmounted 对这些键 bump 代次，作废在途响应）。 */
const lightRequestedDirs = new Set<string>()
/** N1：本实例已卸载（在途请求结算的 finally 不再发起补拉）。 */
let disposed = false

async function ensureLightSessions(dir: string, opts: { force?: boolean } = {}): Promise<void> {
  const key = rowKey(dir)
  if (lightLoading.get(key) === true) {
    // N1：刷新驱动的重拉在旧请求在途时不被吸收——记待补拉；旧请求开始于恢复事件之前，
    // 其结果不保证包含恢复后状态，须在其结算后补拉一次（懒加载路径不标记）。
    if (opts.force) lightPendingRefresh.add(key)
    return
  }
  lightLoading.set(key, true)
  lightRequestedDirs.add(key)
  // F2（rev stage）：领取本目录请求代次；结算时代次落后（新实例/新请求已发起）
  // → 整体丢弃，迟到旧响应不回写缓存/错误态。
  const mySeq = (moduleLightSeq.get(key) ?? 0) + 1
  moduleLightSeq.set(key, mySeq)
  try {
    const page = await getSessions({ directory: dir, roots: true, limit: LIGHT_LIMIT })
    if ((moduleLightSeq.get(key) ?? 0) !== mySeq) return
    // M4A-006：与近期任务同规过滤 archived（v2 契约 archived 会话不出现在任务列表）。
    moduleLightSessions.set(key, page.items.filter((s) => !s.time?.archived))
    moduleCacheSeq.set(key, mySeq) // N9：缓存代次 = 写入时的请求代次
    lightError.delete(key)
  } catch (err) {
    if ((moduleLightSeq.get(key) ?? 0) !== mySeq) return
    // 失败保留旧缓存；无缓存才展示错误（空列表 + 错误行）。
    if (!moduleLightSessions.has(key)) {
      lightError.set(key, err instanceof Error ? err.message : String(err))
    }
  } finally {
    lightLoading.set(key, false)
    // N1：结算时若有在途期间抵达的刷新信号 → 清标记并立即补拉（防循环：补拉期间
    // 新信号重新累积标记）。N4（rev-sgpt stage 复审）：补拉前复查目标仍属「本实例
    // 展开的非当前收藏行」。N7（rev-sgpt stage 复审）：目标已失（折叠/取消收藏/切为
    // 当前/卸载）时刷新义务不能丢——pending 的语义即「缓存即将被不权威旧快照占据 +
    // 刷新义务」，刚写入的缓存必须剔除，否则目录再次成为展开收藏行时 ensureIfStale
    // 见缓存存在拒绝补拉、旧快照持续显示。仅 pending 存在时删（正常结算不受影响）。
    if (lightPendingRefresh.has(key)) {
      lightPendingRefresh.delete(key)
      if (isLightRefreshTarget(key)) {
        void ensureLightSessions(dir, { force: true })
      } else {
        // N8（rev-sgpt 终判）：删除前校验代次所有权——moduleLightSeq 与模块缓存跨实例
        // 共享，而 pending/disposed/loading 是实例局部：旧实例结算进入 finally 时若缓存
        // 已被新实例请求（新代次）接管（seq ≠ mySeq），不得删除其刚写入的权威缓存；
        // 相等才说明本次结算仍是该 key 的当前所有者 → 删旧快照保 N7 失效事实。
        if ((moduleLightSeq.get(key) ?? 0) === mySeq) {
          moduleLightSessions.delete(key)
          moduleCacheSeq.delete(key) // N9：缓存代次随缓存删除同步清
          lightError.delete(key)
        }
      }
    }
  }
}

/** N9（rev-sgpt 终判）：cache 失效判定——缓存新鲜 = 缓存代次与当前请求代次一致
 * （bump 作废在途后旧缓存代次落后 → stale）。F1 语义保持：none/落后即自动拉取。 */
function ensureIfStale(dir: string): void {
  const key = rowKey(dir)
  const cacheFresh = moduleCacheSeq.get(key) === (moduleLightSeq.get(key) ?? 0)
  if (!cacheFresh && lightLoading.get(key) !== true) {
    void ensureLightSessions(dir)
  }
}

/** 扫描展开的收藏行：cache 无效即自动拉取（watch 驱动，离散事件 + 在途去重防抖）。
 *  B5b-1 v4 全局模式：收藏行数据源 = recentGroupsByKey（零独立请求）→ 直接跳过。 */
function ensureOpenFavoriteRows(): void {
  if (props.recentGlobalMode) return
  for (const row of favoriteRows.value) {
    if (isExpanded(row.key)) ensureIfStale(row.dir)
  }
}

function lightSessionsOf(dir: string): SessionSkeleton[] {
  return moduleLightSessions.get(rowKey(dir)) ?? []
}

/* ----- F2（rev stage）：展开行新鲜度——digest/手动刷新 5s trailing，resync 全量 ----- */

const REFRESH_TRAILING_MS = 5_000
let refreshTrailingTimer: ReturnType<typeof setTimeout> | null = null

/** 无条件重拉展开收藏行（覆盖缓存；在途时记待补拉、结算后补拉一次——N1）。
 *  B5b-1 v4 全局模式：新鲜度由 useRecentSessions digest 节流统一供给 → 跳过。 */
function refreshOpenLightRows(): void {
  if (props.recentGlobalMode) return
  for (const row of favoriteRows.value) {
    if (isExpanded(row.key)) void ensureLightSessions(row.dir, { force: true })
  }
}

function scheduleRefreshOpenRows(): void {
  if (refreshTrailingTimer !== null) return // 窗口内多次信号合并为一次拉取
  refreshTrailingTimer = setTimeout(() => {
    refreshTrailingTimer = null
    refreshOpenLightRows()
  }, REFRESH_TRAILING_MS)
}

watch(
  () => props.refreshSignal,
  (n, o) => {
    if ((n ?? 0) > (o ?? 0)) scheduleRefreshOpenRows()
  },
)
watch(
  () => props.resyncSignal,
  (n, o) => {
    if ((n ?? 0) > (o ?? 0)) refreshOpenLightRows() // 重连恢复：立即全量
  },
)
onUnmounted(() => {
  disposed = true
  // N1（rev-sgpt stage 复审）：作废本实例在途请求的迟到响应——新实例若未请求该 key，
  // 代次不会被自然推进，旧响应仍会写入模块缓存；卸载时对本实例发起过的目录 bump。
  for (const key of lightRequestedDirs) {
    moduleLightSeq.set(key, (moduleLightSeq.get(key) ?? 0) + 1)
  }
  if (refreshTrailingTimer !== null) {
    clearTimeout(refreshTrailingTimer)
    refreshTrailingTimer = null
  }
})

/* ----- F3（rev stage）：project 活动时间合并视图 ----- */
// 排序不静态取 DirectoryEntry.lastUpdated：合并 recentActivityByKey（N2：useRecentSessions
// 从**截断前**全量 merged 派生，随 digest 5s 刷新更新——top-10 截断外的活跃收藏目录仍
// 按真实会话活动参与排序，零新增请求）。纯 max 合并：activityByKey 缺失即回退 lastUpdated。
// （超集方向性：收藏行不含当前目录，currentSessionsActivity 恒不参与——已删除。）
function activityTs(dir: string): number {
  const key = rowKey(dir)
  let ts = 0
  const u = dirByPath.value.get(key)?.lastUpdated
  if (typeof u === 'string') {
    const t = Date.parse(u)
    if (!Number.isNaN(t)) ts = t
  }
  ts = Math.max(ts, props.recentActivityByKey?.[key] ?? 0)
  return ts
}

// F1 初始扫描：mount 即展开的收藏行（记忆恢复）同样补载——须在 favoriteRows
// 定义之后（const TDZ），函数声明本身提升无碍。
ensureOpenFavoriteRows()

function toggleRow(key: string, dir: string, isCurrent: boolean): void {
  const open = !isExpanded(key)
  setExpanded(key, open)
  // B5b-1 v4 全局模式：展开收藏行零独立请求（数据源 = recentGroupsByKey）。
  if (open && !isCurrent && !props.recentGlobalMode) void ensureLightSessions(dir)
}

/* ----- B5b-1 v4：收藏行全局分组数据源（零独立请求，§5.1 扇出归零） ----- */

/** v4 收藏组三分类（工单 §2.2 B5b-1 ⑤ + §5.3 保守二义，视图层裁定）。 */
type RecentGroupState = 'ready' | 'loading' | 'empty' | 'unknown'

/**
 * 组内状态（冻结判据）：
 * - ready：组内有会话（照常渲染列表）；
 * - unknown：/directories 未加载（pending）/ 请求失败（failed）/ 已加载但不含
 *   该目录（无逐目录授权数据源，统一文案）**或** degraded 态（不判精确空组
 *   ——工单 ④：首屏直接 degraded 同文案）——F4（rev-sgpt B5b 终审）：显式
 *   权威状态下 pending/failed 一律 unknown，绝不把「目录数据缺失」误判为
 *   「无会话」；空数组与失败数组不再可区分地落入 empty；
 * - empty：目录权威 loaded 且含该键 + 精确终点（complete && !degraded）后
 *   为空 →「无会话」；
 * - loading：未加载完（在途 / 5 页截断待手动续拉）→「继续加载」。
 */
function recentGroupState(key: string): RecentGroupState {
  const items = props.recentGroupsByKey?.[key]
  if (items !== undefined && items.length > 0) return 'ready'
  if (dirAuthority.value !== 'loaded') return 'unknown' // pending / failed（F4）
  if (!dirByPath.value.has(key)) return 'unknown' // loaded 但 /directories 缺该目录
  if (props.recentDegraded) return 'unknown'
  if (props.recentPrecise) return 'empty'
  return 'loading'
}

/** v4 收藏组条目（分组数据 desc；缺省空）。 */
function recentGroupItems(key: string): SessionSkeleton[] {
  return props.recentGroupsByKey?.[key] ?? []
}

function selectDirectory(d: string | null): void {
  if (d !== props.directory) emit('update:directory', d)
}
</script>

<template>
  <aside class="sidebar" data-testid="sidebar">
    <header class="sidebar__header">
      <h2>会话</h2>
      <button
        type="button"
        class="sidebar__refresh"
        data-testid="sidebar-refresh"
        @click="emit('refresh')"
      >
        刷新
      </button>
    </header>

    <DirectorySwitcher
      :directories="directories"
      :model-value="directory"
      :favorite-keys="favoriteKeys"
      @update:model-value="emit('update:directory', $event)"
      @toggle-favorite="emit('toggleFavorite', $event)"
    />

    <!-- §近期任务：跨收藏目录合并（D11 客户端聚合） -->
    <section class="sidebar__section" data-testid="recent-section">
      <h3 class="sidebar__section-title">近期任务</h3>
      <!-- B5b-1 v4 ④：数据源降级（首屏 degraded / 503 降级页）——不判精确空组/count -->
      <p v-if="recentDegraded" class="sidebar__hint" data-testid="recent-degraded">
        数据源降级，排序可能非全局精确；数据可能不完整
      </p>
      <!-- M4A-004：部分目录失败细提示（成功目录已展示，不伪装完整）；v4 = 未完整覆盖 -->
      <p
        v-if="recentPartial && recentPartial.length > 0"
        class="sidebar__hint"
        data-testid="recent-partial"
      >
        {{
          recentGlobalMode
            ? `部分目录未完全加载：${recentPartial.map(dirBasename).join('、')}`
            : `部分目录加载失败：${recentPartial.map(dirBasename).join('、')}`
        }}
      </p>
      <p
        v-if="recentLoading && recentSessions.length === 0"
        class="sidebar__state"
        data-testid="recent-loading"
      >
        加载中…
      </p>
      <p v-else-if="recentSessions.length === 0" class="sidebar__hint" data-testid="recent-empty">
        收藏项目后，其最近会话将在此汇总
      </p>
      <ul v-else class="sidebar__items">
        <li v-for="s in recentSessions" :key="`${s.directory}\u0000${s.id}`">
          <button
            type="button"
            class="sidebar__item"
            data-testid="recent-item"
            :title="s.directory"
            @click="emit('select', s)"
          >
            <span class="sidebar__item-title">{{ titleOf(s) }}</span>
            <span class="sidebar__item-meta">
              <span v-if="recentStatusType(s) === 'busy'" class="badge badge--busy">忙</span>
              <span v-else-if="recentStatusType(s) === 'retry'" class="badge badge--retry">重试</span>
              <span class="sidebar__item-time">{{ formatRelativeTime(s.time?.updated, nowTick) }}</span>
            </span>
          </button>
        </li>
      </ul>
      <!-- B5b-1 v4 ②：5 页硬上限截断 → 手动续拉入口（不复用自动循环） -->
      <button
        v-if="recentHasMore"
        type="button"
        class="sidebar__sort"
        data-testid="recent-load-more"
        @click="emit('loadMoreRecent')"
      >
        加载更多
      </button>
      <p v-if="recentError" class="sidebar__hint">近期任务刷新失败：{{ recentError }}</p>
    </section>

    <!-- §projects：收藏折叠树（当前目录行置顶复用 SessionList 单目录形态） -->
    <section class="sidebar__section" data-testid="projects-section">
      <div class="sidebar__section-head">
        <h3 class="sidebar__section-title">projects</h3>
        <button
          type="button"
          class="sidebar__sort"
          data-testid="projects-sort"
          @click="cycleSort"
        >
          排序：{{ SORT_LABELS[sortMode] }}
        </button>
      </div>

      <ul class="sidebar__projects">
        <!-- 当前目录行（directory=null = sidecar 默认目录；缺省展开，始终可见） -->
        <li class="project" data-testid="project-row" data-current="">
          <div class="project__head">
            <button
              type="button"
              class="project__name"
              data-testid="project-name"
              @click="selectDirectory(currentRow.dir)"
            >
              <span class="project__title">{{ currentRow.display }}</span>
              <span v-if="currentRow.count !== null" class="project__count">
                {{ currentRow.count }}
              </span>
              <span class="badge badge--current" data-testid="project-current">当前</span>
            </button>
            <button
              type="button"
              class="project__chevron"
              :class="{ 'is-open': isExpanded(currentRow.key) }"
              :aria-expanded="isExpanded(currentRow.key)"
              data-testid="project-chevron"
              @click="toggleRow(currentRow.key, currentRow.dir ?? '', true)"
            >
              ▸
            </button>
          </div>
          <div v-if="isExpanded(currentRow.key)" class="project__body">
            <SessionList
              :sessions="sessions"
              :statuses="statuses"
              :loading="loading"
              :search="search"
              @update:search="(v: string) => emit('update:search', v)"
              @select="(s: SessionSkeleton) => emit('select', s)"
            />
          </div>
        </li>

        <!-- 收藏行（当前目录已收藏时由置顶行承载，不重复） -->
        <li
          v-for="row in sortedFavoriteRows"
          :key="row.key"
          class="project"
          data-testid="project-row"
          :data-dir="row.dir"
        >
          <div class="project__head">
            <button
              type="button"
              class="project__name"
              data-testid="project-name"
              :title="row.dir"
              @click="selectDirectory(row.dir)"
            >
              <span class="project__title">{{ row.display }}</span>
              <span v-if="row.count !== null" class="project__count">{{ row.count }}</span>
            </button>
            <button
              type="button"
              class="project__chevron"
              :class="{ 'is-open': isExpanded(row.key) }"
              :aria-expanded="isExpanded(row.key)"
              data-testid="project-chevron"
              @click="toggleRow(row.key, row.dir, false)"
            >
              ▸
            </button>
          </div>
          <!-- B5b-1 v4：收藏行数据源 = 全局分组结果（零独立请求，§5.1）。 -->
          <div v-if="isExpanded(row.key) && recentGlobalMode" class="project__body">
            <p
              v-if="recentGroupState(row.key) === 'loading'"
              class="sidebar__hint"
              data-testid="group-state"
            >
              继续加载…
            </p>
            <p
              v-else-if="recentGroupState(row.key) === 'unknown'"
              class="sidebar__hint"
              data-testid="group-state"
            >
              不可用/未知
            </p>
            <p
              v-else-if="recentGroupState(row.key) === 'empty'"
              class="sidebar__hint"
              data-testid="group-state"
            >
              无会话
            </p>
            <ul v-else class="sidebar__items">
              <li v-for="s in recentGroupItems(row.key)" :key="s.id">
                <button
                  type="button"
                  class="sidebar__item"
                  data-testid="session-item"
                  @click="emit('select', s)"
                >
                  <span class="sidebar__item-title">{{ titleOf(s) }}</span>
                  <span class="sidebar__item-meta">
                    <span v-if="recentStatusType(s) === 'busy'" class="badge badge--busy">忙</span>
                    <span
                      v-else-if="recentStatusType(s) === 'retry'"
                      class="badge badge--retry"
                      >重试</span
                    >
                    <span class="sidebar__item-time">{{
                      formatRelativeTime(s.time?.updated, nowTick)
                    }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
          <!-- legacy（v2/v3）：非当前目录轻量拉取（现状行为）。 -->
          <div v-else-if="isExpanded(row.key)" class="project__body">
            <p v-if="lightLoading.get(row.key) && lightSessionsOf(row.dir).length === 0">
              加载中…
            </p>
            <p v-else-if="lightError.get(row.key) && lightSessionsOf(row.dir).length === 0">
              加载失败：{{ lightError.get(row.key) }}
            </p>
            <p v-else-if="lightSessionsOf(row.dir).length === 0" class="sidebar__hint">
              暂无会话
            </p>
            <ul v-else class="sidebar__items">
              <li v-for="s in lightSessionsOf(row.dir)" :key="s.id">
                <button
                  type="button"
                  class="sidebar__item"
                  data-testid="session-item"
                  @click="emit('select', s)"
                >
                  <span class="sidebar__item-title">{{ titleOf(s) }}</span>
                  <span class="sidebar__item-meta">
                    <span v-if="statuses[s.id]?.type === 'busy'" class="badge badge--busy">忙</span>
                    <span
                      v-else-if="statuses[s.id]?.type === 'retry'"
                      class="badge badge--retry"
                      >重试</span
                    >
                    <span class="sidebar__item-time">{{
                      formatRelativeTime(s.time?.updated, nowTick)
                    }}</span>
                  </span>
                </button>
              </li>
            </ul>
          </div>
        </li>
      </ul>
      <!-- 空态引导：无收藏时（当前目录行仍在，收藏区给引导文案）。 -->
      <p v-if="favorites.length === 0" class="sidebar__hint" data-testid="projects-empty">
        在目录切换器中收藏
      </p>
    </section>

    <p v-if="error" class="sidebar__error" role="alert">加载失败：{{ error }}</p>
    <p v-else-if="truncated" class="sidebar__hint">列表可能截断（会话数超过单页上限）</p>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel-bg);
}

.sidebar__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sidebar__header h2 {
  margin: 0;
  font-size: 1rem;
  color: var(--text-h);
}

.sidebar__refresh {
  padding: 0.2rem 0.7rem;
  font: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  color: var(--text);
}

.sidebar__refresh:hover {
  background: var(--code-bg);
}

.sidebar__section {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.sidebar__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.sidebar__section-title {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--text);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.sidebar__sort {
  padding: 0.1rem 0.5rem;
  font: inherit;
  font-size: 0.7rem;
  color: var(--text);
  background: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
}

.sidebar__sort:hover {
  background: var(--code-bg);
}

.sidebar__state {
  margin: 0.25rem 0;
  font-size: 0.85rem;
  color: var(--text);
}

.sidebar__hint {
  margin: 0;
  font-size: 0.75rem;
  color: var(--text);
}

.sidebar__items {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.sidebar__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  width: 100%;
  padding: 0.4rem 0.5rem;
  font: inherit;
  text-align: left;
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-h);
}

.sidebar__item:hover {
  border-color: var(--border);
  background: var(--code-bg);
}

.sidebar__item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar__item-meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-shrink: 0;
}

.sidebar__item-time {
  font-size: 0.72rem;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.sidebar__projects {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.project {
  border: 1px solid var(--border);
  border-radius: 6px;
}

.project__head {
  display: flex;
  align-items: stretch;
}

.project__name {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.5rem;
  font: inherit;
  font-size: 0.85rem;
  text-align: left;
  color: var(--text-h);
  background: none;
  border: none;
  border-radius: 6px 0 0 6px;
  cursor: pointer;
}

.project__name:hover {
  background: var(--code-bg);
}

.project__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project__count {
  flex-shrink: 0;
  padding: 0 0.4rem;
  font-size: 0.7rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 999px;
}

.project__chevron {
  flex-shrink: 0;
  width: 1.8rem;
  font-size: 0.8rem;
  color: var(--text);
  background: none;
  border: none;
  border-radius: 0 6px 6px 0;
  cursor: pointer;
  transition: transform 0.15s ease;
}

.project__chevron.is-open {
  transform: rotate(90deg);
}

.project__body {
  padding: 0.3rem 0.4rem 0.4rem;
  border-top: 1px dashed var(--border);
}

.project__body .sidebar__hint,
.project__body > p {
  margin: 0.3rem 0.1rem;
  font-size: 0.8rem;
}

.badge {
  padding: 0.05rem 0.45rem;
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  color: #fff;
}

.badge--busy {
  background: var(--warn);
}

.badge--retry {
  background: var(--fail);
}

.badge--current {
  background: var(--ok);
}

.sidebar__error {
  margin: 0;
  padding: 0.4rem 0.6rem;
  border-radius: 6px;
  font-size: 0.78rem;
  color: var(--fail);
  border: 1px solid var(--fail);
}
</style>

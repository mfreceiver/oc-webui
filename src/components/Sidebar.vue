<script lang="ts">
// 模块级状态（组件重建不重置——ocdroid 展开记忆模式 + 轻量列表缓存）。
// 键统一为 normalize 后的目录键（M4A-005）；原始路径仅展示与 API 扇出。
// SessionSkeleton 类型来自下方 <script setup> 的 import（两块共享模块作用域）。
import { normalizeDirKey } from '../composables/useProjectFavorites'

/** 目录级折叠记忆：键 = normalize 目录键（默认目录 = DEFAULT_ROW_KEY）。 */
const moduleExpanded = new Map<string, boolean>()
/** 非当前目录的 project 会话轻量缓存（键 = normalize 目录键）。 */
const moduleLightSessions = new Map<string, SessionSkeleton[]>()

/** 仅供测试复位模块级记忆（HomeView.test / 组件测试 beforeEach 调用）。 */
export function __resetSidebarMemory(): void {
  moduleExpanded.clear()
  moduleLightSessions.clear()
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
}>()

const emit = defineEmits<{
  'update:directory': [d: string | null]
  'update:search': [v: string]
  select: [s: SessionSkeleton]
  refresh: []
  toggleFavorite: [d: string]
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
watch(
  () => props.favorites,
  (favs) => hydrateExpanded(favs.map(rowKey)),
)
watch(
  () => props.directory,
  (d) => setExpanded(rowKey(d), true),
)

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

function countOf(dir: string): number | null {
  const e = dirByPath.value.get(normalizeDirKey(dir))
  if (e === undefined) return null
  return e.activeRootSessionCount ?? e.rootSessionCount ?? null
}

function activityTs(dir: string): number {
  const u = dirByPath.value.get(normalizeDirKey(dir))?.lastUpdated
  if (typeof u !== 'string') return 0
  const t = Date.parse(u)
  return Number.isNaN(t) ? 0 : t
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

async function ensureLightSessions(dir: string): Promise<void> {
  const key = rowKey(dir)
  if (lightLoading.get(key) === true) return
  lightLoading.set(key, true)
  try {
    const page = await getSessions({ directory: dir, roots: true, limit: LIGHT_LIMIT })
    // M4A-006：与近期任务同规过滤 archived（v2 契约 archived 会话不出现在任务列表）。
    moduleLightSessions.set(key, page.items.filter((s) => !s.time?.archived))
    lightError.delete(key)
  } catch (err) {
    // 失败保留旧缓存；无缓存才展示错误（空列表 + 错误行）。
    if (!moduleLightSessions.has(key)) {
      lightError.set(key, err instanceof Error ? err.message : String(err))
    }
  } finally {
    lightLoading.set(key, false)
  }
}

function lightSessionsOf(dir: string): SessionSkeleton[] {
  return moduleLightSessions.get(rowKey(dir)) ?? []
}

function toggleRow(key: string, dir: string, isCurrent: boolean): void {
  const open = !isExpanded(key)
  setExpanded(key, open)
  if (open && !isCurrent) void ensureLightSessions(dir)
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
      <!-- M4A-004：部分目录失败细提示（成功目录已展示，不伪装完整） -->
      <p
        v-if="recentPartial && recentPartial.length > 0"
        class="sidebar__hint"
        data-testid="recent-partial"
      >
        部分目录加载失败：{{ recentPartial.map(dirBasename).join('、') }}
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
          <div v-if="isExpanded(row.key)" class="project__body">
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

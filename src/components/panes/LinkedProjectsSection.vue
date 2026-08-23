<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DirectoryEntry, SessionSkeletonV4 } from '../../api/contracts'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { sessionKey, type CompositeStatus, type SessionKey } from '../../features/sessions/sessionIndexStore'
import { directoryColor } from '../../composables/useDirectoryColor'
import { useNowTick } from '../../composables/useNowTick'
import { formatCompactRelative, toTs } from '../../utils/time'
import { IconAdd, IconChevronRight, IconClose, IconExpandMore, IconManageSearch } from '../chat/icons'
import { dirBasename, disambiguateByParent } from '../../utils/path'
import SessionRow from './SessionRow.vue'
import ConfirmDialog from '../../ui/overlays/ConfirmDialog.vue'

/**
 * 已关联项目分区（redesign §2.3；Wave 3 F1 拆分入口）：项目行 = 色点 +
 * dirBasename 名（同名目录 disambiguateByParent 消歧）+ 完整路径 + 计数行
 * （activeRootSessionCount 活跃 / rootSessionCount 会话；不在 getDirectories
 * 结果里省略计数行，降级显示「—」）；点击 = 展开/收起该目录下已加载的根会话；
 * [×] 取消关联需确认。头部动作区保留查找（Material manage_search）→
 * LinkProjectDialog 从有会话的目录关联，并在弹窗标题栏提供浏览目录入口。
 *
 * B2（rev-cgpt）：展开数据源 = useRecentSessions.projectGroups（normalize 键完整
 * 分组，不随全局 RECENT top-N 截断）——某项目分不到全局名额不再假空态；展开区
 * 显示「已加载 N / 服务器有效 M」（N<M 提示可能不完整；M>0 不显示「暂无」，
 * N=0 时提示「有 M 个会话未加载」）。SF1：行键盘激活与嵌套「取消关联」按钮
 * 互不串扰（keydown.stop + 目标校验）。
 */
const props = defineProps<{
  favorites: string[]
  /** getDirectories 结果；null = 获取失败（降级）。 */
  directories: DirectoryEntry[] | null
  /**
   * B2：项目展开数据源——useRecentSessions.projectGroups（normalizeDirKey → 该目录
   * 非归档根会话 desc，**不随全局 RECENT top-N 截断**）；不为项目展开发起额外请求。
   */
  projectGroups?: Record<string, SessionSkeletonV4[]> | undefined
  /** 可能不完整目录（normalizeDirKey 键：请求失败 / 单目录分页或全局合并上限截断）。 */
  partial?: string[]
  collapsed?: boolean
  /** 单一中轨中，另一个分区收起时填满剩余空间。 */
  fill?: boolean
  /** T8 同款：composite busy 状态表（键 sessionKey(directory, sid)，LeftPane
   *  与 RecentSessionsSection 共用同一数据源下传）——子会话行 force-abort
   *  菜单项与 busy 徽标的真实数据入口。 */
  compositeStatuses?: ReadonlyMap<SessionKey, CompositeStatus> | undefined
  /** 归档/删除执行中的 sid 集合（与近期会话链同源）——操作中禁用子行菜单。 */
  busySessionIds?: ReadonlySet<string> | undefined
}>()

const emit = defineEmits<{
  /** 点击项目行：只切换该项目下已加载根会话的展示。 */
  projectClick: [directory: string]
  selectSession: [payload: { id: string; directory: string }]
  /** unlink（已确认）：上层 toggleFavorite。 */
  unlink: [directory: string]
  openLinkDialog: []
  toggleCollapse: []
  /** B4：在此项目新建会话。 */
  createInProject: [directory: string]
  /* 以下与 RecentSessionsSection 上抛链同形（SessionRow 菜单链透传，workspace
   * 既有 requestSessionAction/handleRename/requestForceAbort 处理器可直接消费）。
   * 注：无 toast——子会话菜单动作的提示由 workspace 处理器自行弹出。 */
  archive: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  rename: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  forceAbort: [payload: { rootId: string; directory: string }]
}>()

const names = computed(() => {
  const display = disambiguateByParent(props.favorites)
  return new Map(props.favorites.map((dir, i) => [dir, display[i]]))
})

/** 项目行最近活跃时间的相对格式化时钟（useNowTick：30s tick，后台暂停）。 */
const nowTick = useNowTick()

const dirIndex = computed(() => {
  const map = new Map<string, DirectoryEntry>()
  for (const entry of props.directories ?? []) {
    map.set(normalizeDirKey(entry.directory), entry)
  }
  return map
})

const expanded = ref(new Set<string>())

const sessionsByDir = computed(() => {
  // B2：直接消费 useRecentSessions 的完整分组（normalize 键）；防御性再滤
  // archived / subagent，保证 props 契约（分组内仅非归档 primary 根会话）。
  const grouped = new Map<string, SessionSkeletonV4[]>()
  for (const [key, list] of Object.entries(props.projectGroups ?? {})) {
    grouped.set(key, list.filter((s) => !s.parentID && !s.time?.archived))
  }
  return grouped
})

function entryFor(directory: string): DirectoryEntry | undefined {
  return dirIndex.value.get(normalizeDirKey(directory))
}

/** 标题行右侧计数徽标：`N ses`（`·` 与项目名分隔）；计数未知 → null 不渲染。 */
function countBadge(directory: string): string | null {
  const active = entryFor(directory)?.activeRootSessionCount
  if (active === undefined || active < 0) return null
  return `${active} ses`
}

function sessionsFor(directory: string): SessionSkeletonV4[] {
  return sessionsByDir.value.get(normalizeDirKey(directory)) ?? []
}

/**
 * 项目行最近活跃时间 = 已加载非归档根会话 time.updated 的 max；无会话 → null
 * （整个时间节点条件渲染，不显示占位/退化值）。与 RecentSessionsSection 的
 * rootActivity（max(根 updated, 子活动)) 同语义的目录级聚合。
 */
function latestActivityMs(directory: string): number | null {
  let latest: number | null = null
  for (const s of sessionsFor(directory)) {
    const ts = toTs(s.time?.updated)
    if (ts !== null && (latest === null || ts > latest)) latest = ts
  }
  return latest
}

/** T8 同款：按 sessionKey（禁手写 \u0000 拼接）查 composite 状态——与
 *  RecentSessionsSection.compositeOf 同逻辑（key 构造同源）。 */
function compositeOf(s: SessionSkeletonV4): CompositeStatus | undefined {
  return props.compositeStatuses?.get(sessionKey(s.directory, s.id))
}

/**
 * B2：服务器权威计数（DirectoryEntry.activeRootSessionCount；undefined = 条目
 * 缺失/获取失败，未知不参与覆盖判断）。
 */
function serverCount(directory: string): number | undefined {
  return entryFor(directory)?.activeRootSessionCount
}

/**
 * B2「已加载 N / 服务器有效 M」：N<M（且 N>0——N=0 走 emptyLine 的
 * 「有 M 个会话未加载」）→ 展开区提示可能不完整；N≥M 视为已覆盖，不提示。
 */
function coverageLine(directory: string): string | null {
  const server = serverCount(directory)
  if (server === undefined || server <= 0) return null
  const loaded = sessionsFor(directory).length
  if (loaded === 0 || loaded >= server) return null
  return `已加载 ${loaded} / 服务器有效 ${server}，列表可能不完整`
}

/**
 * B2：空态文案——M 存在且 >0 时不得显示「暂无」类空态（假空态）：N=0 且 M>0 →
 * 「有 M 个会话未加载」；M 未知或为 0 才允许「暂无已加载的根会话」。
 */
function emptyLine(directory: string): string {
  const server = serverCount(directory)
  return server !== undefined && server > 0 ? `有 ${server} 个会话未加载` : '暂无已加载的根会话'
}

function isPartial(directory: string): boolean {
  const key = normalizeDirKey(directory)
  return (props.partial ?? []).some((item) => normalizeDirKey(item) === key)
}

function toggleProject(directory: string): void {
  const key = normalizeDirKey(directory)
  if (expanded.value.has(key)) expanded.value.delete(key)
  else expanded.value.add(key)
  emit('projectClick', directory)
}

/**
 * SF1：项目行键盘激活——事件目标为行内嵌套交互元素（「取消关联」按钮等）时
 * 忽略，防 Enter/Space 串到父行展开；preventDefault 仅作用于行自身（避免占位
 * 修饰符吞掉内部按钮的 Space 默认激活行为）。
 */
function onRowKeydown(event: KeyboardEvent, directory: string): void {
  const target = event.target as HTMLElement | null
  if (target !== null && target !== event.currentTarget) {
    if (target.closest('button, a, input, select, textarea') !== null) return
  }
  // 仅 Space 抑制默认滚动（保持原 .prevent 语义）；Enter 不拦截默认行为。
  if (event.key === ' ') event.preventDefault()
  toggleProject(directory)
}

const unlinkTarget = ref<string | null>(null)

function onUnlink(directory: string): void {
  unlinkTarget.value = directory
}

function confirmUnlink(): void {
  const directory = unlinkTarget.value
  unlinkTarget.value = null
  if (directory !== null) emit('unlink', directory)
}

function closeUnlinkDialog(open: boolean): void {
  if (!open) unlinkTarget.value = null
}
</script>

<template>
  <section
    class="linked"
    :class="{
      'linked--collapsed': collapsed,
      'linked--fill': !collapsed && fill,
      'linked--content': !collapsed && !fill,
    }"
    aria-label="已关联项目"
  >
    <header class="linked__header">
      <h2 class="pane-title">已关联项目</h2>
      <div class="linked__actions">
        <button
          type="button"
          class="linked__add"
          data-testid="link-project-find"
          title="从有会话的目录查找关联"
          aria-label="从有会话的目录查找关联"
          @click="emit('openLinkDialog')"
        >
          <IconManageSearch :size="18" />
        </button>
        <button
          type="button"
          class="collapse-toggle"
          data-testid="projects-collapse-toggle"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开已关联项目' : '折叠已关联项目'"
          @click="emit('toggleCollapse')"
        >
          <!-- Wave 3 F4：折叠态 Material `chevron_right`，展开态 `expand_more`。 -->
          <IconChevronRight v-if="collapsed" :size="18" />
          <IconExpandMore v-else :size="18" />
        </button>
      </div>
    </header>

    <div v-if="!collapsed" class="linked__scroll">
      <p v-if="favorites.length === 0" class="linked__empty">
        还没有已关联项目，点「查找」从有会话的目录关联，或在弹窗右上角「＋」浏览目录选取
      </p>
      <template v-for="dir in favorites" :key="dir">
        <div
          class="project-row"
          data-testid="linked-project-row"
          role="button"
          tabindex="0"
          :aria-expanded="expanded.has(normalizeDirKey(dir))"
          @click="toggleProject(dir)"
          @keydown.enter="onRowKeydown($event, dir)"
          @keydown.space="onRowKeydown($event, dir)"
        >
          <!-- 展开/折叠三角（取代原色点位置），点击切换展开/收起。
               row-chevron：全局共享三角列（24px 命中区/18px 图标/on-surface-variant），
               与近期会话根行 SessionRow 的行首三角同尺寸同缩进。 -->
          <span
            class="row-chevron"
            aria-hidden="true"
            data-testid="project-chevron"
          >
            <IconChevronRight v-if="!expanded.has(normalizeDirKey(dir))" :size="18" />
            <IconExpandMore v-else :size="18" />
          </span>
          <span class="project-row__text">
            <span class="project-row__name-line">
              <span
                class="project-row__name-dot"
                :style="{ backgroundColor: directoryColor(dir) }"
                aria-hidden="true"
                data-testid="project-dot"
              />
              <span class="project-row__name truncate-single">{{ names.get(dir) ?? dirBasename(dir) }}</span>
              <span v-if="countBadge(dir) !== null" class="project-row__count">· {{ countBadge(dir) }}</span>
            </span>
            <span class="project-row__dir truncate-single">{{ dir }}</span>
          </span>
          <!-- 最近活跃时间 = 子会话 time.updated 的 max；无会话整个节点不渲染
               （无占位/退化值）。样式对齐 SessionRow 副标题时间（fs-small + tabular-nums）。 -->
          <span
            v-if="latestActivityMs(dir) !== null"
            class="project-row__time"
            data-testid="project-latest-activity"
          >{{ formatCompactRelative(latestActivityMs(dir), nowTick.now) }}</span>
          <!-- 固定两列操作区：取消关联/新会话分别对齐子会话的状态/菜单。 -->
          <div class="project-row__actions">
            <!-- B4：取消关联按钮移到名称/计数右侧（同一文本行组之后）。 -->
            <button
              type="button"
              class="project-row__unlink"
              data-testid="linked-project-unlink"
              title="取消关联"
              aria-label="取消关联"
              @click.stop="onUnlink(dir)"
              @keydown.stop
            >
              <!-- Wave 3 F4：Material `close`。SF1：keydown.stop——按钮键盘激活不串到父行。 -->
              <IconClose :size="14" />
            </button>
            <!-- B4：条目最右「新会话」按钮。 -->
            <button
              type="button"
              class="project-row__new-session"
              data-testid="linked-project-new-session"
              title="在此项目新建会话"
              aria-label="在此项目新建会话"
              @click.stop="emit('createInProject', dir)"
              @keydown.stop
            >
              <IconAdd :size="14" />
            </button>
          </div>
        </div>
        <div v-if="expanded.has(normalizeDirKey(dir))" class="project-sessions">
          <!-- 子会话行 = 近期会话同款（SessionRow 复用）：右侧菜单/忙碌状态
               （useNowTick 自动刷新）及菜单项，事件链与 RecentSessionsSection 同形上抛。
               紧凑目录模式：无 chevron / chat 图标 / 项目名与 hash 点，标题/相对时间单行。 -->
          <SessionRow
            v-for="session in sessionsFor(dir)"
            :key="session.id"
            :session="session"
            :hide-directory-meta="true"
            :compact="true"
            :composite="compositeOf(session)"
            :busy="busySessionIds?.has(session.id)"
            data-testid="linked-project-session"
            @select="emit('selectSession', $event)"
            @archive="emit('archive', $event)"
            @delete="emit('delete', $event)"
            @rename="emit('rename', $event)"
            @force-abort="emit('forceAbort', $event)"
          />
          <!-- B2：M>0 不得显示「暂无」类假空态；N=0 且 M>0 → 「有 M 个会话未加载」。 -->
          <p v-if="sessionsFor(dir).length === 0" class="project-sessions__empty" data-testid="linked-project-empty">
            {{ emptyLine(dir) }}
          </p>
          <!-- B2：已加载 N / 服务器有效 M（N<M）→ 可能不完整提示。 -->
          <p v-if="coverageLine(dir) !== null" class="project-sessions__partial" data-testid="linked-project-coverage">
            {{ coverageLine(dir) }}
          </p>
          <p v-if="isPartial(dir)" class="project-sessions__partial" data-testid="linked-project-partial">
            当前列表可能不完整（仅展示已加载会话）
          </p>
        </div>
      </template>
    </div>
    <ConfirmDialog
      :open="unlinkTarget !== null"
      title="取消关联项目"
      :body="unlinkTarget === null ? '' : `确定取消关联项目「${dirBasename(unlinkTarget)}」？`"
      confirm-text="取消关联"
      danger
      @update:open="closeUnlinkDialog"
      @confirm="confirmUnlink"
    />
  </section>
</template>

<style scoped>
.linked {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
}

.linked--collapsed {
  flex: none;
}

.linked--fill {
  flex: 1 0 auto;
}

.linked__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  height: 44px;
  padding: 0 var(--sp-4);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}

.pane-title {
  font-size: var(--fs-body);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
  letter-spacing: var(--ls-label);
}

.linked__actions {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
}

.linked__add {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: var(--on-surface-variant);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.linked__add:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}

.collapse-toggle {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--on-surface-variant);
  border-radius: var(--r-pill);
}

.collapse-toggle:hover {
  color: var(--on-surface);
  background: var(--surface-c);
}

.linked__scroll {
  overflow: visible;
  min-width: 0;
  padding: 0 var(--sp-2) var(--sp-2);
}

.linked__empty {
  padding: var(--sp-3) var(--sp-2);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  text-align: center;
}

/* 行高与近期会话行（SessionRow 48px）一致；左缘 padding 0 使三角列贴滚动容器
 * padding 边（var(--sp-2)），与近期会话根行的 chevron 列同水平缩进。 */
.project-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 48px;
  padding: var(--sp-2) 0;
  border-radius: var(--r-md);
  cursor: pointer;
}

.project-row:hover {
  background: var(--surface-c);
}

/* 三角列几何/颜色统一走全局 .row-chevron（style.css）。 */

/* 行内 hash 色点（项目名左侧），取代原行首色点位置。 */
.project-row__name-dot {
  flex: none;
  width: calc(var(--sp-2) + var(--sp-0));
  height: calc(var(--sp-2) + var(--sp-0));
  border-radius: 50%;
  display: inline-block;
}

.project-row__text {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  min-width: 0;
  flex: 1;
}

.project-row__name-line {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  min-width: 0;
}

.project-row__name {
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
  color: var(--on-surface);
}

/* 项目行计数徽标：`· N ses`。 */
.project-row__count {
  flex: none;
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  white-space: nowrap;
}

.project-row__dir {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.project-sessions {
  display: grid;
  min-width: 0;
  gap: var(--sp-0);
  margin: calc(var(--sp-0) * -1) 0 var(--sp-1);
  padding: 0;
}

/* 子会话行样式基座 = SessionRow 紧凑模式：右侧状态/菜单列与项目行动作区同轴。 */

.project-sessions__empty,
.project-sessions__partial {
  color: var(--on-surface-variant);
  font-size: var(--fs-caption);
  margin: var(--sp-1) 0;
  padding-left: var(--pane-project-title-offset);
}

/* 最近活跃时间（有会话才渲染）：对齐 SessionRow 副标题时间档。 */
.project-row__time {
  flex: none;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  font-variant-numeric: tabular-nums;
}

/* 两个 34px 操作按钮 + 4px 间距置入与 SessionRow 共享的 76px 动作列。
 * -8px 抵消项目行 flex gap：项目时间右缘落在该列左缘；紧凑子会话时间同轴。 */
.project-row__actions {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-1);
  box-sizing: border-box;
  width: var(--pane-row-action-lane);
  margin-left: calc(var(--sp-2) * -1);
  padding-right: var(--sp-1);
}

.project-row__unlink {
  flex: none;
  width: var(--pane-row-menu-hit);
  height: var(--pane-row-menu-hit);
  border-radius: 50%;
  font-size: var(--fs-small);
  line-height: var(--lh-none);
  color: var(--on-surface-variant);
  opacity: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.project-row:hover .project-row__unlink,
.project-row__unlink:focus-visible {
  opacity: 1;
}

.project-row__unlink:hover {
  background: var(--surface-c-high);
  color: var(--error);
}

/* B4：新会话按钮——类似 unlink 样式但始终可见、hover 变色不走 error。 */
.project-row__new-session {
  flex: none;
  width: var(--pane-row-menu-hit);
  height: var(--pane-row-menu-hit);
  border-radius: 50%;
  font-size: var(--fs-small);
  line-height: var(--lh-none);
  color: var(--on-surface-variant);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.project-row__new-session:hover {
  background: var(--surface-c);
  color: var(--on-surface);
}
</style>

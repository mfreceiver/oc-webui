<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import { getChildren } from '../../api/endpoints'
import { sessionKey, type CompositeStatus, type SessionKey } from '../../composables/useRecentSessions'
import { formatCompactRelative, toTs } from '../../utils/time'
import { useNowTick } from '../../composables/useNowTick'
import { directoryColor } from '../../composables/useDirectoryColor'
import SessionRow from './SessionRow.vue'
import SyncedSpinner from './SyncedSpinner.vue'
import { IconAdd, IconChevronRight, IconExpandMore, IconHelpOutline, IconSearchOff } from '../chat/icons'

/**
 * 近期会话分区（redesign §2.2）：sticky 标题行 + 刷新指示、独立滚动列表、
 * degraded/partial 提示细条、loadMore 按钮；数据源 useRecentSessions 零改动复用。
 *
 * 左栏改造需求 2：根会话行可展开子会话清单——展开时懒加载
 * getChildren(sid, directory)（v4 global 列表 parent=none 只有根，子会话须按
 * parent 查询）；首次拉取结果与展开态组件内缓存（Map/Set，不持久化），digest
 * status 变化不强求刷新子树（简单先行）。子行点击走既有 select 链直达子会话。
 */
const props = defineProps<{
  sessions: SessionSkeleton[]
  /** 键：`directory\0sid`。 */
  statuses: Record<string, SessionStatusEntry>
  /** v4 降级页（200+degraded:true，dbaux 回退窗口——数据可能滞后）。 */
  degraded?: boolean
  /** per-directory 拉取失败的目录列表。 */
  partial: string[]
  /** 请求失败目录的 normalizeDirKey 集合（仅 legacy 路径；全局「列表可能不完整」判据）。 */
  hasMore: boolean
  loading: boolean
  error: string | null
  /** 有待处理 question/permission 卡片的 sid 集合。 */
  pendingSids: ReadonlySet<string>
  selectedId: string | null
  /** Lane J2：选中会话的父会话 id（子会话时非 null）——从未展开/未加载 children 时父行三角高亮用。 */
  selectedParentId?: string | null
  /** Lane J2：子活动时间戳查询函数——每根行副标题计算用。 */
  childActivityOf?: ((directory: string, rootSid: string) => number | null)
  collapsed?: boolean
  /** 单一中轨中，另一个分区收起时填满剩余空间。 */
  fill?: boolean
  busySessionIds?: ReadonlySet<string>
  createLoading?: boolean
  drawerOpen?: boolean
  /** T8（ux-batch-d #6）：composite busy 状态表（键 sessionKey(directory, sid)）。 */
  compositeStatuses?: ReadonlyMap<SessionKey, CompositeStatus>
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  toggleCollapse: []
  createSession: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  toast: [message: string]
  rename: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  forceAbort: [payload: { rootId: string; directory: string }]
}>()

const nowTick = useNowTick()

/* ---------------- 需求 2：子会话展开态（组件内缓存，不持久化） ---------------- */

const expandedSids = ref(new Set<string>())
const childrenBySid = ref(new Map<string, SessionSkeleton[]>())
const loadingSids = ref(new Set<string>())
const errorSids = ref(new Set<string>())

/** ③：时间键解析——缺失/非法（NaN）→ 0。wire v4 time.* 为 epoch ms 数字
 *  （Date.parse(数字) → NaN），统一经 toTs 归一（数字直取 / ISO+纯数字串解析）。 */
function childTimeMs(value: string | number | undefined): number {
  return toTs(value) ?? 0
}

/**
 * ③ subagent 倒序兜底：主键 updated 降序；updated 全 0/相同 → created 降序
 * tie-break；两键全 0 → 比较 result 0，依赖 Array#sort 稳定性保持 getChildren
 * 返回原序（ES2019+ 保证稳定）。
 */
function compareChildrenDesc(a: SessionSkeleton, b: SessionSkeleton): number {
  const byUpdated = childTimeMs(b.time?.updated) - childTimeMs(a.time?.updated)
  if (byUpdated !== 0) return byUpdated
  return childTimeMs(b.time?.created) - childTimeMs(a.time?.created)
}

/** 展开/收起：首次展开拉 getChildren；此后仅切换展示（含失败态——一次失败不自动重试）。 */
async function toggleExpand(s: SessionSkeleton): Promise<void> {
  if (expandedSids.value.has(s.id)) {
    expandedSids.value.delete(s.id)
    return
  }
  expandedSids.value.add(s.id)
  if (childrenBySid.value.has(s.id) || errorSids.value.has(s.id)) return
  loadingSids.value.add(s.id)
  try {
    const children = await getChildren(s.id, s.directory)
    childrenBySid.value.set(s.id, [...children].sort(compareChildrenDesc))
  } catch {
    errorSids.value.add(s.id)
  } finally {
    loadingSids.value.delete(s.id)
  }
}

function childMeta(c: SessionSkeleton): string {
  const agent = c.agent?.trim()
  const rel = formatCompactRelative(c.time?.updated, nowTick.now)
  return agent ? `${agent} · ${rel}` : rel
}

/** 子行徽标：与 SessionRow 同优先级（pending > retry > busy）。 */
function childBadge(c: SessionSkeleton): 'pending' | 'retry' | 'busy' | null {
  if (props.pendingSids.has(c.id)) return 'pending'
  const status = props.statuses[`${c.directory}\0${c.id}`]
  if (status?.type === 'retry') return 'retry'
  if (status?.type === 'busy') return 'busy'
  return null
}

function childTitle(c: SessionSkeleton): string {
  const t = c.title?.trim()
  return t && t.length > 0 ? t : c.id.slice(0, 8)
}

/** 子行继承所属根会话的项目 hash 色：选中高亮底 + busy spinner 顶色。
 *  根目录缺省时不注入——选中回退 secondary-container，spinner 回退 primary。 */
function childHashStyle(root: SessionSkeleton): Record<string, string> | undefined {
  if (root.directory.trim() === '') return undefined
  const hash = directoryColor(root.directory)
  return { '--session-selected': `${hash}2E`, '--spin-tint': hash }
}

/** 分区折叠箭头跟随当前根会话的项目色；子会话由 parent 根目录提供颜色。 */
const collapseToggleHashStyle = computed<Record<string, string> | undefined>(() => {
  if (props.selectedId === null) return undefined
  const root =
    props.sessions.find((session) =>
      session.id === props.selectedParentId || session.id === props.selectedId,
    ) ??
    props.sessions.find((session) =>
      (childrenBySid.value.get(session.id) ?? []).some((child) => child.id === props.selectedId),
    )
  if (!root || root.directory.trim() === '') return undefined
  return { '--recent-collapse-color': directoryColor(root.directory) }
})

/** 需求⑦：selectedId 是否命中某根会话的子会话（且不是该根自身）。
 *  Lane J2：优先查 selectedParentId（从 MainShell skeleton 派生，覆盖从未展开
 *  也未加载 children 的父行），本地 children 缓存兜底保留。 */
function isDescendantSelected(s: SessionSkeleton): boolean {
  if (!props.selectedId || props.selectedId === s.id) return false
  if (props.selectedParentId === s.id) return true
  const children = childrenBySid.value.get(s.id)
  if (!children) return false
  return children.some((c) => c.id === props.selectedId)
}

/** Lane J2：每根行副标题用 effective 活动时间 = max(根自身 updated, 子活动时间)。 */
function rootActivity(s: SessionSkeleton): number | null {
  const selfTs = childTimeMs(s.time?.updated)
  const childTs = props.childActivityOf ? props.childActivityOf(s.directory, s.id) : null
  const effective = Math.max(selfTs, childTs ?? 0)
  return effective || null
}

/** T8（ux-batch-d #6）：按 sessionKey（禁手写 \u0000 拼接）查 composite 状态。 */
function compositeOf(s: SessionSkeleton): CompositeStatus | undefined {
  return props.compositeStatuses?.get(sessionKey(s.directory, s.id))
}
</script>

<template>
  <section
    class="recent"
    :class="{
      'recent--collapsed': collapsed,
      'recent--fill': !collapsed && fill,
      'recent--content': !collapsed && !fill,
    }"
    aria-label="近期会话"
  >
    <header class="recent__header">
      <h2 class="pane-title">
        近期会话 <span class="pane-count" data-testid="recent-section-count">{{ sessions.length }}</span>
      </h2>
      <div class="recent__actions">
        <SyncedSpinner v-if="loading" aria-label="刷新中" />
        <button
          type="button"
          class="recent__create"
          data-testid="create-session"
          :disabled="createLoading"
          aria-label="新会话"
          title="新会话"
          @click="emit('createSession')"
        >
          <!-- Wave 3 F4：Material `add`；加载中回退「…」文本。 -->
          <span v-if="createLoading">…</span>
          <IconAdd v-else :size="18" />
        </button>
        <button
          type="button"
          class="collapse-toggle"
          data-testid="recent-collapse-toggle"
          :style="collapseToggleHashStyle"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? '展开近期会话' : '折叠近期会话'"
          @click="emit('toggleCollapse')"
        >
          <!-- Wave 3 F4：折叠态 Material `chevron_right`，展开态 `expand_more`。 -->
          <IconChevronRight v-if="collapsed" :size="18" />
          <IconExpandMore v-else :size="18" />
        </button>
      </div>
    </header>

    <p
      v-if="!collapsed && degraded"
      class="recent__notice"
      data-testid="recent-degraded"
    >数据可能滞后，列表可能不完整</p>
    <p v-else-if="!collapsed && error" class="recent__notice recent__notice--error">{{ error }}</p>

    <div v-if="!collapsed" class="recent__scroll">
      <p v-if="sessions.length === 0 && !loading" class="recent__empty">
        <!-- Wave 3 F4：空态 Material `search_off`。 -->
        <IconSearchOff :size="16" />暂无会话
      </p>
      <template v-for="s in sessions" :key="s.id">
        <SessionRow
          :session="s"
          :activity="rootActivity(s)"
          :status="statuses[`${s.directory}\0${s.id}`] ?? null"
          :has-pending="pendingSids.has(s.id)"
          :selected="selectedId === s.id"
          :busy="busySessionIds?.has(s.id)"
          :drawer-open="drawerOpen"
          :expandable="!s.parentID"
          :expanded="expandedSids.has(s.id)"
          :descendant-selected="isDescendantSelected(s)"
          :composite="compositeOf(s)"
          :topology-incomplete="topologyIncomplete === true"
          @select="emit('select', $event)"
          @toggle-expand="toggleExpand(s)"
          @archive="emit('archive', $event)"
          @delete="emit('delete', $event)"
          @toast="emit('toast', $event)"
          @rename="emit('rename', $event)"
          @force-abort="emit('forceAbort', $event)"
        />
        <!-- 需求 2：展开态子会话清单（懒加载，三态：加载中/失败/空）。 -->
        <div
          v-if="!s.parentID && expandedSids.has(s.id)"
          class="recent__children"
          data-testid="session-children"
        >
          <p v-if="loadingSids.has(s.id)" class="recent__child-note" data-testid="session-children-loading">
            加载子会话中…
          </p>
          <p
            v-else-if="errorSids.has(s.id)"
            class="recent__child-note recent__child-note--error"
            data-testid="session-children-error"
          >
            子会话加载失败
          </p>
          <template v-else>
            <p
              v-if="(childrenBySid.get(s.id) ?? []).length === 0"
              class="recent__child-note"
              data-testid="session-children-empty"
            >
              无子会话
            </p>
            <button
              v-for="c in childrenBySid.get(s.id) ?? []"
              :key="c.id"
              type="button"
              class="recent__child-row"
              :class="{ 'recent__child-row--selected': selectedId === c.id }"
              :style="childHashStyle(s)"
              data-testid="session-child-row"
              :aria-label="`进入子会话 ${childTitle(c)}`"
              @click="emit('select', { id: c.id, directory: c.directory })"
            >
              <!-- 待处理/重试徽标置于标题左侧；busy 则在右侧 meta 用 spinner 顶替时间。 -->
              <span
                v-if="childBadge(c) === 'pending'"
                class="recent__child-badge"
                data-testid="child-badge-pending"
                title="有待处理项"
                aria-label="有待处理项"
              >
                <IconHelpOutline :size="14" />
              </span>
              <span
                v-if="childBadge(c) === 'retry'"
                class="recent__child-badge recent__child-badge--retry"
                data-testid="child-badge-retry"
              >
                重试中
              </span>
              <span class="recent__child-title truncate-single">{{ childTitle(c) }}</span>
              <span class="recent__child-meta">
                <!-- busy：agent 名保留，spinner 顶替时间位；非 busy：agent · 相对时间。 -->
                <template v-if="childBadge(c) === 'busy'">
                  <span v-if="c.agent?.trim()">{{ c.agent.trim() }} ·</span>
                  <SyncedSpinner
                    data-testid="child-meta-busy"
                    title="忙碌中"
                    aria-label="忙碌中"
                  />
                </template>
                <template v-else>{{ childMeta(c) }}</template>
              </span>
            </button>
          </template>
        </div>
      </template>
      <div v-if="hasMore" class="recent__more">
        <button type="button" class="recent__more-btn" :disabled="loading" @click="emit('loadMore')">
          加载更多
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.recent {
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
}

.recent--collapsed {
  flex: none;
}

.recent--fill {
  flex: 1 0 auto;
}

.recent__header {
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

.pane-count {
  color: var(--on-surface-variant);
  font-weight: var(--fw-regular);
}

.recent__actions {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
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

.recent__create {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-pill);
  color: var(--on-surface-variant);
  font-size: var(--fs-title);
}

.recent__create:hover:not(:disabled) { background: var(--surface-c); color: var(--on-surface); }
.recent__create:disabled { opacity: var(--opacity-disabled); }

.collapse-toggle:hover,
.collapse-toggle[aria-expanded='true'] {
  color: var(--recent-collapse-color, var(--on-surface));
  background: var(--surface-c);
}

.recent__notice {
  margin: 0 var(--sp-4) var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
  background: var(--surface-c-high);
  border-radius: var(--r-xs);
}

.recent__notice--error {
  color: var(--error);
}

.recent__scroll {
  overflow: visible;
  padding: 0 var(--sp-2) var(--sp-2);
}

.recent__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  padding: var(--sp-4);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  text-align: center;
}

.recent__more {
  display: flex;
  justify-content: center;
  padding: var(--sp-2);
}

.recent__more-btn {
  font-size: var(--fs-small);
  color: var(--primary);
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-pill);
}

.recent__more-btn:hover:not(:disabled) {
  background: var(--surface-c);
}

.recent__more-btn:disabled {
  color: var(--on-surface-variant);
}

/* ---------------- 需求 2：子会话清单（缩进轻量子行） ---------------- */

.recent__children {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  margin: 0 0 var(--sp-1) var(--pane-child-indent);
  padding-right: var(--sp-2);
}

.recent__child-note {
  margin: 0;
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.recent__child-note--error {
  color: var(--error);
}

.recent__child-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  min-height: var(--control-height);
  padding: var(--sp-1) var(--sp-2);
  border-radius: var(--r-xs);
  text-align: left;
}

.recent__child-row:hover {
  background: var(--surface-c);
}

.recent__child-row--selected,
.recent__child-row--selected:hover {
  background: var(--session-selected, var(--secondary-container));
  border-radius: var(--r-md);
}

.recent__child-title {
  flex: 1;
  font-size: var(--fs-small);
  color: var(--on-surface);
}

.recent__child-meta {
  flex: none;
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  white-space: nowrap;
}

.recent__child-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}
</style>

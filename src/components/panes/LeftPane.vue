<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DirectoryEntry, SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import type { SseState } from '../../sse/connect'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import ConnectionPopover from './ConnectionPopover.vue'
import { IconDns } from '../chat/icons'
import FolderPickerDialog from './FolderPickerDialog.vue'
import LinkProjectDialog from './LinkProjectDialog.vue'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import RecentSessionsSection from './RecentSessionsSection.vue'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { APP_DISPLAY_NAME } from '../../version'
import logoUrl from '../../assets/logo.svg'

/**
 * 左栏（redesign §2.1）：48px 头部（字标 oc-webui + SSE 状态点）+
 * 两分区独立滚动（近期会话 flex 1 1 60% / 已关联项目 flex 1 1 40%，max-height 40%）。
 */
const props = defineProps<{
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
  drawerOpen?: boolean
  sessions: SessionSkeleton[]
  /** B2：项目展开数据源——normalizeDirKey → 完整已加载分组（不随全局 top-N 截断）。 */
  projectGroups: Record<string, SessionSkeleton[]>
  statuses: Record<string, SessionStatusEntry>
  activityByKey: Record<string, number>
  degraded?: boolean
  partial: string[]
  hasMore: boolean
  recentLoading: boolean
  recentError: string | null
  pendingSids: ReadonlySet<string>
  favorites: string[]
  directories: DirectoryEntry[] | null
  selectedId: string | null
  /** Lane J2：选中会话的父会话 id（子会话时非 null），传给 RecentSessionsSection 用于未展开父行三角高亮。 */
  selectedParentId?: string | null
  /** Lane J2：子活动时间戳查询函数，传给 RecentSessionsSection 用于每根行副标题计算。 */
  childActivityOf?: ((directory: string, rootSid: string) => number | null) | null
  busySessionIds?: ReadonlySet<string>
  createLoading?: boolean
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  projectClick: [directory: string]
  selectProjectSession: [payload: { id: string; directory: string }]
  unlink: [directory: string]
  linked: [directory: string]
  createSession: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  toast: [message: string]
  reconnect: []
  rename: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  createInProject: [directory: string]
}>()

const linkDialogOpen = ref(false)
const folderPickerOpen = ref(false)
const connectionOpen = ref(false)
const connectionAnchor = ref<HTMLButtonElement | null>(null)
const COLLAPSED_STORAGE_KEY = 'oc-webui:leftpane-collapsed'
interface CollapsedSections {
  recent: boolean
  projects: boolean
}

function readCollapsedSections(): CollapsedSections {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY)
    if (raw === null) return { recent: false, projects: false }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return { recent: false, projects: false }
    const value = parsed as Record<string, unknown>
    return {
      recent: value.recent === true,
      projects: value.projects === true,
    }
  } catch {
    return { recent: false, projects: false }
  }
}

const collapsed = ref<CollapsedSections>(readCollapsedSections())

function toggleSection(section: keyof CollapsedSections): void {
  collapsed.value = { ...collapsed.value, [section]: !collapsed.value[section] }
}

watch(collapsed, (value) => {
  try {
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // localStorage 不可用时保留当前会话内状态，不阻断主界面。
  }
}, { deep: true })

const SSE_LABEL: Record<string, string> = {
  connected: 'SSE 已连接',
  connecting: 'SSE 连接中',
  error: 'SSE 连接异常',
}

const sseStatus = computed(() => props.sse.status)

/**
 * 已关联项目列表排序（左栏改造需求 1）：项目按「组内会话 max(time.updated)」
 * 降序——数据源 activityByKey（useRecentSessions 从 fullMerged 全量快照派生的
 * per-normalizeDirKey 最新活动毫秒数，语义已核实正确）。无活动/平局 → 0 沉底并
 * 保持 favorites 原 MRU 序（Array#sort 稳定排序）。digest changed 定向 upsert →
 * fullMerged 更新 → activityByKey computed 随动 → 本 computed 自动重排。
 * FolderPickerDialog 的 linked-directories 仍用原始 favorites（排除集语义，顺序无关）。
 */
const sortedFavorites = computed(() => {
  const activityOf = (dir: string): number => props.activityByKey[normalizeDirKey(dir)] ?? 0
  return [...props.favorites].sort((a, b) => activityOf(b) - activityOf(a))
})

watch(() => props.drawerOpen, (open) => {
  if (open === false) connectionOpen.value = false
})
</script>

<template>
  <aside class="left-pane" aria-label="左栏">
    <header class="left-pane__header">
      <img :src="logoUrl" alt="" class="left-pane__logo" width="22" height="22" aria-hidden="true" />
      <span class="left-pane__wordmark">{{ APP_DISPLAY_NAME }}</span>
      <button
        ref="connectionAnchor"
        type="button"
        class="left-pane__sse-dot"
        :class="`left-pane__sse-dot--${sseStatus === 'error' ? 'error' : 'neutral'}`"
        :title="SSE_LABEL[sseStatus]"
        :aria-label="SSE_LABEL[sseStatus]"
        data-testid="connection-trigger"
        :aria-expanded="connectionOpen"
        @click="connectionOpen = !connectionOpen"
      >
        <!-- Wave 3 F4：Material `dns`，颜色沿用连接状态 tint 类。 -->
        <IconDns :size="18" />
      </button>
    </header>

    <RecentSessionsSection
      :sessions="sessions"
      :statuses="statuses"
      :activity-by-key="activityByKey"
      :degraded="degraded"
      :partial="partial"
      :has-more="hasMore"
      :loading="recentLoading"
      :error="recentError"
      :pending-sids="pendingSids"
      :selected-id="selectedId"
      :selected-parent-id="selectedParentId ?? null"
      :child-activity-of="childActivityOf ?? undefined"
      :busy-session-ids="busySessionIds"
      :create-loading="createLoading"
      :drawer-open="drawerOpen"
      :collapsed="collapsed.recent"
      @select="emit('select', $event)"
      @load-more="emit('loadMore')"
      @create-session="emit('createSession')"
      @archive="emit('archive', $event)"
      @delete="emit('delete', $event)"
      @toast="emit('toast', $event)"
      @toggle-collapse="toggleSection('recent')"
      @rename="emit('rename', $event)"
    />

    <LinkedProjectsSection
      :favorites="sortedFavorites"
      :directories="directories"
      :project-groups="projectGroups"
      :partial="partial"
      :collapsed="collapsed.projects"
      @project-click="emit('projectClick', $event)"
      @select-session="emit('selectProjectSession', $event)"
      @unlink="emit('unlink', $event)"
      @open-link-dialog="linkDialogOpen = true"
      @open-folder-picker="folderPickerOpen = true"
      @toggle-collapse="toggleSection('projects')"
      @create-in-project="emit('createInProject', $event)"
    />

    <LinkProjectDialog
      :open="linkDialogOpen"
      @close="linkDialogOpen = false"
      @linked="emit('linked', $event)"
    />
    <FolderPickerDialog
      :open="folderPickerOpen"
      :linked-directories="favorites"
      @close="folderPickerOpen = false"
      @linked="emit('linked', $event)"
    />
    <ConnectionPopover
      :open="connectionOpen"
      :anchor="connectionAnchor"
      :sse="sse"
      :token-diagnostics="tokenDiagnostics"
      @close="connectionOpen = false"
      @reconnect="emit('reconnect')"
    />
  </aside>
</template>

<style scoped>
.left-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-c-low);
}

.left-pane__header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 var(--sp-4);
  border-bottom: 1px solid var(--outline-variant);
}

.left-pane__wordmark {
  font-size: var(--fs-title);
  font-weight: 600;
  color: var(--on-surface);
  letter-spacing: 0.01em;
}

.left-pane__logo {
  display: block;
  flex-shrink: 0;
  margin-right: 8px;
  border-radius: 4px;
}

.left-pane__sse-dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--on-surface-variant);
  cursor: pointer;
}

.left-pane__sse-dot--neutral {
  color: var(--on-surface-variant);
}

.left-pane__sse-dot--error {
  color: var(--error);
}
</style>

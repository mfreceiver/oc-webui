<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ActionInfo, DirectoryEntry, SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import type { SseState } from '../../sse/connect'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import ActionResultDialog from './ActionResultDialog.vue'
import ConnectionPopover from './ConnectionPopover.vue'
import { IconDns, IconThemeAuto, IconThemeDark, IconThemeLight } from '../chat/icons'
import FolderPickerDialog from './FolderPickerDialog.vue'
import LinkProjectDialog from './LinkProjectDialog.vue'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import RecentSessionsSection from './RecentSessionsSection.vue'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { useTheme, type ThemePreference } from '../../composables/useTheme'
import type { CompositeStatus, SessionKey } from '../../features/sessions/sessionIndexStore'
import { APP_DISPLAY_NAME } from '../../version'

/**
 * 左栏（redesign §2.1）：48px 头部（字标 oc-webui + SSE 状态点）+
 * 单一中轨滚动：两 section 按折叠状态共享剩余空间。
 */
const { preference, toggle } = useTheme()
const THEME_LABELS: Record<ThemePreference, string> = {
  auto: '主题：跟随系统（点击切换浅色）',
  light: '主题：浅色（点击切换深色）',
  dark: '主题：深色（点击恢复跟随系统）',
}
const themeLabel = computed(() => THEME_LABELS[preference.value])
/* oracle 裁决 1：图标随偏好轮换（auto=contrast / light=sun / dark=moon） */
const THEME_ICONS: Record<ThemePreference, typeof IconThemeAuto> = {
  auto: IconThemeAuto,
  light: IconThemeLight,
  dark: IconThemeDark,
}
const themeIcon = computed(() => THEME_ICONS[preference.value])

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
  /** MainShell 控制 FolderPickerDialog 开闭，浏览事件由关联项目弹窗上抛。 */
  folderPickerOpen?: boolean
  /** T8（ux-batch-d #6）：composite busy 状态表（MainShell useRecentSessions 下发）。 */
  compositeStatuses?: ReadonlyMap<SessionKey, CompositeStatus>
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  projectClick: [directory: string]
  selectProjectSession: [payload: { id: string; directory: string }]
  unlink: [directory: string]
  linked: [directory: string]
  browseDirectory: []
  closeFolderPicker: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  /** T9（ux-batch-d）：toast 双参（message + 可选 variant）——ActionsMenu/
   *  RecentSessionsSection 上抛链统一形状（MainShell showToast 兼容单参调用）。 */
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
  rename: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  createInProject: [directory: string]
  /** T8（ux-batch-d #8）：强制中止子树（SessionRow → MainShell）。 */
  forceAbort: [payload: { rootId: string; directory: string }]
}>()

const linkDialogOpen = ref(false)
const connectionOpen = ref(false)
const connectionAnchor = ref<HTMLButtonElement | null>(null)
/**
 * 浏览类操作结果弹窗（独立于 ConnectionPopover 的生命周期）：点击 query 项后
 * 浮窗关闭、本弹窗打开，弹窗内点击/复制文本不再连带关闭任何东西。
 */
const resultDialog = ref<{ open: boolean; action: ActionInfo | null }>({ open: false, action: null })

/** ConnectionPopover @action：关闭连接浮窗并打开结果弹窗（浮窗卸载不带走弹窗）。 */
function onQueryAction(action: ActionInfo): void {
  connectionOpen.value = false
  resultDialog.value = { open: true, action }
}

function closeResultDialog(): void {
  resultDialog.value = { open: false, action: null }
}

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

type SectionLayout = 'both-open' | 'recent-collapsed' | 'projects-collapsed' | 'both-collapsed'

const sectionLayout = computed<SectionLayout>(() => {
  if (collapsed.value.recent && collapsed.value.projects) return 'both-collapsed'
  if (collapsed.value.recent) return 'recent-collapsed'
  if (collapsed.value.projects) return 'projects-collapsed'
  return 'both-open'
})

function toggleSection(section: keyof CollapsedSections): void {
  collapsed.value = { ...collapsed.value, [section]: !collapsed.value[section] }
}

/** 先关闭关联项目弹窗，再请求 MainShell 打开 FolderPickerDialog，避免 modal 叠加。 */
function openFolderPickerFromLinkDialog(): void {
  linkDialogOpen.value = false
  emit('browseDirectory')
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
  if (open === false) {
    connectionOpen.value = false
  }
})
</script>

<template>
  <aside class="left-pane" aria-label="左栏">
    <header class="left-pane__header">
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
        <IconDns :size="24" />
      </button>
      <span class="left-pane__wordmark">{{ APP_DISPLAY_NAME }}</span>
      <button
        type="button"
        class="left-pane__theme-toggle"
        :title="themeLabel"
        :aria-label="themeLabel"
        data-testid="theme-toggle"
        @click="toggle"
      >
        <component :is="themeIcon" :size="18" />
      </button>
    </header>

    <div
      class="left-pane__sections"
      :class="`left-pane__sections--${sectionLayout}`"
      data-testid="left-pane-sections"
    >
      <RecentSessionsSection
        :sessions="sessions"
        :statuses="statuses"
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
        :drawer-open="drawerOpen"
        :collapsed="collapsed.recent"
        :fill="sectionLayout === 'projects-collapsed'"
        :composite-statuses="compositeStatuses"
        :topology-incomplete="topologyIncomplete === true"
        @select="emit('select', $event)"
        @load-more="emit('loadMore')"
        @archive="emit('archive', $event)"
        @delete="emit('delete', $event)"
        @toast="emit('toast', $event)"
        @toggle-collapse="toggleSection('recent')"
        @rename="emit('rename', $event)"
        @force-abort="emit('forceAbort', $event)"
      />

      <LinkedProjectsSection
        :favorites="sortedFavorites"
        :directories="directories"
        :project-groups="projectGroups"
        :partial="partial"
        :collapsed="collapsed.projects"
        :fill="sectionLayout === 'recent-collapsed'"
        :composite-statuses="compositeStatuses"
        :busy-session-ids="busySessionIds"
        @project-click="emit('projectClick', $event)"
        @select-session="emit('selectProjectSession', $event)"
        @unlink="emit('unlink', $event)"
        @open-link-dialog="linkDialogOpen = true"
        @toggle-collapse="toggleSection('projects')"
        @create-in-project="emit('createInProject', $event)"
        @archive="emit('archive', $event)"
        @delete="emit('delete', $event)"
        @rename="emit('rename', $event)"
        @force-abort="emit('forceAbort', $event)"
      />
    </div>

    <LinkProjectDialog
      :open="linkDialogOpen"
      @close="linkDialogOpen = false"
      @browse-directory="openFolderPickerFromLinkDialog"
      @linked="emit('linked', $event)"
    />
    <FolderPickerDialog
      :open="folderPickerOpen === true"
      :linked-directories="favorites"
      @close="emit('closeFolderPicker')"
      @linked="emit('linked', $event)"
    />
    <ConnectionPopover
      :open="connectionOpen"
      :anchor="connectionAnchor"
      :sse="sse"
      :token-diagnostics="tokenDiagnostics"
      @close="connectionOpen = false"
      @toast="(message, variant) => emit('toast', message, variant)"
      @action="onQueryAction"
    />
    <ActionResultDialog
      :open="resultDialog.open"
      :action="resultDialog.action"
      @request-close="closeResultDialog"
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
  justify-content: flex-start;
  gap: var(--sp-2);
  height: 48px;
  padding: 0 var(--sp-4);
  border-bottom: 1px solid var(--outline-variant);
  background: var(--surface-band);
}

.left-pane__sections {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  /* 滚动条视觉隐藏（滚动能力保留）：显隐切换会挤压内容宽度、
     造成右缘控件（时间列/动作列）横向位移——零占位从根本上消除该抖动。
     与 ChatComposer textarea 同型做法（scrollbar-width: none + ::-webkit-scrollbar）。
     注意：基础块不能加 scrollbar-color 等「标准」滚动条属性——Chromium 121+
     一旦命中标准属性就会整体忽略 ::-webkit-scrollbar 定制（见 style.css 全局
     滚动条块与 ChatMessageList 的同类注释）。 */
  scrollbar-width: none;
}

.left-pane__sections::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.left-pane__sections--both-collapsed {
  justify-content: space-between;
}

.left-pane__wordmark {
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
  letter-spacing: var(--ls-label);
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

.left-pane__theme-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--icon-sm);
  height: var(--icon-sm);
  margin-left: auto;
  color: var(--on-surface-variant);
  border: none;
  background: transparent;
  border-radius: var(--r-pill);
}

.left-pane__theme-toggle:hover {
  color: var(--on-surface);
  background: var(--surface-c-high);
}

.left-pane__theme-toggle:focus-visible {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
</style>

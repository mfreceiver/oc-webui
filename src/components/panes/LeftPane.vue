<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ApiMode, DirectoryEntry, SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import type { SseState } from '../../sse/connect'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import ConnectionPopover from './ConnectionPopover.vue'
import FolderPickerDialog from './FolderPickerDialog.vue'
import LinkProjectDialog from './LinkProjectDialog.vue'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import RecentSessionsSection from './RecentSessionsSection.vue'

/**
 * 左栏（redesign §2.1）：48px 头部（字标 oc-webui + SSE 状态点）+
 * 两分区独立滚动（近期会话 flex 1 1 60% / linked 项目 flex 1 1 40%，max-height 40%）。
 */
const props = defineProps<{
  sse: SseState
  tokenDiagnostics: TokenStreamDiagnostics | null
  mode: ApiMode
  wireVersion: number
  drawerOpen?: boolean
  sessions: SessionSkeleton[]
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
  busySessionIds?: ReadonlySet<string>
  createLoading?: boolean
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  projectClick: [directory: string]
  unlink: [directory: string]
  linked: [directory: string]
  createSession: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  toast: [message: string]
  reconnect: []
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

watch(() => props.drawerOpen, (open) => {
  if (open === false) connectionOpen.value = false
})
</script>

<template>
  <aside class="left-pane" aria-label="左栏">
    <header class="left-pane__header">
      <span class="left-pane__wordmark">oc-webui</span>
      <button
        ref="connectionAnchor"
        type="button"
        class="left-pane__sse-dot"
        :class="`left-pane__sse-dot--${sseStatus}`"
        :title="SSE_LABEL[sseStatus]"
        :aria-label="SSE_LABEL[sseStatus]"
        data-testid="connection-trigger"
        :aria-expanded="connectionOpen"
        @click="connectionOpen = !connectionOpen"
      />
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
    />

    <LinkedProjectsSection
      :favorites="favorites"
      :directories="directories"
      :collapsed="collapsed.projects"
      @project-click="emit('projectClick', $event)"
      @unlink="emit('unlink', $event)"
      @open-link-dialog="linkDialogOpen = true"
      @open-folder-picker="folderPickerOpen = true"
      @toggle-collapse="toggleSection('projects')"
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
      :mode="mode"
      :wire-version="wireVersion"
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
  background: var(--bg);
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

.left-pane__sse-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.left-pane__sse-dot--connected {
  background: var(--state-success-fg);
}

.left-pane__sse-dot--connecting {
  background: var(--state-warning-fg);
}

.left-pane__sse-dot--error {
  background: var(--error);
}
</style>

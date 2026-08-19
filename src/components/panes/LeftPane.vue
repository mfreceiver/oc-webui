<script setup lang="ts">
import { ref } from 'vue'
import type { DirectoryEntry, SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import LinkProjectDialog from './LinkProjectDialog.vue'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import RecentSessionsSection from './RecentSessionsSection.vue'

/**
 * 左栏（redesign §2.1）：48px 头部（字标 oc-webui + SSE 状态点）+
 * 两分区独立滚动（近期会话 flex 1 1 60% / linked 项目 flex 1 1 40%，max-height 40%）。
 */
defineProps<{
  sseStatus: 'connecting' | 'connected' | 'error'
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
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  projectClick: [directory: string]
  unlink: [directory: string]
  linked: [directory: string]
}>()

const linkDialogOpen = ref(false)

const SSE_LABEL: Record<string, string> = {
  connected: 'SSE 已连接',
  connecting: 'SSE 连接中',
  error: 'SSE 连接异常',
}
</script>

<template>
  <aside class="left-pane" aria-label="左栏">
    <header class="left-pane__header">
      <span class="left-pane__wordmark">oc-webui</span>
      <span
        class="left-pane__sse-dot"
        :class="`left-pane__sse-dot--${sseStatus}`"
        :title="SSE_LABEL[sseStatus]"
        :aria-label="SSE_LABEL[sseStatus]"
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
      @select="emit('select', $event)"
      @load-more="emit('loadMore')"
    />

    <LinkedProjectsSection
      :favorites="favorites"
      :directories="directories"
      @project-click="emit('projectClick', $event)"
      @unlink="emit('unlink', $event)"
      @open-link-dialog="linkDialogOpen = true"
    />

    <LinkProjectDialog
      :open="linkDialogOpen"
      @close="linkDialogOpen = false"
      @linked="emit('linked', $event)"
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

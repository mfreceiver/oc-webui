<script setup lang="ts">
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import SessionRow from './SessionRow.vue'
import { IconAdd, IconChevronRight, IconExpandMore, IconSearchOff } from '../chat/icons'

/**
 * 近期会话分区（redesign §2.2）：sticky 标题行 + 刷新指示、独立滚动列表、
 * degraded/partial 提示细条、loadMore 按钮；数据源 useRecentSessions 零改动复用。
 */
defineProps<{
  sessions: SessionSkeleton[]
  /** 键：`directory\0sid`。 */
  statuses: Record<string, SessionStatusEntry>
  /** 键：normalizeDirKey(directory)。 */
  activityByKey: Record<string, number>
  /** v4 降级页（200+degraded:true）。 */
  degraded?: boolean
  /** per-directory 拉取失败的目录列表。 */
  partial: string[]
  /** 请求失败目录的 normalizeDirKey 集合（仅 legacy 路径；全局「列表可能不完整」判据）。 */
  failedDirs: string[]
  hasMore: boolean
  loading: boolean
  error: string | null
  /** 有待处理 question/permission 卡片的 sid 集合。 */
  pendingSids: ReadonlySet<string>
  selectedId: string | null
  collapsed?: boolean
  busySessionIds?: ReadonlySet<string>
  createLoading?: boolean
  drawerOpen?: boolean
}>()

const emit = defineEmits<{
  select: [payload: { id: string; directory: string }]
  loadMore: []
  toggleCollapse: []
  createSession: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  toast: [message: string]
}>()
</script>

<template>
  <section class="recent" :class="{ 'recent--collapsed': collapsed }" aria-label="近期会话">
    <header class="recent__header">
      <h2 class="pane-title">
        近期会话 <span class="pane-count" data-testid="recent-section-count">{{ sessions.length }}</span>
      </h2>
      <div class="recent__actions">
        <span v-if="loading" class="spinner" aria-label="刷新中" />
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

    <p v-if="!collapsed && (degraded || failedDirs.length > 0)" class="recent__notice">列表可能不完整</p>
    <p v-else-if="!collapsed && error" class="recent__notice recent__notice--error">{{ error }}</p>

    <div v-if="!collapsed" class="recent__scroll">
      <p v-if="sessions.length === 0 && !loading" class="recent__empty">
        <!-- Wave 3 F4：空态 Material `search_off`。 -->
        <IconSearchOff :size="16" />暂无会话
      </p>
      <SessionRow
        v-for="s in sessions"
        :key="s.id"
        :session="s"
        :activity="activityByKey[normalizeDirKey(s.directory)] ?? null"
        :status="statuses[`${s.directory}\0${s.id}`] ?? null"
        :has-pending="pendingSids.has(s.id)"
        :selected="selectedId === s.id"
        :busy="busySessionIds?.has(s.id)"
        :drawer-open="drawerOpen"
        @select="emit('select', $event)"
        @archive="emit('archive', $event)"
        @delete="emit('delete', $event)"
        @toast="emit('toast', $event)"
      />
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
  flex: 1 1 60%;
  min-height: 0;
}

.recent--collapsed {
  flex: none;
  min-height: auto;
}

.recent__header {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-4) var(--sp-1);
  background: var(--bg);
}

.pane-title {
  font-size: var(--fs-small);
  font-weight: 600;
  color: var(--on-surface-variant);
  letter-spacing: 0.02em;
}

.pane-count {
  color: var(--on-surface-variant);
  font-weight: 400;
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
.recent__create:disabled { opacity: 0.5; }

.collapse-toggle:hover {
  color: var(--on-surface);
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
  flex: 1;
  min-height: 0;
  overflow-y: auto;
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
</style>

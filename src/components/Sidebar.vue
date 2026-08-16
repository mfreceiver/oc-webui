<script setup lang="ts">
// 侧栏组合层（mvp-plan §4 屏 1）：目录切换器 + 会话列表 + 刷新按钮 + 错误/截断提示。
// 纯组合：数据由 HomeView 的 useSessionList 供给，本组件不持状态。
import type { DirectoryEntry, SessionSkeleton, SessionStatusEntry } from '../api/protocol'
import DirectorySwitcher from './DirectorySwitcher.vue'
import SessionList from './SessionList.vue'

defineProps<{
  directories: DirectoryEntry[]
  directory: string | null
  sessions: SessionSkeleton[]
  statuses: Record<string, SessionStatusEntry>
  loading?: boolean
  error?: string | null
  truncated?: boolean
  search: string
}>()

const emit = defineEmits<{
  'update:directory': [d: string | null]
  'update:search': [v: string]
  select: [s: SessionSkeleton]
  refresh: []
}>()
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
      @update:model-value="emit('update:directory', $event)"
    />

    <SessionList
      :sessions="sessions"
      :statuses="statuses"
      :loading="loading"
      :search="search"
      @update:search="emit('update:search', $event)"
      @select="emit('select', $event)"
    />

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

.sidebar__error {
  margin: 0;
  padding: 0.4rem 0.6rem;
  border-radius: 6px;
  font-size: 0.78rem;
  color: var(--fail);
  border: 1px solid var(--fail);
}

.sidebar__hint {
  margin: 0;
  font-size: 0.75rem;
  color: var(--text);
}
</style>

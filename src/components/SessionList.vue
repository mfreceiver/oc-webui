<script setup lang="ts">
// 会话列表（mvp-plan §4 屏 1）：搜索框 + 列表项（标题 / 相对时间 / busy·retry 徽标）。
// 纯展示组件：数据与刷新由 Sidebar 之上的组合层（useSessionList）供给。
import type { SessionSkeleton, SessionStatusEntry } from '../api/protocol'

defineProps<{
  sessions: SessionSkeleton[]
  statuses: Record<string, SessionStatusEntry>
  loading?: boolean
  search: string
}>()

const emit = defineEmits<{
  'update:search': [v: string]
  select: [s: SessionSkeleton]
}>()

/** 缺省标题：id 前 12 位。 */
function titleOf(s: SessionSkeleton): string {
  return s.title && s.title.length > 0 ? s.title : s.id.slice(0, 12)
}

/** 简单相对时间（time.updated，ISO）。 */
function relTime(iso?: string): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '—'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

function onSearchInput(e: Event): void {
  emit('update:search', (e.target as HTMLInputElement).value)
}
</script>

<template>
  <div class="session-list">
    <input
      class="session-list__search"
      data-testid="session-search"
      type="search"
      placeholder="搜索会话…"
      :value="search"
      @input="onSearchInput"
    />
    <p v-if="loading" class="session-list__state" data-testid="session-loading">加载中…</p>
    <p v-else-if="sessions.length === 0" class="session-list__state" data-testid="session-empty">
      暂无会话
    </p>
    <ul v-else class="session-list__items">
      <li v-for="s in sessions" :key="s.id">
        <button
          type="button"
          class="session-list__item"
          data-testid="session-item"
          @click="emit('select', s)"
        >
          <span class="session-list__title">{{ titleOf(s) }}</span>
          <span class="session-list__meta">
            <span
              v-if="statuses[s.id]?.type === 'busy'"
              class="badge badge--busy"
              data-testid="session-badge"
              >忙</span
            >
            <span
              v-else-if="statuses[s.id]?.type === 'retry'"
              class="badge badge--retry"
              data-testid="session-badge"
              >重试</span
            >
            <span class="session-list__time">{{ relTime(s.time?.updated) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.session-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.session-list__search {
  padding: 0.35rem 0.5rem;
  font: inherit;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.session-list__state {
  margin: 0.5rem 0;
  font-size: 0.85rem;
  color: var(--text);
}

.session-list__items {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.session-list__item {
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

.session-list__item:hover {
  border-color: var(--border);
  background: var(--code-bg);
}

.session-list__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-list__meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-shrink: 0;
}

.session-list__time {
  font-size: 0.72rem;
  color: var(--text);
  font-variant-numeric: tabular-nums;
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
</style>

<script setup lang="ts">
// ContextTab（redesign §4.3）：slimapi v2/v3/v4 无 token/context usage 字段——
// ocdroid 的 ContextUsageRing 不可移植（§7.4 决策），本 tab 为「状态总览」：
// 当前会话卡 + 连接状态卡 + Linked 项目状态表。
//
// ┌─────────────────────────────────────────────────────────────────┐
// │ UsageRing 占位（§4.3 预留）：若未来 slimapi 增加 usage 字段，     │
// │ 在此挂载双环 SVG（4 段色阶 <25% primary / 25–50% stateSuccessFg / │
// │ 50–75% stateWarningFg / ≥75% error，阈值源自 ocdroid              │
// │ ChatContextUsageRing.kt:25-37）。本期协议无字段，不实现。          │
// └─────────────────────────────────────────────────────────────────┘
import { computed } from 'vue'
import type {
  ApiMode,
  DirectoryEntry,
  SessionSkeleton,
  SessionStatusEntry,
} from '../../api/protocol'
import { normalizeDirKey } from '../../composables/useProjectFavorites'
import { useDirectoryColor } from '../../composables/useDirectoryColor'
import type { TokenStreamDiagnostics } from '../../composables/useRightPane'
import { dirBasename } from '../../utils/path'
import { formatRelativeTime } from '../../utils/time'
import type { SseState } from '../../sse/connect'

const props = defineProps<{
  /** 当前会话骨架（null = 未选会话）。 */
  session: SessionSkeleton | null
  /** 当前会话运行状态（statuses 聚合源）。 */
  sessionStatus: SessionStatusEntry | null
  /** 当前会话消息数（ChatView 诊断暴露）。 */
  messageCount: number
  /** 控制面 SSE 状态（useControlSse 返回值）。 */
  sse: SseState
  /** token 流诊断（null = 未选会话）。 */
  tokenDiagnostics: TokenStreamDiagnostics | null
  mode: ApiMode
  wireVersion: number
  /** Linked 项目（favorite 目录）。 */
  favorites: string[]
  /** /directories 权威结果（null = pending/failed → 计数降级「—」）。 */
  directories: DirectoryEntry[] | null
  /** 全局 statuses（`${directory} ${id}` 键）——linked 项目 busy 计数聚合源。 */
  statuses: Record<string, SessionStatusEntry>
}>()

/** statuses 键分隔符（NUL；动态构造避免源码字面量问题）。 */
const NUL = String.fromCharCode(0)

/* ------------------------------ 当前会话卡 ------------------------------ */

const sessionRows = computed<{ label: string; value: string }[]>(() => {
  const s = props.session
  if (s === null) return []
  const summary = s.summary
  const diffCount =
    summary !== undefined
      ? `+${summary.additions ?? 0} −${summary.deletions ?? 0} · ${summary.files ?? 0} 文件`
      : '—'
  const rows: { label: string; value: string }[] = [
    { label: '会话', value: s.title ?? `${s.id.slice(0, 8)}…` },
    { label: 'agent', value: s.agent ?? '—' },
    { label: 'model', value: s.model ?? '—' },
    { label: '消息数', value: String(props.messageCount) },
    { label: 'diff 计数', value: diffCount },
  ]
  const created = Number(s.time?.created)
  const updated = Number(s.time?.updated)
  rows.push({ label: '创建', value: created > 0 ? formatRelativeTime(created) : '—' })
  rows.push({ label: '更新', value: updated > 0 ? formatRelativeTime(updated) : '—' })
  return rows
})

const runState = computed<{ label: string; kind: 'busy' | 'idle' | 'retry' | 'none' }>(() => {
  const t = props.sessionStatus?.type
  if (t === 'busy') return { label: '运行中', kind: 'busy' }
  if (t === 'retry') return { label: '重试中', kind: 'retry' }
  if (t === 'idle') return { label: '空闲', kind: 'idle' }
  return { label: '—', kind: 'none' }
})

/* ------------------------------ 连接状态卡 ------------------------------ */

const sseStateLabel = computed(() => {
  if (props.sse.connected) return '已连接'
  return props.sse.status === 'connecting' ? '连接中' : '错误'
})

/* --------------------------- Linked 项目状态表 --------------------------- */

interface LinkedRow {
  directory: string
  name: string
  color: string
  /** 活跃/总会话数（null = 无权威数据 → 「—」）。 */
  counts: { active: number; total: number } | null
  busy: number
}

const linkedRows = computed<LinkedRow[]>(() => {
  return props.favorites.map((dir) => {
    const entry = props.directories?.find((d) => d.directory === dir)
    const counts =
      entry !== undefined &&
      typeof entry.activeRootSessionCount === 'number' &&
      typeof entry.rootSessionCount === 'number'
        ? { active: entry.activeRootSessionCount, total: entry.rootSessionCount }
        : null
    let busy = 0
    const norm = normalizeDirKey(dir)
    for (const [key, st] of Object.entries(props.statuses)) {
      const keyDir = key.split(NUL)[0] ?? ''
      if ((keyDir === dir || normalizeDirKey(keyDir) === norm) && st.type === 'busy') busy += 1
    }
    return {
      directory: dir,
      name: dirBasename(dir),
      color: useDirectoryColor(dir).value,
      counts,
      busy,
    }
  })
})
</script>

<template>
  <div class="context-tab" data-testid="context-tab">
    <!-- 当前会话卡 -->
    <section class="context-tab__card" data-testid="context-session-card">
      <h3 class="context-tab__card-title">当前会话</h3>
      <p v-if="session === null" class="context-tab__muted" data-testid="context-no-session">
        未选择会话
      </p>
      <template v-else>
        <div v-for="r in sessionRows" :key="r.label" class="context-tab__row">
          <span class="context-tab__row-label">{{ r.label }}</span>
          <span class="context-tab__row-value" :title="r.value">{{ r.value }}</span>
        </div>
        <div class="context-tab__row">
          <span class="context-tab__row-label">运行状态</span>
          <span class="context-tab__row-value">
            <span
              class="context-tab__state"
              :class="`context-tab__state--${runState.kind}`"
              data-testid="context-run-state"
            >{{ runState.label }}</span>
          </span>
        </div>
      </template>
    </section>

    <!-- 连接状态卡（取代被删的 SseStatus/HealthPanel） -->
    <section class="context-tab__card" data-testid="context-conn-card">
      <h3 class="context-tab__card-title">连接状态</h3>
      <div class="context-tab__row">
        <span class="context-tab__row-label">控制面 SSE</span>
        <span class="context-tab__row-value">
          <span
            class="context-tab__sse-dot"
            :class="{
              'context-tab__sse-dot--on': sse.connected,
              'context-tab__sse-dot--err': sse.status === 'error',
            }"
            aria-hidden="true"
          />
          {{ sseStateLabel }}
        </span>
      </div>
      <div class="context-tab__row">
        <span class="context-tab__row-label">心跳次数</span>
        <span class="context-tab__row-value" data-testid="context-sse-heartbeats">{{
          sse.heartbeatCount
        }}</span>
      </div>
      <div class="context-tab__row">
        <span class="context-tab__row-label">最近心跳</span>
        <span class="context-tab__row-value">{{
          sse.lastHeartbeatAt !== null ? formatRelativeTime(sse.lastHeartbeatAt) : '—'
        }}</span>
      </div>
      <div v-if="sse.lastError !== null" class="context-tab__row">
        <span class="context-tab__row-label">最近错误</span>
        <span class="context-tab__row-value context-tab__row-value--err">{{ sse.lastError }}</span>
      </div>
      <div class="context-tab__row">
        <span class="context-tab__row-label">token 流</span>
        <span class="context-tab__row-value" data-testid="context-token-status">{{
          tokenDiagnostics === null ? '未选择会话' : tokenDiagnostics.status
        }}</span>
      </div>
      <template v-if="tokenDiagnostics !== null">
        <div class="context-tab__row">
          <span class="context-tab__row-label">token 心跳</span>
          <span class="context-tab__row-value">{{ tokenDiagnostics.heartbeatCount }}</span>
        </div>
        <div class="context-tab__row">
          <span class="context-tab__row-label">最近事件</span>
          <span class="context-tab__row-value">{{
            tokenDiagnostics.lastEventAt !== null
              ? formatRelativeTime(tokenDiagnostics.lastEventAt)
              : '—'
          }}</span>
        </div>
      </template>
      <div class="context-tab__row">
        <span class="context-tab__row-label">版本协商</span>
        <span class="context-tab__row-value">{{ mode }} · wire v{{ wireVersion }}</span>
      </div>
    </section>

    <!-- Linked 项目状态表 -->
    <section class="context-tab__card" data-testid="context-linked-card">
      <h3 class="context-tab__card-title">Linked 项目</h3>
      <p v-if="linkedRows.length === 0" class="context-tab__muted" data-testid="context-linked-empty">
        暂无 linked 项目
      </p>
      <div
        v-for="row in linkedRows"
        :key="row.directory"
        class="context-tab__linked-row"
        :data-testid="`context-linked-${row.directory}`"
      >
        <span class="context-tab__linked-dot" :style="{ background: row.color }" aria-hidden="true" />
        <span class="context-tab__linked-name" :title="row.directory">{{ row.name }}</span>
        <span class="context-tab__linked-counts">{{
          row.counts === null ? '—' : `${row.counts.active} 活跃 · ${row.counts.total} 会话`
        }}</span>
        <span v-if="row.busy > 0" class="context-tab__linked-busy">{{ row.busy }} 运行中</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.context-tab {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-3);
  font-size: var(--fs-body);
  color: var(--on-surface);
}

.context-tab__card {
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-lg);
  background: var(--surface);
  padding: var(--sp-3);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.context-tab__card-title {
  margin: 0 0 var(--sp-1);
  font-size: var(--fs-small);
  font-weight: 600;
  color: var(--on-surface-variant);
  letter-spacing: 0.02em;
}

.context-tab__muted {
  margin: 0;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

.context-tab__row {
  display: flex;
  align-items: baseline;
  gap: var(--sp-3);
  min-height: 20px;
}
.context-tab__row-label {
  flex-shrink: 0;
  width: 72px;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.context-tab__row-value {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-small);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.context-tab__row-value--err {
  color: var(--error);
}

.context-tab__state--busy,
.context-tab__state--retry {
  color: var(--state-warning-fg);
}
.context-tab__state--idle {
  color: var(--state-success-fg);
}

.context-tab__sse-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
  background: var(--state-warning-fg);
  vertical-align: 1px;
}
.context-tab__sse-dot--on {
  background: var(--state-success-fg);
}
.context-tab__sse-dot--err {
  background: var(--error);
}

.context-tab__linked-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 24px;
}
.context-tab__linked-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}
.context-tab__linked-name {
  font-size: var(--fs-body);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.context-tab__linked-counts {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.context-tab__linked-busy {
  flex-shrink: 0;
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}
</style>

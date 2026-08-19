<script setup lang="ts">
import { computed } from 'vue'
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import { directoryColor } from '../../composables/useDirectoryColor'
import { dirBasename } from '../../utils/path'
import { formatRelativeTime } from '../../utils/time'

/**
 * 近期会话行（redesign §2.2）：56px 高、10px 目录色点、标题 + dirBasename·相对时间
 * 副标题；徽标优先级 question/permission 待处理 > retry > busy spinner；
 * 选中态 secondaryContainer 圆角 8px。
 */
const props = defineProps<{
  session: SessionSkeleton
  /** 目录级最新活动（activityByKey），缺省回退 session.time.updated。 */
  activity?: number | null
  /** sessions/status 轮询结果（busy/idle/retry）。 */
  status?: SessionStatusEntry | null
  /** 该 sid 有待处理 question/permission 卡片（usePendingCards）。 */
  hasPending?: boolean
  selected?: boolean
}>()

const emit = defineEmits<{
  /** 选中事件必须携带 directory（用于中栏资源目录绑定）。 */
  select: [payload: { id: string; directory: string }]
}>()

const title = computed(() => {
  const t = props.session.title?.trim()
  return t && t.length > 0 ? t : props.session.id.slice(0, 8)
})

const subtitle = computed(() => {
  const dir = dirBasename(props.session.directory)
  const ts = props.activity ?? (Number(props.session.time?.updated) || null)
  const rel = formatRelativeTime(ts, Date.now())
  return rel ? `${dir} · ${rel}` : dir
})

const color = computed(() => directoryColor(props.session.directory))

const badge = computed<'pending' | 'retry' | 'busy' | null>(() => {
  if (props.hasPending) return 'pending'
  if (props.status?.type === 'retry') return 'retry'
  if (props.status?.type === 'busy') return 'busy'
  return null
})

function onClick(): void {
  emit('select', { id: props.session.id, directory: props.session.directory })
}
</script>

<template>
  <button
    type="button"
    class="session-row"
    :class="{ 'session-row--selected': selected }"
    :aria-pressed="selected ? 'true' : 'false'"
    @click="onClick"
  >
    <span class="session-row__dot" :style="{ backgroundColor: color }" aria-hidden="true" />
    <span class="session-row__text">
      <span class="session-row__title">{{ title }}</span>
      <span class="session-row__subtitle">{{ subtitle }}</span>
    </span>
    <span v-if="badge === 'pending'" class="session-row__badge" data-testid="badge-pending">
      <span class="session-row__warn-dot" title="有待处理项" aria-label="有待处理项" />
    </span>
    <span v-else-if="badge === 'retry'" class="session-row__badge session-row__badge--retry" data-testid="badge-retry">
      <span class="session-row__warn-dot" aria-hidden="true" />重试中
    </span>
    <span v-else-if="badge === 'busy'" class="session-row__badge" data-testid="badge-busy">
      <span class="spinner" title="忙碌中" aria-label="忙碌中" />
    </span>
  </button>
</template>

<style scoped>
.session-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  height: 56px;
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  text-align: left;
}

.session-row:hover {
  background: var(--surface-c);
}

.session-row--selected,
.session-row--selected:hover {
  background: var(--secondary-container);
}

.session-row__dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.session-row__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.session-row__title {
  font-size: var(--fs-body);
  font-weight: 500;
  color: var(--on-surface);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-row--selected .session-row__title {
  color: var(--on-secondary-container);
}

.session-row__subtitle {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-row__badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}

.session-row__warn-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--state-warning-fg);
}
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import type { CompositeStatus } from '../../composables/useRecentSessions'
import { directoryColor } from '../../composables/useDirectoryColor'
import { projectColorOf } from '../../utils/projectColor'
import { dirBasename } from '../../utils/path'
import { formatRelativeTime, toTs } from '../../utils/time'
import SessionActionMenu from './SessionActionMenu.vue'
import {
  IconChat,
  IconChevronRight,
  IconErrorOutline,
  IconExpandMore,
  IconHelpOutline,
  IconMoreVert,
} from '../chat/icons'

/**
 * 近期会话行（redesign §2.2）：48px 高、10px 目录色点、标题 + dirBasename·相对时间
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
  /** 归档/删除正在执行；只禁用动作菜单，仍允许切换会话。 */
  busy?: boolean
  /** 窄屏抽屉关闭时收起 Teleport 菜单。 */
  drawerOpen?: boolean
  /** 左栏改造需求 2：根会话行左侧图标换成展开/收起子会话的 chevron。 */
  expandable?: boolean
  /** 子会话清单当前展开态（状态由父层持有——展开记忆不在本组件）。 */
  expanded?: boolean
  /** 需求⑦：该行有子会话被选中（仅影响未展开时三角高亮，行本身不高亮）。 */
  descendantSelected?: boolean
  /** T8（ux-batch-d #6）：composite busy 状态（自身或子树 busy）。 */
  composite?: CompositeStatus
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
}>()

const emit = defineEmits<{
  /** 选中事件必须携带 directory（用于中栏资源目录绑定）。 */
  select: [payload: { id: string; directory: string }]
  /** 点击展开/收起 chevron（行本体点击仍只 select，不触发展开）。 */
  toggleExpand: []
  archive: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  rename: [payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }]
  forceAbort: [payload: { rootId: string; directory: string }]
}>()

const menuOpen = ref(false)
const menuButton = ref<HTMLButtonElement | null>(null)

watch(() => props.drawerOpen, (open) => {
  if (open === false) menuOpen.value = false
})

const title = computed(() => {
  const t = props.session.title?.trim()
  return t && t.length > 0 ? t : props.session.id.slice(0, 8)
})

const subtitle = computed(() => {
  const dir = dirBasename(props.session.directory)
  // wire v4 time.updated 为 epoch ms 数字——裸 Date.parse(数字) → NaN → 误显
  // '-'；统一经 toTs 归一（number 直取 / ISO 与纯数字字符串走解析，缺失→null）。
  const ts = props.activity ?? toTs(props.session.time?.updated)
  const rel = formatRelativeTime(ts, Date.now())
  return rel ? `${dir} · ${rel}` : dir
})

const color = computed(() => directoryColor(props.session.directory))

/** 左栏改造 ②：项目主题色点（目录名左侧 8px 圆点，projectColorOf 纯函数自算）。 */
const projectDotColor = computed(() => projectColorOf(props.session.directory))

const badge = computed<'pending' | 'retry' | 'busy' | null>(() => {
  if (props.hasPending) return 'pending'
  if (props.status?.type === 'retry') return 'retry'
  // rev-sgpt B1：composite（T7 rollup 权威）在场时以 selfBusy 为准驱动主 busy 徽标；
  // 不可用（null/undefined）时回退 SSE status.type——两个状态源不叠加。
  if (props.composite !== undefined && props.composite !== null) {
    return props.composite.selfBusy ? 'busy' : null
  }
  if (props.status?.type === 'busy') return 'busy'
  return null
})

/**
 * T8（ux-batch-d #6）：子任务徽标。selfBusy 时现有「忙碌中」徽标已表达（不重复渲染）；
 * 否则子树有 busy 后代 → 次要徽标「子任务 N」。title 列出样本标题（溢出附「另 N 个」）。
 */
const subBadge = computed(() => {
  if (badge.value !== null) return null
  const composite = props.composite
  if (composite === undefined || composite.selfBusy || composite.busyChildCount <= 0) return null
  return composite
})

const subBadgeTitle = computed(() => {
  const composite = subBadge.value
  if (composite === null) return undefined
  const samples = composite.busyChildTitleSamples.join('、')
  return composite.busyChildOverflowCount > 0
    ? `${samples}、另 ${composite.busyChildOverflowCount} 个`
    : samples
})

/**
 * T8：拓扑不完整且无任何 busy 徽标 → 独立「?」徽标（子任务列表不完整）。
 * rev-sgpt B1：effective self busy 在场（badge='busy'，含 composite 驱动）时排除。
 */
const showUnknownBadge = computed(
  () => props.topologyIncomplete === true && badge.value === null && subBadge.value === null,
)

function onClick(): void {
  emit('select', { id: props.session.id, directory: props.session.directory })
}

function requestAction(action: 'archive' | 'delete'): void {
  const payload = { session: props.session, returnFocusEl: menuButton.value }
  if (action === 'archive') emit('archive', payload)
  else emit('delete', payload)
}
</script>

<template>
  <div
    class="session-row"
    :class="{ 'session-row--selected': selected }"
  >
    <!-- 左栏改造需求 2：根会话行左侧色点/图标位置改为独立展开/收起 chevron 按钮
         （与 select 按钮 sibling，点击互不串扰）。 -->
    <button
      v-if="expandable"
      type="button"
      class="session-row__expand"
      :class="{ 'session-row__expand--descendant-selected': descendantSelected && !expanded }"
      data-testid="session-expand"
      :aria-expanded="expanded ? 'true' : 'false'"
      :aria-label="expanded ? '收起子会话' : '展开子会话'"
      :title="expanded ? '收起子会话' : '展开子会话'"
      @click="emit('toggleExpand')"
    >
      <IconExpandMore v-if="expanded" :size="18" />
      <IconChevronRight v-else :size="18" />
    </button>
    <button
      type="button"
      class="session-row__select"
      data-testid="session-select"
      :aria-pressed="selected ? 'true' : 'false'"
      @click="onClick"
    >
      <!-- Wave 3 F4：前缀 Material `chat`，沿用目录色 tint（原 10px 色点升级）。
           expandable 行此前缀让位给 chevron，避免双图标。 -->
      <IconChat v-if="!expandable" class="session-row__glyph" :size="18" :style="{ color }" />
      <span class="session-row__text">
        <span class="session-row__title">{{ title }}</span>
        <!-- 左栏改造 ②：项目名（目录名）左侧的主题色圆点（同 key 恒同色）。 -->
        <span class="session-row__subtitle">
          <span
            class="session-row__project-dot"
            :style="{ backgroundColor: projectDotColor }"
            aria-hidden="true"
            data-testid="session-project-dot"
          />
          <span class="session-row__subtitle-text">{{ subtitle }}</span>
        </span>
      </span>
      <span v-if="badge === 'pending'" class="session-row__badge" data-testid="badge-pending" title="有待处理项" aria-label="有待处理项">
        <IconHelpOutline :size="14" />
      </span>
      <span v-else-if="badge === 'retry'" class="session-row__badge session-row__badge--retry" data-testid="badge-retry">
        <IconErrorOutline :size="14" aria-hidden="true" />重试中
      </span>
      <span v-else-if="badge === 'busy'" class="session-row__badge" data-testid="badge-busy">
        <span class="spinner" title="忙碌中" aria-label="忙碌中" />
      </span>
      <span
        v-else-if="subBadge !== null"
        class="session-row__badge badge--sub"
        data-testid="badge-sub"
        :title="subBadgeTitle"
        >子任务 {{ subBadge.busyChildCount }}</span
      >
      <span
        v-else-if="showUnknownBadge"
        class="session-row__badge badge--sub"
        data-testid="badge-unknown"
        title="子任务列表不完整"
        aria-label="子任务列表不完整"
        >?</span
      >
      <span v-if="busy" class="spinner" data-testid="session-operation-spinner" title="操作中" aria-label="操作中" />
    </button>
    <button
      ref="menuButton"
      type="button"
      class="session-row__menu"
      data-testid="session-menu-trigger"
      aria-label="会话操作"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      :disabled="busy"
      @click.stop="menuOpen = !menuOpen"
    >
      <!-- Wave 3 F4：Material `more_vert`。 -->
      <IconMoreVert :size="18" />
    </button>
    <SessionActionMenu
      :open="menuOpen"
      :anchor="menuButton"
      :session="session"
      :disabled="busy"
      :composite="composite"
      @close="menuOpen = false"
      @action="requestAction($event)"
      @rename="emit('rename', $event)"
      @force-abort="emit('forceAbort', $event)"
    />
  </div>
</template>

<style scoped>
.session-row {
  display: flex;
  align-items: center;
  width: 100%;
  height: 48px;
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

.session-row__expand {
  flex: none;
  align-self: stretch;
  width: 28px;
  min-height: 36px;
  margin-left: 2px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  color: var(--on-surface-variant);
}

.session-row__expand:hover,
.session-row__expand:focus-visible {
  background: var(--surface-c);
  outline: none;
}

.session-row__expand--descendant-selected {
  background: var(--secondary-container);
  color: var(--on-secondary-container);
  border-radius: var(--r-md);
}

.session-row__select {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  min-height: 36px;
  height: 100%;
  flex: 1;
  padding: var(--sp-2) 4px var(--sp-2) var(--sp-3);
  text-align: left;
}

.session-row__menu {
  flex: none;
  width: 34px;
  height: 34px;
  margin-right: 4px;
  border-radius: 8px;
  color: var(--on-surface-variant);
  font-size: 18px;
  line-height: 1;
}

.session-row__menu:hover,
.session-row__menu:focus-visible {
  background: var(--surface-c);
  outline: none;
}

.session-row__menu:disabled { opacity: 0.45; }

.session-row__glyph {
  flex: none;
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
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 左栏改造 ②：8px 圆形项目主题点（flex:none 保证省略号只作用于文本）。 */
.session-row__project-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.session-row__subtitle-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}

.session-row__badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}

/* T8（ux-batch-d #6）：子任务/拓扑「?」次要徽标——弱化色（区别于主徽标）。 */
.badge--sub {
  color: var(--on-surface-variant);
}
</style>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SessionSkeletonV4 } from '../../api/contracts'
import type { SessionListStatus } from '../../features/sessions/sessionIndexStore'
import type { CompositeStatus } from '../../features/sessions/sessionIndexStore'
import { directoryColor, paletteForegroundColor } from '../../composables/useDirectoryColor'
import { dirBasename } from '../../utils/path'
import { formatCompactRelative, toTs } from '../../utils/time'
import { useNowTick } from '../../composables/useNowTick'
import SessionActionMenu from './SessionActionMenu.vue'
import SyncedSpinner from './SyncedSpinner.vue'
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
 * 副标题；非 busy 时待处理 > retry，busy 时 retry > busy spinner > 待处理；
 * 选中态 secondaryContainer 圆角 8px。
 */
const props = defineProps<{
  session: SessionSkeletonV4
  /** 目录级最新活动（activityByKey），缺省回退 session.time.updated。 */
  activity?: number | null
  /** sessions/status 轮询结果（busy/idle/retry）。 */
  status?: SessionListStatus | null
  /** 该 sid 有待处理 question/permission 卡片（由 state pending 聚合提供）。 */
  hasPending?: boolean
  selected?: boolean
  /** 旧兼容输入：会话运行状态不得驱动行操作 spinner。 */
  busy?: boolean | undefined
  /** 归档/删除等行操作正在执行；只禁用动作菜单，仍允许切换会话。 */
  actionPending?: boolean | undefined
  /** 窄屏抽屉关闭时收起 Teleport 菜单。 */
  drawerOpen?: boolean | undefined
  /** 左栏改造需求 2：根会话行左侧图标换成展开/收起子会话的 chevron。 */
  expandable?: boolean
  /** 子会话清单当前展开态（状态由父层持有——展开记忆不在本组件）。 */
  expanded?: boolean
  /** 需求⑦：该行有子会话被选中（仅影响未展开时三角高亮，行本身不高亮）。 */
  descendantSelected?: boolean
  /** T8（ux-batch-d #6）：composite busy 状态（自身或子树 busy）。 */
  composite?: CompositeStatus | undefined
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
  /** 目录模式（已关联项目展开的子会话行）：副标题隐藏目录名与 hash 色点，
   *  只留相对时间——项目名/色点语境已由所属项目行提供。 */
  hideDirectoryMeta?: boolean
  /** 紧凑目录子行：无会话图标与副标题，标题/活动时间同列呈现。 */
  compact?: boolean
}>()

const emit = defineEmits<{
  /** 选中事件必须携带 directory（用于中栏资源目录绑定）。 */
  select: [payload: { id: string; directory: string }]
  /** 点击展开/收起 chevron（行本体点击仍只 select，不触发展开）。 */
  toggleExpand: []
  archive: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  delete: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  rename: [payload: { session: SessionSkeletonV4; returnFocusEl: HTMLElement | null }]
  forceAbort: [payload: { rootId: string; directory: string }]
}>()

const menuOpen = ref(false)
const menuButton = ref<HTMLButtonElement | null>(null)

watch(() => props.drawerOpen, (open) => {
  if (open === false) menuOpen.value = false
})

const nowTick = useNowTick()

const title = computed(() => {
  const t = props.session.title?.trim()
  return t && t.length > 0 ? t : props.session.id.slice(0, 8)
})

const subtitle = computed(() => {
  // wire v4 time.updated 为 epoch ms 数字——裸 Date.parse(数字) → NaN → 误显
  // '-'；统一经 toTs 归一（number 直取 / ISO 与纯数字字符串走解析，缺失→null）。
  const ts = props.activity ?? toTs(props.session.time?.updated)
  const rel = formatCompactRelative(ts, nowTick.now)
  // 目录模式：项目行已提供目录语境，副标题只留相对时间。
  if (props.hideDirectoryMeta) return rel ?? ''
  const dir = dirBasename(props.session.directory)
  return rel ? `${dir} · ${rel}` : dir
})

const color = computed(() => directoryColor(props.session.directory))

const glyphStyle = computed(() => ({
  '--session-glyph': color.value,
  /* oracle 裁决 8：图标档 3.05，色相保留优先于陪绑文字档压暗 */
  '--session-glyph-light': paletteForegroundColor(color.value, 3.05),
}))

/** 项目 hash 色注入（始终生效）：选中高亮底 + busy/操作 spinner 顶色。
 *  目录缺省时不注入——选中回退 secondary-container，spinner 回退 primary。 */
const hashStyle = computed(() =>
  props.session.directory.trim() === ''
    ? undefined
    : {
        '--session-selected': `color-mix(in srgb, ${color.value} 18%, transparent)`,
        '--spin-tint': directoryColor(props.session.directory),
      },
)

/** 项目主题色点（目录名左侧 8px 圆点）：与 hash 色同源 directoryColor（16 色板），
 *  保证点色与消息色条/水印/选中高亮一致。 */
const projectDotColor = computed(() => directoryColor(props.session.directory))

const hasBusyBadge = computed(() => {
  // composite（T7 rollup 权威）在场时，自身或任一子树 busy 都复用主 busy 徽标；
  // 不可用（null/undefined）时回退 SSE status.type——两个状态源不叠加。
  if (props.composite !== undefined && props.composite !== null) {
    return props.composite.selfBusy || props.composite.busyChildCount > 0
  }
  return props.status?.type === 'busy'
})

const badge = computed<'pending' | 'retry' | 'busy' | null>(() => {
  // 正在运行时 spinner 是主状态：仅 retry 异常态可覆盖，pending/“未读”点被抑制。
  // 非运行态保留既有 pending > retry 优先级，避免改变待人工处理的提醒语义。
  if (hasBusyBadge.value) {
    return props.status?.type === 'retry' ? 'retry' : 'busy'
  }
  if (props.hasPending) return 'pending'
  if (props.status?.type === 'retry') return 'retry'
  return null
})

/** 子树忙碌沿用主徽标；样本仅作为无障碍提示，不增加次要视觉文案。 */
const busyBadgeLabel = computed(() => {
  if (badge.value !== 'busy') return '运行中'
  const composite = props.composite
  if (composite === undefined || composite.busyChildCount <= 0) return '运行中'
  const samples = composite.busyChildTitleSamples.join('、')
  const details = composite.busyChildOverflowCount > 0
    ? `${samples}${samples ? '、' : ''}另 ${composite.busyChildOverflowCount} 个`
    : samples
  return details ? `运行中：${details}` : '运行中'
})

/**
 * T8：拓扑不完整且无任何 busy 徽标 → 独立「?」徽标（子任务列表不完整）。
 * 主 busy 徽标在场（包含子树 busy）时排除。
 */
const showUnknownBadge = computed(
  () => props.topologyIncomplete === true && badge.value === null,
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
    :class="{ 'session-row--selected': selected, 'session-row--compact': compact }"
    :style="hashStyle"
  >
    <!-- 左栏改造需求 2：根会话行左侧色点/图标位置改为独立展开/收起 chevron 按钮
         （与 select 按钮 sibling，点击互不串扰）。 -->
    <button
      v-if="expandable"
      type="button"
      class="session-row__expand row-chevron"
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
      <IconChat v-if="!expandable && !compact" class="session-row__glyph" :size="18" :style="glyphStyle" />
      <span class="session-row__text">
        <span class="session-row__title-line">
          <span class="session-row__title truncate-single">{{ title }}</span>
        </span>
        <!-- 左栏改造 ②：项目名（目录名）左侧的主题色圆点（同 key 恒同色）。
             目录模式（hideDirectoryMeta）隐藏圆点——项目行已提供 hash 色。 -->
        <span v-if="!compact" class="session-row__subtitle truncate-single">
          <span
            v-if="!hideDirectoryMeta"
            class="session-row__project-dot"
            :style="{ backgroundColor: projectDotColor }"
            aria-hidden="true"
            data-testid="session-project-dot"
          />
          <span class="session-row__subtitle-text truncate-single">{{ subtitle }}</span>
        </span>
      </span>
      <!-- 紧凑目录子行把相对时间移至标题同列，与所属项目行的活动时间同轴。 -->
      <span v-if="compact && subtitle" class="session-row__activity">{{ subtitle }}</span>
      <span v-if="!compact && badge === 'pending'" class="session-row__badge" data-testid="badge-pending" title="有待处理项" aria-label="有待处理项">
        <IconHelpOutline :size="14" />
      </span>
      <span v-else-if="!compact && badge === 'retry'" class="session-row__badge session-row__badge--retry" data-testid="badge-retry">
        <IconErrorOutline :size="14" aria-hidden="true" />重试中
      </span>
      <span v-else-if="!compact && badge === 'busy'" class="session-row__badge" data-testid="badge-busy">
        <SyncedSpinner data-testid="badge-busy-spinner" :title="busyBadgeLabel" :aria-label="busyBadgeLabel" />
      </span>
      <span
        v-else-if="!compact && showUnknownBadge"
        class="session-row__badge session-row__badge--unknown"
        data-testid="badge-unknown"
        title="子任务列表不完整"
        aria-label="子任务列表不完整"
        >?</span
      >
      <SyncedSpinner v-if="!compact && actionPending" data-testid="session-operation-spinner" title="操作中" aria-label="操作中" />
    </button>
    <!-- 项目子会话的状态列与项目行的取消关联按钮同宽同位；常规行仍保持原有行内状态。 -->
    <div v-if="compact" class="session-row__status">
      <span v-if="badge === 'pending'" class="session-row__badge" data-testid="badge-pending" title="有待处理项" aria-label="有待处理项">
        <IconHelpOutline :size="14" />
      </span>
      <span v-else-if="badge === 'retry'" class="session-row__badge session-row__badge--retry" data-testid="badge-retry">
        <IconErrorOutline :size="14" aria-hidden="true" />重试中
      </span>
      <span v-else-if="badge === 'busy'" class="session-row__badge" data-testid="badge-busy">
        <SyncedSpinner data-testid="badge-busy-spinner" :title="busyBadgeLabel" :aria-label="busyBadgeLabel" />
      </span>
      <span
        v-else-if="showUnknownBadge"
        class="session-row__badge session-row__badge--unknown"
        data-testid="badge-unknown"
        title="子任务列表不完整"
        aria-label="子任务列表不完整"
        >?</span
      >
      <SyncedSpinner v-if="actionPending" data-testid="session-operation-spinner" title="操作中" aria-label="操作中" />
    </div>
    <button
      ref="menuButton"
      type="button"
      class="session-row__menu"
      data-testid="session-menu-trigger"
      aria-label="会话操作"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      :disabled="actionPending"
      @click.stop="menuOpen = !menuOpen"
    >
      <!-- Wave 3 F4：Material `more_vert`。 -->
      <IconMoreVert :size="18" />
    </button>
    <SessionActionMenu
      :open="menuOpen"
      :anchor="menuButton"
      :session="session"
      :disabled="actionPending"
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
  min-width: 0;
  height: 48px;
  border-radius: var(--r-md);
  text-align: left;
}

.session-row:hover {
  background: var(--surface-hover);
}

.session-row--selected,
.session-row--selected:hover {
  background: var(--session-selected, var(--secondary-container));
}

/* 项目展开内的子行压缩为单行，仍保留 36px 的可点击控制高度。 */
.session-row--compact {
  height: var(--control-height);
}

.session-row__expand {
  flex: none;
  align-self: stretch;
  width: 24px;
  min-height: var(--control-height);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-md);
  color: var(--on-surface-variant);
}

.session-row__expand:hover,
.session-row__expand:focus-visible {
  background: var(--surface-c);
  outline: none;
}

/* 选中行已以 secondary-container 表达焦点；展开按钮悬浮时保持这层背景，
 * focus 则用 ring 提供键盘可见性而不换底色。 */
.session-row--selected .session-row__expand:hover,
.session-row--selected .session-row__expand:focus-visible {
  background: transparent;
}

.session-row--selected .session-row__expand:focus-visible {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}

.session-row__expand--descendant-selected {
  background: var(--session-selected, var(--secondary-container));
  color: var(--on-secondary-container);
  border-radius: var(--r-md);
}

.session-row__expand--descendant-selected:hover,
.session-row__expand--descendant-selected:focus-visible {
  background: var(--session-selected, var(--secondary-container));
}

.session-row__select {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  min-height: var(--control-height);
  height: 100%;
  flex: 1 1 0;
  /* 左内边距 6px：标题文字左缘与已关联项目行名称对齐（chevron 24px + 6px ==
   * 色点行 12px padding + 10px dot + 8px gap），同时收敛三角与文字间隙。 */
  padding: var(--sp-2) var(--sp-1) var(--sp-2) var(--sp-2);
  text-align: left;
}

.session-row--compact .session-row__select {
  display: grid;
  grid-template-columns: minmax(0, 1fr) max-content;
  column-gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-1) var(--sp-1) var(--pane-project-title-offset);
}

.session-row__status {
  display: none;
}

.session-row--compact .session-row__status {
  flex: 0 0 var(--pane-row-menu-hit);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-1);
  width: var(--pane-row-menu-hit);
  height: var(--pane-row-menu-hit);
  min-width: 0;
}

.session-row__menu {
  flex: 0 0 var(--pane-row-menu-hit);
  width: var(--pane-row-menu-hit);
  height: var(--pane-row-menu-hit);
  margin-right: var(--sp-1);
  border-radius: var(--r-md);
  color: var(--on-surface-variant);
  font-size: var(--icon-sm);
  line-height: var(--lh-none);
}

.session-row--compact .session-row__menu {
  margin-left: var(--sp-1);
}

.session-row__menu:hover,
.session-row__menu:focus-visible {
  background: var(--surface-c);
  outline: none;
}

.session-row__menu:disabled { opacity: var(--opacity-disabled); }

.session-row__glyph {
  flex: none;
  color: var(--session-glyph);
}
/* 审计③：浅色下 11/16 色图标 <3:1 */
:global(:root[data-theme='light']) .session-row__glyph {
  color: var(--session-glyph-light, var(--session-glyph));
}
@media (prefers-color-scheme: light) {
  :global(:root:not([data-theme='dark'])) .session-row__glyph {
    color: var(--session-glyph-light, var(--session-glyph));
  }
}

.session-row__text {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  min-width: 0;
  flex: 1 1 0;
  overflow: hidden;
}

.session-row__title {
  display: block;
  min-width: 0;
  flex: 1 1 auto;
  max-width: 100%;
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
  color: var(--on-surface);
}

/* 项目内子会话降一档，保持 36px 单行的紧凑节奏。 */
.session-row--compact .session-row__title {
  font-size: var(--fs-small);
}

.session-row--selected .session-row__title {
  color: var(--on-secondary-container);
}

.session-row__title-line {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  min-width: 0;
}

.session-row__subtitle {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

/* 左栏改造 ②：8px 圆形项目主题点（flex:none 保证省略号只作用于文本）。 */
.session-row__project-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.session-row__subtitle-text {
  font-variant-numeric: tabular-nums;
}

.session-row__activity {
  flex: none;
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 仅把时间视觉推进 select 的既有右内边距，使其右缘落在共享动作列左缘。 */
.session-row--compact .session-row__activity {
  transform: translateX(var(--sp-1));
}

.session-row__badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}

.session-row--compact .session-row__badge--retry {
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
}

/* 拓扑「?」仅在没有忙碌信息时出现，使用弱化色。 */
.session-row__badge--unknown {
  color: var(--on-surface-variant);
}
</style>

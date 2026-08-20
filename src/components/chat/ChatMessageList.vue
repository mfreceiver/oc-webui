<script lang="ts">
/**
 * 中栏共享模型（redesign §3.3/§3.4）：MessageRow 由 ChatView 的 rows computed
 * 产出（自 MessageView 原样迁移 + clock/agent/model 附加字段），本文件导出供
 * ChatView / UserMessageRow / AssistantMessageRow 复用，避免三处重复定义。
 */
import type { InjectionKey } from 'vue'
import type { ExpandRef } from '../../api/protocol'
import type { RenderBlock } from '../../chat/blocks'

export interface MessageRow {
  key: string
  id: string | null
  role: string
  /** 相对时间（「3 分钟前」；无 → '—'）。 */
  time: string
  /** §3.3 footer 用 hh:mm（本地时）；time.updated 缺失/非法 → null。 */
  clock: string | null
  /** info.agent / info.providerID / info.modelID||info.model（开放字段防御性窄化）。 */
  agent: string | null
  providerID: string | null
  model: string | null
  /** assistant info.tokens 的显式窄类型投影；缺失或 total 非数值 → null。 */
  tokens: MessageTokenUsage | null
  blocks: RenderBlock[]
  expandRefs: ExpandRef[]
  /** T4 turn 边沿：assistant 消息的关闭时间（hh:mm）。仅 getClosedTurn 精确匹配时有值。 */
  turnEndedAt?: string
  /** T4 turn 边沿：assistant 消息的耗时毫秒。 */
  turnDurationMs?: number
}

export interface MessageTokenUsage {
  total: number
  input?: number
  output?: number
  reasoning?: number
  cache?: {
    read?: number
    write?: number
  }
}

/** Fold 视觉锚定上下文（ChatMessageList provide，AssistantMessageRow inject）。 */
export interface FoldAnchorContext {
  setFoldAnchor: (foldKey: string, element: unknown) => void
  handleFoldToggle: (foldKey: string) => void
}
export const FOLD_ANCHOR_KEY: InjectionKey<FoldAnchorContext> = Symbol('chat-fold-anchor')

/**
 * 框架注入通知展开态上下文（需求 1：折叠态外部持有——ChatMessageList 级
 * Record，key = 消息 id；UserMessageRow/FrameworkNoticeCard 消费）。不在消息
 * 数据上存 UI 态。
 */
export interface NoticeExpandContext {
  isNoticeExpanded: (messageId: string) => boolean
  toggleNotice: (messageId: string) => void
}
export const NOTICE_EXPAND_KEY: InjectionKey<NoticeExpandContext> =
  Symbol('chat-notice-expand')

/**
 * 卡片级展开态上下文（需求①）：思考卡/长正文卡的折叠-展开态在
 * ChatMessageList 级 Record 持有（key = blocks.ts cardKey，跨分页稳定），
 * 会话切换清空；AssistantMessageRow/UserMessageRow/PartCards inject 读写。
 * 消息级 isExpanded 机制已移除——展开粒度收敛到卡片。
 */
export interface CardExpandContext {
  isCardExpanded: (key: string) => boolean
  toggleCard: (key: string) => void
}
export const CARD_EXPAND_KEY: InjectionKey<CardExpandContext> =
  Symbol('chat-card-expand')

/** markdown 正文点击委托（file 链接拦截；ChatView provide，行/流式组件 inject）。 */
export const BODY_CLICK_KEY: InjectionKey<(event: MouseEvent) => void> =
  Symbol('chat-body-click')

export const TEXT_SUMMARY_LIMIT = 200

/** 骨架文本摘要截断 ~200 字（展开态由卡片级 toggle 控制，显示全文走调用方分支）。 */
export function summarize(text: string): string {
  return text.length <= TEXT_SUMMARY_LIMIT
    ? text
    : `${text.slice(0, TEXT_SUMMARY_LIMIT)}…`
}

/** ISO → 本地 hh:mm；缺失/非法 → null。 */
export function formatClock(iso?: string): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return null
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
</script>

<script setup lang="ts">
/**
 * 消息列表（redesign §3.3/§3.8 ChatMessageList）：
 *  - 升序消息（旧→新，新在底）；user → 右气泡（UserMessageRow），其余 → 全宽
 *    助手行（AssistantMessageRow）；
 *  - 滚动锚定（自 MessageView 原样迁移）：atBottom 阈值 80px、锁底跟滚、
 *    fold 手动 toggle 视觉锚定（scrollTop += delta，双 rAF 代次守卫）；
 *  - §3.8 自动分页：scrollTop < 200px 触发 loadMore，prepend 后
 *    scrollTop += scrollHeight 差值锚定（不跳位）；
 *  - 跳底 FAB 40px（解锁且有消息时出现）；
 *  - 底部 live 流式区块（StreamingText）+ 截断提示 + 重连/恢复横幅。
 */
import {
  computed,
  nextTick,
  onMounted,
  onScopeDispose,
  provide,
  ref,
  watch,
} from 'vue'
import type {
  ExpandFragmentResponse,
} from '../../api/protocol'
import {
  isFoldExpanded,
  resetFoldState,
  toggleFold,
} from '../../chat/blocks'
import UserMessageRow from './UserMessageRow.vue'
import AssistantMessageRow from './AssistantMessageRow.vue'
import StreamingText from './StreamingText.vue'
import { IconCloudOff, IconKeyboardArrowDown, IconSync } from './icons'

const props = defineProps<{
  rows: MessageRow[]
  sessionId: string
  directory: string
  /** 流式形态（token 在追踪且交接未成立）——PartCards/ExpandCard 禁用态。 */
  tokenStreaming: boolean
  hasMore: boolean
  loadingMore: boolean
  refreshing: boolean
  recovering: boolean
  /** 恢复失败横幅（列表非空）。 */
  bannerRecoveryError: string | null
  /** 普通刷新/翻页失败横幅（列表非空）。 */
  bannerError: string | null
  /** token 流断开（generation 未终态）。 */
  streamReconnecting: boolean
  /** live 区块可见（token 流式中且交接未成立）。 */
  showLive: boolean
  /** 节流后的 live 展示文本（useStreamPacer.displayText）。 */
  liveText: string
  /** generation 已进入 session_idle 终态，StreamingText 才切换 Markdown。 */
  liveDone: boolean
  liveTruncated: boolean
}>()

const emit = defineEmits<{
  loadMore: []
  retryRecovery: []
  retryRefresh: []
  expanded: [ref: ExpandRef, response: ExpandFragmentResponse]
  /** 需求 2：SubAgentCard 点击导航（转发到 ChatView，携当前会话 directory）。 */
  selectSubagent: [sessionId: string]
}>()

/* --------------------------------------------------------------------------
 * 框架注入通知展开态（需求 1）：本组件级持有（Record，key = 消息 id），
 * 行组件经 NOTICE_EXPAND_KEY inject 读写——与 Fold 展开记忆同模式。
 * ------------------------------------------------------------------------ */
const noticeExpanded = ref<Record<string, boolean>>({})

function isNoticeExpanded(messageId: string): boolean {
  return noticeExpanded.value[messageId] === true
}

function toggleNotice(messageId: string): void {
  noticeExpanded.value = {
    ...noticeExpanded.value,
    [messageId]: !noticeExpanded.value[messageId],
  }
}

provide(NOTICE_EXPAND_KEY, { isNoticeExpanded, toggleNotice })

/* --------------------------------------------------------------------------
 * 卡片级展开态（需求①）：本组件级持有（Record，key = blocks.ts cardKey），
 * 思考卡（PartCards THINKING）与长正文卡（行组件）经 CARD_EXPAND_KEY
 * inject 读写——与框架通知展开态同模式；会话切换清空。
 * ------------------------------------------------------------------------ */
const cardExpanded = ref<Record<string, boolean>>({})

function isCardExpanded(key: string): boolean {
  return cardExpanded.value[key] === true
}

function toggleCard(key: string): void {
  cardExpanded.value = {
    ...cardExpanded.value,
    [key]: !cardExpanded.value[key],
  }
}

provide(CARD_EXPAND_KEY, { isCardExpanded, toggleCard })

/* --------------------------------------------------------------------------
 * 滚动锚定（自 MessageView 原样迁移；容器从 .message-view__scroll 挪进本组件）
 * ------------------------------------------------------------------------ */
const AT_BOTTOM_THRESHOLD = 80
/** §3.8：接近顶部自动加载更早消息的触发距离。 */
const LOAD_MORE_THRESHOLD = 200
const scrollEl = ref<HTMLElement | null>(null)
const atBottom = ref(true)
const foldAnchors = new Map<string, HTMLElement>()
let foldToggleGeneration = 0
let pendingFoldRaf: number | null = null

function setFoldAnchor(foldKey: string, element: unknown): void {
  const candidate = element instanceof HTMLElement
    ? element
    : (element as { $el?: unknown } | null)?.$el
  if (candidate instanceof HTMLElement) foldAnchors.set(foldKey, candidate)
  else foldAnchors.delete(foldKey)
}

function cancelFoldAnchorCompensation(): void {
  if (pendingFoldRaf !== null) {
    cancelAnimationFrame(pendingFoldRaf)
    pendingFoldRaf = null
  }
}

/** plan §2.1：仅手动 toggle 做视觉锚定，自动展开和锁底交给跟底逻辑。 */
function handleFoldToggle(foldKey: string): void {
  cancelFoldAnchorCompensation()
  const generation = ++foldToggleGeneration
  const anchor = foldAnchors.get(foldKey)
  const scroll = scrollEl.value
  const locked = atBottom.value
  const beforeTop = anchor?.getBoundingClientRect().top

  toggleFold(foldKey)
  if (locked || anchor === undefined || scroll === null || beforeTop === undefined) return

  void nextTick().then(() => {
    if (generation !== foldToggleGeneration) return
    pendingFoldRaf = requestAnimationFrame(() => {
      if (generation !== foldToggleGeneration) return
      pendingFoldRaf = requestAnimationFrame(() => {
        pendingFoldRaf = null
        if (generation !== foldToggleGeneration) return
        scroll.scrollTop += anchor.getBoundingClientRect().top - beforeTop
      })
    })
  })
}

provide(FOLD_ANCHOR_KEY, { setFoldAnchor, handleFoldToggle })

function updateAtBottom(): void {
  const el = scrollEl.value
  if (el === null) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_THRESHOLD
}

function scrollToBottom(): void {
  const el = scrollEl.value
  if (el === null) return
  el.scrollTop = el.scrollHeight
}

/** §3.8：prepend 锚定——触发 loadMore 前记录 scrollHeight，prepend 落地后补偿。 */
let prependAnchor: number | null = null

function maybeLoadMore(): void {
  const el = scrollEl.value
  if (el === null || el.scrollTop >= LOAD_MORE_THRESHOLD) return
  if (!props.hasMore || props.loadingMore || props.refreshing || props.recovering) return
  prependAnchor = el.scrollHeight
  emit('loadMore')
}

function onScroll(): void {
  updateAtBottom()
  maybeLoadMore()
}

/** 解锁且有消息时悬浮「回到底部」。 */
const showJumpToBottom = computed(() => !atBottom.value && props.rows.length > 0)

function jumpToBottom(): void {
  atBottom.value = true
  scrollToBottom()
}

// 新内容（新消息/深页计数变化/live 流文本增长）且锁底 → 下一帧滚底；
// 回调内复查 atBottom（执行时用户可能已上滚解锁）。prepend 分页在本 watcher
// 里做 scrollTop 差值补偿（新行在顶部时 atBottom 通常为 false，不冲突）。
watch(
  [() => props.rows.length, () => props.liveText],
  ([rowsLen], [prevRowsLen]) => {
    if (prependAnchor !== null) {
      const anchor = prependAnchor
      prependAnchor = null
      if (rowsLen > prevRowsLen) {
        void nextTick().then(() => {
          const el = scrollEl.value
          if (el !== null) el.scrollTop += el.scrollHeight - anchor
        })
      }
      return
    }
    if (!atBottom.value) return
    void nextTick().then(() => {
      if (atBottom.value) scrollToBottom()
    })
  },
)

// 切会话/重新进入：重置锁底与折叠态（fold 展开记忆键跨分页稳定，但会话边界清零）。
watch(
  () => props.sessionId,
  () => {
    cancelFoldAnchorCompensation()
    foldToggleGeneration += 1
    resetFoldState()
    noticeExpanded.value = {}
    cardExpanded.value = {}
    atBottom.value = true
    prependAnchor = null
    pendingSessionJump = true
  },
)

/**
 * 会话切换强制跳底：sessionId 变化置位，待新会话消息落地（rows 非空）后复用
 * jumpToBottom（跳底 FAB 同源）强制锁底——用户在旧会话的上滚解锁不再残留。
 * 与「加载更早」前插补偿正交：不触碰 prependAnchor，prepend 期间的锚定仍由
 * rows watcher 的差值补偿负责；本标志仅在会话边界置位并消费一次。
 * 另：会话切换会经 ChatView 的 initialLoading v-if 卸载/重挂本组件——重挂时
 * rows 已就位但无变化边沿，onMounted 直接跳底补齐该路径。
 */
let pendingSessionJump = false

onMounted(() => {
  if (props.rows.length > 0) void nextTick().then(jumpToBottom)
})

watch(
  [() => props.sessionId, () => props.rows.length > 0] as const,
  ([sessionId], [previousSessionId]) => {
    if (sessionId !== previousSessionId) pendingSessionJump = true
    if (!pendingSessionJump || props.rows.length === 0) return
    pendingSessionJump = false
    void nextTick().then(() => {
      if (props.sessionId === sessionId && props.rows.length > 0) jumpToBottom()
    })
  },
)

onScopeDispose(() => {
  cancelFoldAnchorCompensation()
  foldToggleGeneration += 1
  foldAnchors.clear()
})

/** Fold 高度变化签名（自动展开带来的布局变化也要跟底）。 */
const expandedFoldSignature = computed(() => props.rows
  .flatMap((row) => row.blocks
    .filter((block) => block.kind === 'fold')
    .map((block) => `${block.foldKey}:${block.hasRunning ? 'running' : 'idle'}:${isFoldExpanded(block.foldKey) ? 'open' : 'closed'}`))
  .join('|'))

watch(expandedFoldSignature, (next, previous) => {
  if (next === previous || !atBottom.value) return
  void nextTick().then(() => {
    if (atBottom.value) scrollToBottom()
  })
})

/** 通知卡/思考卡/长正文卡展开同样改变布局高度：锁底时跟底（与 fold 签名同策略）。 */
watch(
  () =>
    [
      ...Object.keys(noticeExpanded.value).filter((key) => noticeExpanded.value[key]),
      ...Object.keys(cardExpanded.value).filter((key) => cardExpanded.value[key]),
    ].join('|'),
  (next, previous) => {
    if (next === previous || !atBottom.value) return
    void nextTick().then(() => {
      if (atBottom.value) scrollToBottom()
    })
  },
)
</script>

<template>
  <div ref="scrollEl" class="chat-list" data-testid="message-scroll" @scroll="onScroll">
    <!-- 恢复指示与列表并存；挂起恢复常显强制重试出口。 -->
    <p v-if="recovering" class="chat-list__recovering" data-testid="message-recovering">
      <!-- Wave 3 F4：Material `sync` / `cloud_off` 横幅前缀。 -->
      <IconSync :size="14" />重连恢复中…（正在同步最新会话数据）
      <button type="button" data-testid="message-force-retry" @click="emit('retryRecovery')">
        强制重试
      </button>
    </p>
    <p v-if="loadingMore" class="chat-list__loading-more" data-testid="message-loading-more">
      加载更早消息…
    </p>
    <p v-if="bannerRecoveryError" class="chat-list__banner" data-testid="message-recovery-error">
      <IconCloudOff :size="14" />{{ bannerRecoveryError }}
      <button type="button" data-testid="message-recovery-retry" @click="emit('retryRecovery')">
        重试（重新同步）
      </button>
    </p>
    <p v-if="bannerError" class="chat-list__banner" data-testid="message-banner-error">
      {{ bannerError }}
      <button type="button" data-testid="message-banner-retry" @click="emit('retryRefresh')">重试</button>
    </p>
    <template v-if="rows.length > 0">
      <component
        :is="row.role === 'user' ? UserMessageRow : AssistantMessageRow"
        v-for="row in rows"
        :key="row.key"
        :row="row"
        :session-id="sessionId"
        :directory="directory"
        :token-streaming="tokenStreaming"
        @expanded="(ref, response) => emit('expanded', ref, response)"
        @select-subagent="(sessionId: string) => emit('selectSubagent', sessionId)"
      />
    </template>
    <p v-else-if="!recovering" class="chat-list__empty" data-testid="message-empty">暂无消息</p>
    <p
      v-if="streamReconnecting"
      class="chat-list__reconnect"
      data-testid="message-stream-reconnect"
      role="status"
    >
      流式连接中断，重连中…
    </p>
    <!-- live 流式区块（新消息在底部）：助手视觉（左装饰条）+ StreamingText。 -->
    <div v-if="showLive" class="chat-list__live" data-testid="message-live">
      <div class="chat-list__live-hint" data-testid="message-live-hint">
        <span class="spinner" aria-hidden="true"></span>
        生成中…
      </div>
      <StreamingText :text="liveText" :done="liveDone" />
      <p v-if="liveTruncated" class="chat-list__truncated" data-testid="message-live-truncated">
        实时预览已截断，最终内容将在权威消息落地后显示。
      </p>
    </div>
    <!-- 跳底 FAB（§3.8：40px，解锁且有消息时出现）。 -->
    <button
      v-if="showJumpToBottom"
      type="button"
      class="chat-list__fab"
      data-testid="message-jump"
      aria-label="回到底部"
      @click="jumpToBottom"
    >
      <IconKeyboardArrowDown :size="18" />
    </button>
  </div>
</template>

<style scoped>
.chat-list {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}

.chat-list__recovering {
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
}

.chat-list__recovering button,
.chat-list__banner button {
  margin-left: var(--sp-2);
  padding: 2px var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface);
}

.chat-list__loading-more {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: center;
}

.chat-list__banner {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-error-container);
  background: var(--error-container);
  border-radius: var(--r-md);
}

.chat-list__empty {
  padding: var(--sp-8) 0;
  text-align: center;
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}

.chat-list__reconnect {
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
}

/* live 区块：助手视觉（§3.3 左 4px primary 装饰竖条）。 */
.chat-list__live {
  padding-left: var(--sp-3);
  border-left: 4px solid var(--primary);
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

.chat-list__live-hint {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}

.chat-list__truncated {
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
}

/* 跳底 FAB（§3.8：40px，sticky 右下）。 */
.chat-list__fab {
  position: sticky;
  bottom: var(--sp-3);
  align-self: flex-end;
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-pill);
  background: var(--surface);
  color: var(--on-surface-variant);
  border: 1px solid var(--outline-variant);
  box-shadow: var(--elev-1);
}

.chat-list__fab:hover {
  color: var(--on-surface);
  background: var(--surface-c);
}
</style>

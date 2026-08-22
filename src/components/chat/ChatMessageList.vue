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
  /** 相对时间（「3 分钟前」；无 → '-'）。 */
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
 *    展开态手动 toggle 视觉锚定（scrollTop += delta，双 rAF 代次守卫）；
 *  - §3.8 自动分页：scrollTop < 200px 触发 loadMore，prepend 后
 *    scrollTop += scrollHeight 差值锚定（不跳位）；
 *  - 跳底 FAB 40px（解锁且有消息时出现）；
 *  - 底部 live 流式区块（StreamingText）+ 截断提示 + 重连/恢复横幅。
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
} from 'vue'
import type {
  ExpandFragmentResponse,
} from '../../api/protocol'
import UserMessageRow from './UserMessageRow.vue'
import AssistantMessageRow from './AssistantMessageRow.vue'
import StreamingText from './StreamingText.vue'
import { IconCloudOff, IconKeyboardArrowDown, IconSync } from './icons'

const props = withDefaults(defineProps<{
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
  /** F-021：服务端不支持 token 流重放（sseReplay=false）——断线期间增量
   *  不可续传的确定性降级提示（流式期间常显）。 */
  replayDegraded: boolean
  /** live 区块可见（token 流式中且交接未成立）。 */
  showLive: boolean
  /** 节流后的 live 展示文本（useStreamPacer.displayText）。 */
  liveText: string
  /** generation 已进入 session_idle 终态，StreamingText 才切换 Markdown。 */
  liveDone: boolean
  liveTruncated: boolean
  /** Q2（question-sync）：断流冻结区块可见（live 空、frozen 快照在、权威
   *  列表未含冻结消息——复用 live 行形态保底展示）。 */
  showFrozen?: boolean
  /** Q2：冻结快照文本（静态展示，StreamingText 以 done 态渲染）。 */
  frozenText?: string
  /** T10（ux-batch-d #13）：busy/流式门——撤回/分支钮禁用（缺省 false）。 */
  actionsDisabled?: boolean
  /** T10（ux-batch-d #13）：分支许可（subagent 会话 false；缺省 true）。 */
  canFork?: boolean
}>(), {
  showFrozen: false,
  frozenText: '',
  actionsDisabled: false,
  canFork: true,
})

const emit = defineEmits<{
  loadMore: []
  retryRecovery: []
  retryRefresh: []
  expanded: [ref: ExpandRef, response: ExpandFragmentResponse]
  /** 需求 2：SubAgentCard 点击导航（转发到 ChatView，携当前会话 directory）。 */
  selectSubagent: [sessionId: string]
  /** T10（#13）：撤回/分支事件同名转发（ChatView 编排）。 */
  revert: [messageID: string]
  fork: [messageID: string]
}>()

/* --------------------------------------------------------------------------
 * 框架注入通知展开态（需求 1）：本组件级持有（Record，key = 消息 id），
 * 行组件经 NOTICE_EXPAND_KEY inject 读写——与卡片展开记忆同模式。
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
const isScrolling = ref(false)
let scrollEndTimer: ReturnType<typeof setTimeout> | null = null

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
  isScrolling.value = true
  if (scrollEndTimer !== null) clearTimeout(scrollEndTimer)
  scrollEndTimer = setTimeout(() => {
    isScrolling.value = false
    scrollEndTimer = null
  }, 800)
  // 跳底 FAB：滚动期间即时出现并点亮；停止 1s 后开始渐隐（独立于滚动条 800ms 阈值）。
  fabVisible.value = true
  fabLive.value = true
  if (fabFadeTimer !== null) clearTimeout(fabFadeTimer)
  fabFadeTimer = setTimeout(() => {
    fabLive.value = false
    if (fabRemoveTimer !== null) clearTimeout(fabRemoveTimer)
    // 渐隐 300ms 过渡结束后再移除元素（可聚焦性/布局）。
    fabRemoveTimer = setTimeout(() => {
      fabVisible.value = false
      fabRemoveTimer = null
    }, 300)
    fabFadeTimer = null
  }, 1000)
  updateAtBottom()
  if (!atBottom.value && props.rows.length > 0) fabVisible.value = true
  maybeLoadMore()
}

onBeforeUnmount(() => {
  if (scrollEndTimer !== null) clearTimeout(scrollEndTimer)
  if (fabFadeTimer !== null) clearTimeout(fabFadeTimer)
  if (fabRemoveTimer !== null) clearTimeout(fabRemoveTimer)
})

/** 跳底 FAB 可见性状态机：滚动中即时出现（fabLive），停止 1s 渐隐 300ms 后移除。 */
const fabLive = ref(false)
const fabVisible = ref(false)
let fabFadeTimer: ReturnType<typeof setTimeout> | null = null
let fabRemoveTimer: ReturnType<typeof setTimeout> | null = null

/** 解锁且有消息时悬浮「回到底部」（渲染前提；显隐节奏由 fabLive/fabVisible 控制）。 */
const showJumpToBottom = computed(() => !atBottom.value && props.rows.length > 0)

watch(showJumpToBottom, (visible) => {
  if (!visible) {
    fabLive.value = false
    fabVisible.value = false
    if (fabFadeTimer !== null) clearTimeout(fabFadeTimer)
    if (fabRemoveTimer !== null) clearTimeout(fabRemoveTimer)
  } else {
    fabVisible.value = true
  }
})

function jumpToBottom(): void {
  atBottom.value = true
  fabLive.value = false
  fabVisible.value = false
  if (fabFadeTimer !== null) clearTimeout(fabFadeTimer)
  if (fabRemoveTimer !== null) clearTimeout(fabRemoveTimer)
  scrollToBottom()
}

/**
 * 强制置底（跨车道契约：Lane A ChatView 发送后经 ref 调用）。
 * 与 jumpToBottom 的差异：不动 FAB 显隐状态机（发送场景 FAB 通常本就隐藏），
 * 语义就是「用户刚发出消息 → 锁底 + 下一帧滚底」。
 */
function forceScrollToBottom(): void {
  atBottom.value = true
  void nextTick().then(() => scrollToBottom())
}

defineExpose({ forceScrollToBottom })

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

// 切会话/重新进入：重置锁底、展开态、卡片级展开。
watch(
  () => props.sessionId,
  () => {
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
  if (props.rows.length > 0) {
    void nextTick().then(() => {
      if (atBottom.value) jumpToBottom()
    })
  }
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

/** 通知卡/思考卡/长正文卡展开改变布局高度：锁底时跟底。 */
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
  <div ref="scrollEl" class="chat-list" :class="{ 'is-scrolling': isScrolling }" data-testid="message-scroll" @scroll="onScroll">
    <!-- 恢复指示与列表并存；挂起恢复常显强制重试出口。 -->
    <p v-if="recovering" class="chat-list__recovering" data-testid="message-recovering">
      <!-- Wave 3 F4：Material `sync` / `cloud_off` 横幅前缀。 -->
      <IconSync :size="14" />重连恢复中…（正在同步最新会话数据）
      <button type="button" class="btn-mini" data-testid="message-force-retry" @click="emit('retryRecovery')">
        强制重试
      </button>
    </p>
    <p v-if="loadingMore" class="chat-list__loading-more" data-testid="message-loading-more">
      加载更早消息…
    </p>
    <p v-if="bannerRecoveryError" class="chat-list__banner banner-error" data-testid="message-recovery-error">
      <IconCloudOff :size="14" />{{ bannerRecoveryError }}
      <button type="button" class="btn-mini" data-testid="message-recovery-retry" @click="emit('retryRecovery')">
        重试（重新同步）
      </button>
    </p>
    <p v-if="bannerError" class="chat-list__banner banner-error" data-testid="message-banner-error">
      {{ bannerError }}
      <button type="button" class="btn-mini" data-testid="message-banner-retry" @click="emit('retryRefresh')">重试</button>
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
        v-bind="row.role === 'user'
          ? { disabled: actionsDisabled, canFork, onRevert: (mid: string) => emit('revert', mid), onFork: (mid: string) => emit('fork', mid) }
          : {}"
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
    <!-- F-021：sseReplay=false 用户可见降级状态（协商层 sseReplayEnabled 记录；
         无主观关闭分支——唯一关闭途径是能力探测结果本身）。 -->
    <p
      v-if="replayDegraded && tokenStreaming"
      class="chat-list__replay-degraded"
      data-testid="message-replay-degraded"
    >
      当前服务不支持流式断点续传，连接中断期间的内容将在恢复后整体同步。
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
    <!-- Q2（question-sync）：断流冻结保底区块——live 已清（resync/memory-limit
         冻结快照）且权威列表未含冻结消息时，复用 live 行形态展示冻结文本，
         弱提示「正在恢复流…」；权威落地/流重建后由父层清冻自然消失。 -->
    <div
      v-if="showFrozen"
      class="chat-list__live chat-list__live--frozen"
      data-testid="message-frozen"
    >
      <div class="chat-list__live-hint" data-testid="message-frozen-hint">
        <span class="spinner" aria-hidden="true"></span>
        正在恢复流…
      </div>
      <StreamingText :text="frozenText" :done="true" />
    </div>
    <!-- 跳底 FAB：64×64 圆角等边矩形，水平居中；滚动中出现，停止 1s 后渐隐 300ms。 -->
    <button
      v-if="showJumpToBottom && fabVisible"
      type="button"
      class="chat-list__fab"
      :class="{ 'is-live': fabLive }"
      data-testid="message-jump"
      aria-label="回到底部"
      @click="jumpToBottom"
    >
      <IconKeyboardArrowDown :size="32" />
    </button>
  </div>
</template>

<style scoped>
.chat-list {
  position: relative;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  box-sizing: border-box;
  padding: var(--sp-3) var(--chat-inline-gutter) var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}

/* Firefox 降级（无 ::-webkit-scrollbar）：细滚动条常驻可接受。
   注意：基础块不能设 scrollbar-width/scrollbar-color——Chromium 121+ 一旦
   设置标准滚动条属性就会整体忽略下方 ::-webkit-scrollbar 定制，导致
   透明 thumb 失效、滚动条常驻不隐藏。 */
@supports not selector(::-webkit-scrollbar) {
  .chat-list {
    scrollbar-width: thin;
  }
}

/* Chromium/WebKit：默认透明；停止滚动后背景色和透明度同时淡出，避免部分
   实现忽略伪元素 opacity 时滚动条常驻。 */
.chat-list::-webkit-scrollbar { width: 6px; }
.chat-list::-webkit-scrollbar-track { background: transparent; }
.chat-list::-webkit-scrollbar-thumb {
  background-color: transparent;
  border-radius: var(--r-pill);
  opacity: 0;
  transition: background-color var(--dur-mid) ease-out, opacity var(--dur-mid) ease-out;
}
.chat-list.is-scrolling::-webkit-scrollbar-thumb {
  background-color: color-mix(in srgb, var(--on-surface-variant) 48%, transparent);
  opacity: 1;
}

.chat-list__recovering {
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
}

/* 按钮三态与错误横幅容器由全局 .btn-mini / .banner-error 提供（R6.1）。 */

.chat-list__loading-more {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: center;
}

/* 空态与聊天区正文同级排版（fs-body / fw-regular，色保持 on-surface-variant
 * 弱化语义）——不再使用标题级大字号，与页面其他提示文本风格一致。 */
.chat-list__empty {
  padding: var(--sp-8) 0;
  text-align: center;
  color: var(--on-surface-variant);
  font-size: var(--fs-body);
  font-weight: var(--fw-regular);
}

.chat-list__reconnect {
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
}

/* F-021：sseReplay 降级提示（弱化常显，非告警级）。 */
.chat-list__replay-degraded {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

/* live 区块：助手视觉（§3.3 左 2px primary 装饰竖条，#2 视觉减重）。 */
.chat-list__live {
  padding-left: var(--sp-3);
  border-left: 2px solid var(--primary);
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

/* 跳底 FAB：64×64 圆角等边矩形，水平居中，底部偏上；opacity 渐隐。 */
.chat-list__fab {
  position: sticky;
  bottom: calc(var(--sp-4) * 3);
  align-self: center;
  width: 64px;
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-xl);
  background: var(--surface);
  color: var(--on-surface-variant);
  border: 1px solid var(--outline-variant);
  box-shadow: var(--elev-1);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--dur-slow) ease-out;
}

.chat-list__fab.is-live {
  opacity: 1;
  pointer-events: auto;
}

.chat-list__fab:hover {
  color: var(--on-surface);
  background: var(--surface-c);
}
</style>

<script setup lang="ts">
/**
 * 用户消息行（redesign §3.3）：右侧气泡（primaryContainer、圆角 12px 右上角
 * 4px、max-width 66%）；正文纯文本（{{ }} 插值天然转义）；
 * footer 右对齐 `agent·model hh:mm`（缺失项省略，分隔 · 连接）。
 */
import { computed, inject } from 'vue'
import type {
  ExpandFragmentResponse,
  ExpandRef,
} from '../../api/protocol'
import ExpandCard from '../ExpandCard.vue'
import FrameworkNoticeCard from './FrameworkNoticeCard.vue'
import { IconCallSplit, IconUndo } from './icons'
import {
  BODY_CLICK_KEY,
  CARD_EXPAND_KEY,
  NOTICE_EXPAND_KEY,
  summarize,
  TEXT_SUMMARY_LIMIT,
  type MessageRow,
} from './ChatMessageList.vue'
import { directoryColor } from '../../composables/useDirectoryColor'

const props = withDefaults(
  defineProps<{
    row: MessageRow
    sessionId: string
    directory: string
    /** 流式形态——ExpandCard 展开禁用。 */
    tokenStreaming: boolean
    /** T10（ux-batch-d #13）：busy/流式门——撤回与分支钮禁用（缺省 false）。 */
    disabled?: boolean
    /** T10（ux-batch-d #13）：当前会话为 subagent（parentID 非空）→ 隐藏分支钮（缺省 true）。 */
    canFork?: boolean
  }>(),
  { disabled: false, canFork: true },
)

const emit = defineEmits<{
  expanded: [ref: ExpandRef, response: ExpandFragmentResponse]
  /** T10（#13）：只发事件不接 MessageSkeleton——编排归 ChatView。 */
  revert: [messageID: string]
  fork: [messageID: string]
}>()

const onBodyClick = inject(BODY_CLICK_KEY, () => {})
const directoryColorValue = computed(() =>
  props.directory.trim() === '' ? null : directoryColor(props.directory),
)

/** 卡片级展开态（需求①；隔离挂载时回退惰性默认——恒折叠）。 */
const cards = inject(CARD_EXPAND_KEY, {
  isCardExpanded: () => false,
  toggleCard: () => {},
})

/** 展开态外部持有（ChatMessageList 级；隔离挂载时回退惰性默认）。 */
const notices = inject(NOTICE_EXPAND_KEY, {
  isNoticeExpanded: () => false,
  toggleNotice: () => {},
})

/**
 * 需求 1：整行均为框架注入通知（task XML / session_notify）→ 不再显示成
 * 用户气泡，透明条目卡直接渲染在消息列（右对齐保持 user 视觉锚位）。
 * 混合行（通知 + 普通文本，协议上不出现）走气泡内降级分支，零路径丢失。
 */
const isNoticeOnlyRow = computed(() =>
  props.row.blocks.length > 0 &&
  props.row.blocks.every((block) => block.kind === 'framework-notice'),
)

/** 通知展开态键：消息 id（无 id 回退行 key——仅本行内稳定）。 */
const noticeKey = computed(() => props.row.id ?? props.row.key)

/** footer（§3.3）：`agent·model hh:mm` 右对齐；缺段自动省略。 */
const footerLabel = computed(() => {
  const meta = [props.row.agent, props.row.model].filter((s): s is string => s !== null)
  const head = meta.join('·')
  const clock = props.row.clock ?? props.row.time
  return head === '' ? clock : `${head} ${clock}`
})

/** T10（#13）：可操作的消息 id（无 id 的行不渲染操作区）。 */
const messageID = computed(() => (typeof props.row.id === 'string' ? props.row.id : null))

function onRevert(): void {
  if (messageID.value !== null) emit('revert', messageID.value)
}

function onFork(): void {
  if (messageID.value !== null) emit('fork', messageID.value)
}
</script>

<template>
  <article
    class="msg-u"
    :class="{ 'msg-u--notice': isNoticeOnlyRow }"
    data-testid="message-item"
    :tabindex="!isNoticeOnlyRow && messageID !== null ? 0 : undefined"
    :style="directoryColorValue === null ? undefined : { '--message-directory-color': directoryColorValue }"
  >
    <!-- 需求 1：框架注入通知整行非气泡——透明条目卡直接渲染（展开态外部持有）。 -->
    <template v-if="isNoticeOnlyRow">
      <template v-for="block in row.blocks" :key="block.key">
        <FrameworkNoticeCard
          v-if="block.kind === 'framework-notice'"
          :message-id="noticeKey"
          :kind="block.noticeKind"
          :title="block.title"
          :subtitle="block.subtitle"
          :body="block.body"
          :expanded="notices.isNoticeExpanded(noticeKey)"
          @toggle="notices.toggleNotice(noticeKey)"
        />
      </template>
    </template>
    <div v-else class="msg-u__bubble">
      <template v-for="block in row.blocks" :key="block.key">
        <template v-if="block.kind === 'conversation'">
          <ExpandCard
            v-if="block.omitted"
            :session-id="sessionId"
            :directory="directory"
            :expand-ref="block.omitted!"
            :streaming="tokenStreaming"
            @expanded="emit('expanded', block.omitted!, $event)"
          />
          <!-- 骨架分页截断占位：静态弱提示行（消息级「加载全文」机制已移除）。 -->
          <p
            v-else-if="block.placeholder"
            class="msg-u__text msg-u__text--muted"
            data-testid="message-placeholder"
            >[未展开消息]</p
          >
          <!-- 长正文卡片级展开（需求①）：默认 200 字截断，点击展开/收起。 -->
          <template v-else-if="block.text.length > TEXT_SUMMARY_LIMIT">
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div
              v-if="cards.isCardExpanded(block.cardKey) && block.html !== undefined"
              class="msg-u__md"
              data-testid="message-md"
              v-html="block.html"
              @click="onBodyClick"
            ></div>
            <p
              v-else-if="cards.isCardExpanded(block.cardKey)"
              class="msg-u__text"
              data-testid="message-text"
              >{{ block.text }}</p
            >
            <p v-else class="msg-u__text" data-testid="message-text"
              >{{ summarize(block.text) }}</p
            >
            <button
              type="button"
              class="msg-u__toggle"
              data-testid="message-text-toggle"
              @click="cards.toggleCard(block.cardKey)"
            >
              {{ cards.isCardExpanded(block.cardKey) ? '收起' : '展开全文' }}
            </button>
          </template>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div
            v-else-if="block.html !== undefined"
            class="msg-u__md"
            data-testid="message-md"
            v-html="block.html"
            @click="onBodyClick"
          ></div>
          <p v-else class="msg-u__text" data-testid="message-text">{{ block.text }}</p>
        </template>
        <!-- 需求 1：混合行的框架通知块降级渲染在气泡内（协议上不出现，防御）。 -->
        <FrameworkNoticeCard
          v-else-if="block.kind === 'framework-notice'"
          :message-id="noticeKey"
          :kind="block.noticeKind"
          :title="block.title"
          :subtitle="block.subtitle"
          :body="block.body"
          :expanded="notices.isNoticeExpanded(noticeKey)"
          @toggle="notices.toggleNotice(noticeKey)"
        />
        <!-- 非文本块（罕见）：弱标签降级，不丢信息。 -->
        <p
          v-else-if="block.kind === 'tag'"
          class="msg-u__text msg-u__text--muted"
          data-testid="message-part-tag"
          >{{ block.text }}</p
        >
        <p v-else class="msg-u__text msg-u__text--muted" data-testid="message-part-tag"
          >[{{ block.kind }}]</p
        >
      </template>
    </div>
    <footer v-if="!isNoticeOnlyRow" class="msg-u__footer" data-testid="message-time">
      <!-- T10（#13）：操作区预留在 footer 左侧，hover / 键盘 focus 显示，触屏常显。 -->
      <div v-if="messageID !== null" class="msg-u__actions">
        <button
          type="button"
          class="msg-u__action"
          data-testid="message-revert-btn"
          title="撤回这条及后续消息"
          aria-label="撤回这条及后续消息"
          :disabled="disabled"
          @click="onRevert"
        >
          <IconUndo :size="14" />
        </button>
        <button
          v-if="canFork"
          type="button"
          class="msg-u__action"
          data-testid="message-fork-btn"
          title="创建未发这条之前的分支"
          aria-label="创建未发这条之前的分支"
          :disabled="disabled"
          @click="onFork"
        >
          <IconCallSplit :size="14" />
        </button>
      </div>
      <span>{{ footerLabel }}</span>
    </footer>
  </article>
</template>

<style scoped>
/* §3.3：右侧气泡布局。 */
.msg-u {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-width: 0;
  padding-left: var(--sp-3);
}

.msg-u__bubble {
  max-width: min(66%, var(--chat-text-width, 880px));
  padding: var(--sp-2) var(--sp-3);
  background: var(--primary-container);
  background: color-mix(in srgb, var(--message-directory-color) 20%, var(--surface));
  color: var(--on-surface);
  border-radius: var(--r-xl);
  border-top-right-radius: var(--r-xs);
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

/* B3b：移动端气泡放宽至 92%（窄屏可读性）。 */
@media (max-width: 767px) {
  .msg-u__bubble {
    max-width: min(92%, var(--chat-text-width, 880px));
  }
}

.msg-u__text {
  font-size: var(--fs-body);
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-u__text--muted {
  font-size: var(--fs-small);
  opacity: 0.75;
}

.msg-u__toggle {
  align-self: flex-start;
  padding: var(--sp-0) var(--sp-2);
  font-size: var(--fs-caption);
  border: 1px solid currentColor;
  border-radius: var(--r-sm);
  opacity: 0.85;
}

.msg-u__md {
  font-size: var(--fs-body);
}

.msg-u__md :deep(p) {
  margin: 0 0 var(--sp-2);
}

.msg-u__md :deep(p:last-child) {
  margin-bottom: 0;
}

/* footer 右对齐（§3.3）。 */
.msg-u--notice {
  align-items: flex-start;
}

.msg-u__footer {
  margin-top: var(--sp-1);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

/* T10（ux-batch-d #13）：撤回/分支操作区——默认隐没，hover/focus 显现，触屏常显。 */
.msg-u__actions {
  display: flex;
  gap: var(--sp-1);
  min-width: 40px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity var(--dur-fast) ease, visibility 0s linear var(--dur-fast);
}

.msg-u:hover .msg-u__actions,
.msg-u:focus-within .msg-u__actions {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition-delay: 0s;
}

@media (hover: none) {
  .msg-u__actions {
    opacity: 1;
    visibility: visible;
    pointer-events: auto;
    transition-delay: 0s;
  }
}

.msg-u:focus-visible {
  outline: 2px solid var(--focus-ring-color);
  outline-offset: 2px;
}

.msg-u__action {
  display: inline-flex;
  align-items: center;
  padding: var(--sp-0);
  color: var(--on-surface-variant);
  background: transparent;
  border: none;
  border-radius: var(--r-sm, 4px);
  cursor: pointer;
}

.msg-u__action:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>

<script setup lang="ts">
/**
 * 用户消息行（redesign §3.3）：右侧气泡（primaryContainer、圆角 12px 右上角
 * 4px、max-width min(66%,480px)）；正文纯文本（{{ }} 插值天然转义）；
 * footer 右对齐 `agent·model hh:mm`（缺失项省略，分隔 · 连接）。
 */
import { computed, inject } from 'vue'
import type {
  ApiMode,
  ExpandFragmentResponse,
  ExpandRef,
} from '../../api/protocol'
import ExpandCard from '../ExpandCard.vue'
import {
  BODY_CLICK_KEY,
  summarize,
  type MessageRow,
} from './ChatMessageList.vue'

const props = defineProps<{
  row: MessageRow
  sessionId: string
  directory: string
  mode: ApiMode
  selectedWireVersion: number
  /** 流式形态——ExpandCard 展开禁用。 */
  tokenStreaming: boolean
  /** 权威加载/恢复在途——「加载全文」禁用。 */
  authorityBusy: boolean
}>()

const emit = defineEmits<{
  expand: [id: string]
  expanded: [ref: ExpandRef, response: ExpandFragmentResponse]
}>()

const onBodyClick = inject(BODY_CLICK_KEY, () => {})

/** footer（§3.3）：`agent·model hh:mm` 右对齐；缺段自动省略。 */
const footerLabel = computed(() => {
  const meta = [props.row.agent, props.row.model].filter((s): s is string => s !== null)
  const head = meta.join('·')
  const clock = props.row.clock ?? props.row.time
  return head === '' ? clock : `${head} ${clock}`
})
</script>

<template>
  <article class="msg-u" data-testid="message-item">
    <div class="msg-u__bubble">
      <template v-for="block in row.blocks" :key="block.key">
        <template v-if="block.kind === 'conversation'">
          <ExpandCard
            v-if="block.omitted"
            :session-id="sessionId"
            :directory="directory"
            :mode="mode"
            :selected-wire-version="selectedWireVersion"
            :expand-ref="block.omitted!"
            :streaming="tokenStreaming"
            @expanded="emit('expanded', block.omitted!, $event)"
          />
          <p
            v-else-if="block.placeholder && !row.isExpanded"
            class="msg-u__placeholder"
            data-testid="message-placeholder"
          >
            [未展开消息]
            <button
              v-if="row.id"
              type="button"
              class="msg-u__expand"
              data-testid="message-expand"
              :disabled="row.expanding || authorityBusy"
              @click="row.id && emit('expand', row.id)"
            >
              {{ row.expanding ? '加载中…' : '加载全文' }}
            </button>
          </p>
          <p
            v-else-if="block.placeholder"
            class="msg-u__text msg-u__text--muted"
            data-testid="message-part-tag"
          ></p>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div
            v-else-if="block.html !== undefined"
            class="msg-u__md"
            data-testid="message-md"
            v-html="block.html"
            @click="onBodyClick"
          ></div>
          <p v-else class="msg-u__text" data-testid="message-text"
            >{{ summarize(block.text, row.isExpanded) }}</p
          >
        </template>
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
      <p v-if="row.error" class="msg-u__expand-error" data-testid="message-expand-error">
        {{ row.error }}
        <button
          v-if="row.id"
          type="button"
          data-testid="message-expand-retry"
          @click="row.id && emit('expand', row.id)"
        >
          重试
        </button>
      </p>
    </div>
    <footer class="msg-u__footer" data-testid="message-time">{{ footerLabel }}</footer>
  </article>
</template>

<style scoped>
/* §3.3：右侧气泡布局。 */
.msg-u {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-width: 0;
}

.msg-u__bubble {
  max-width: min(66%, 480px);
  padding: var(--sp-2) var(--sp-3);
  background: var(--primary-container);
  color: var(--on-primary-container);
  border-radius: var(--r-xl);
  border-top-right-radius: var(--r-xs);
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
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

.msg-u__placeholder {
  font-size: var(--fs-small);
  opacity: 0.75;
}

.msg-u__expand,
.msg-u__expand-error button {
  margin-left: var(--sp-2);
  padding: 2px var(--sp-2);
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

.msg-u__expand-error {
  font-size: var(--fs-small);
  color: var(--error);
}

/* footer 右对齐（§3.3）。 */
.msg-u__footer {
  margin-top: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: right;
}
</style>

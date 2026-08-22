<script setup lang="ts">
/**
 * 助手消息行（redesign §3.3）：全宽无气泡，左侧 4px primary 装饰竖条；
 * 正文走 buildRenderBlocks 管线（Conversation/Reasoning/ToolRun/Tag，
 * 自 MessageView 模板原样迁移），assistant 全文 part 即 markdown（Wave 3 F5
 * 起不再门控在手动展开上；rows computed 预计算 html，sanitize 输出）；
 * footer 左对齐 hh:mm。
 */
import { computed, inject } from 'vue'
import { handleCodeCopyClick } from '../../markdown/codeCopy'
import type {
  ExpandFragmentResponse,
  ExpandRef,
} from '../../api/protocol'
import {
  omittedRefForPart,
} from '../../chat/blocks'
import PartCards from './PartCards.vue'
import SubAgentCard from './SubAgentCard.vue'
import ExpandCard from '../ExpandCard.vue'
import {
  BODY_CLICK_KEY,
  type MessageRow,
} from './ChatMessageList.vue'
import { formatDuration } from '../../composables/useTurnEdges'
import { directoryColor } from '../../composables/useDirectoryColor'

const props = defineProps<{
  row: MessageRow
  sessionId: string
  directory: string
  /** 流式形态——PartCards/ExpandCard 展开禁用。 */
  tokenStreaming: boolean
}>()

const emit = defineEmits<{
  expanded: [ref: ExpandRef, response: ExpandFragmentResponse]
  /** 需求 2：SubAgentCard 导航（向上转发到 ChatMessageList → ChatView）。 */
  selectSubagent: [sessionId: string]
}>()

const onBodyClick = inject(BODY_CLICK_KEY, () => {})
const directoryColorValue = computed(() =>
  props.directory.trim() === '' ? null : directoryColor(props.directory),
)

function onMarkdownClick(event: MouseEvent): void {
  if (handleCodeCopyClick(event)) return
  onBodyClick(event)
}
function requiredOmittedRef(part: { [key: string]: unknown }, refs: ExpandRef[]): ExpandRef {
  const result = omittedRefForPart(part, refs)
  if (result === undefined) throw new Error('expand ref missing')
  return result
}

/** footer：左对齐 hh:mm（缺失回退相对时间）。T4 turn 耗时。 */
function footerLabel(): string {
  const base = props.row.clock ?? props.row.time
  if (props.row.turnEndedAt !== undefined && props.row.turnDurationMs !== undefined) {
    const dur = formatDuration(props.row.turnDurationMs)
    return `${props.row.turnEndedAt} · 耗时 ${dur}`
  }
  return base
}
</script>

<template>
  <article
    class="msg-a"
    data-testid="message-item"
    :style="directoryColorValue === null ? undefined : { '--message-directory-color': directoryColorValue }"
  >
    <div class="msg-a__body">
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
          <!-- 骨架分页截断占位（thin_placeholder_*）：静态弱提示行——消息级
               「加载全文」机制已移除（需求①），不再有整消息展开入口。 -->
          <p
            v-else-if="block.placeholder"
            class="msg-a__text msg-a__text--muted"
            data-testid="message-placeholder"
            >[未展开消息]</p
          >
          <!-- assistant 正文始终完整展示；Markdown HTML 已由 rows computed 预计算并 sanitize。 -->
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div
            v-else-if="block.html !== undefined"
            class="msg-a__md markdown-content"
            data-testid="message-md"
            v-html="block.html"
            @click="onMarkdownClick"
          ></div>
          <p v-else class="msg-a__text" data-testid="message-text">{{ block.text }}</p>
        </template>
        <p
          v-else-if="block.kind === 'tag'"
          class="msg-a__text msg-a__text--muted"
          data-testid="message-part-tag"
          >{{ block.text }}</p
        >
        <!-- 需求①：思考恒走 THINKING 卡片（cardKey 驱动卡片级折叠/展开；
             omitted 片段由 PartCards 卡内 ExpandCard 拉取，不再渲染消息顶部
             裸的全文展开按钮）。 -->
        <template v-else-if="block.kind === 'reasoning'">
          <PartCards
            :part="block.part"
            category="THINKING"
            :card-key="block.cardKey"
            :session-id="sessionId"
            :directory="directory"
            :streaming="tokenStreaming"
            :expand-refs="row.expandRefs"
            @expanded="emit('expanded', requiredOmittedRef(block.part, row.expandRefs), $event)"
          />
        </template>
        <template v-else-if="block.kind === 'tool-run'">
          <PartCards
            :part="block.part"
            :category="block.category"
            :card-key="block.cardKey"
            :session-id="sessionId"
            :directory="directory"
            :streaming="tokenStreaming"
            :expand-refs="row.expandRefs"
            @expanded="emit('expanded', requiredOmittedRef(block.part, row.expandRefs), $event)"
          />
        </template>
        <!-- 需求 2：task 派发 → SubAgentCard（整行可点 = 导航子会话）。 -->
        <SubAgentCard
          v-else-if="block.kind === 'subagent'"
          :agent-name="block.agentName"
          :description="block.description"
          :session-id="block.sessionId"
          :running="block.running"
          :status="block.status"
          @select="block.sessionId !== null && emit('selectSubagent', block.sessionId)"
        />

      </template>
    </div>
    <footer class="msg-a__footer" data-testid="message-time">{{ footerLabel() }}</footer>
  </article>
</template>

<style scoped>
/* 每个会话以其目录 hash 色标识消息，缺省目录时色条隐去。 */
.msg-a {
  min-width: 0;
  padding-left: var(--sp-3);
  border-left: 3px solid var(--message-directory-color, transparent);
}

.msg-a__body {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  /* 列表内边距已建立阅读边界，正文占满同一聊天度量。 */
  width: 100%;
  min-width: 0;
}

.msg-a__text {
  font-size: var(--fs-body);
  color: var(--on-surface);
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-a__text--muted {
  color: var(--on-surface-variant);
  font-size: var(--fs-small);
}

.msg-a__md {
  min-width: 0;
  max-width: min(100%, var(--chat-text-width, 880px));
  font-size: var(--fs-body);
  line-height: var(--lh-prose);
  color: var(--on-surface);
  overflow-wrap: anywhere;
}

/* footer 左对齐 hh:mm（§3.3）。 */
.msg-a__footer {
  margin-top: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: left;
}
</style>

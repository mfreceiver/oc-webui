<script setup lang="ts">
/**
 * 助手消息行（redesign §3.3）：全宽无气泡，左侧 4px primary 装饰竖条；
 * 正文走 buildRenderBlocks 管线（Conversation/Reasoning/ToolRun/Fold/Tag，
 * 自 MessageView 模板原样迁移），assistant 全文 part 即 markdown（Wave 3 F5
 * 起不再门控在手动展开上；rows computed 预计算 html，sanitize 输出）；
 * footer 左对齐 hh:mm。
 */
import { inject } from 'vue'
import { handleCodeCopyClick } from '../../markdown/codeCopy'
import type {
  ExpandFragmentResponse,
  ExpandRef,
} from '../../api/protocol'
import {
  isFoldExpanded,
  omittedRefForPart,
} from '../../chat/blocks'
import PartCards from './PartCards.vue'
import ToolFoldBar from './ToolFoldBar.vue'
import SubAgentCard from './SubAgentCard.vue'
import ExpandCard from '../ExpandCard.vue'
import {
  BODY_CLICK_KEY,
  CARD_EXPAND_KEY,
  FOLD_ANCHOR_KEY,
  summarize,
  TEXT_SUMMARY_LIMIT,
  type MessageRow,
} from './ChatMessageList.vue'
import { formatDuration } from '../../composables/useTurnEdges'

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

const fold = inject(FOLD_ANCHOR_KEY, {
  setFoldAnchor: () => {},
  handleFoldToggle: () => {},
})
const onBodyClick = inject(BODY_CLICK_KEY, () => {})

function onMarkdownClick(event: MouseEvent): void {
  if (handleCodeCopyClick(event)) return
  onBodyClick(event)
}
/** 卡片级展开态（需求①；隔离挂载时回退惰性默认——恒折叠）。 */
const cards = inject(CARD_EXPAND_KEY, {
  isCardExpanded: () => false,
  toggleCard: () => {},
})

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
  <article class="msg-a" data-testid="message-item">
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
          <!-- 长正文卡片级展开（需求①）：默认 summarize 200 字截断纯文本，
               点击展开全文（assistant 为 markdown），每块独立展开态。 -->
          <template v-else-if="block.text.length > TEXT_SUMMARY_LIMIT">
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div
              v-if="cards.isCardExpanded(block.cardKey) && block.html !== undefined"
              class="msg-a__md markdown-content"
              data-testid="message-md"
              v-html="block.html"
              @click="onMarkdownClick"
            ></div>
            <p
              v-else-if="cards.isCardExpanded(block.cardKey)"
              class="msg-a__text"
              data-testid="message-text"
              >{{ block.text }}</p
            >
            <p v-else class="msg-a__text" data-testid="message-text"
              >{{ summarize(block.text) }}</p
            >
            <button
              type="button"
              class="msg-a__toggle"
              data-testid="message-text-toggle"
              @click="cards.toggleCard(block.cardKey)"
            >
              {{ cards.isCardExpanded(block.cardKey) ? '收起' : '展开全文' }}
            </button>
          </template>
          <!-- assistant 展开态 markdown（rows computed 预计算，sanitize 输出）。 -->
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
             裸「展开完整内容」按钮）。 -->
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
          <ExpandCard
            v-if="omittedRefForPart(block.part, row.expandRefs)"
            :session-id="sessionId"
            :directory="directory"
            :expand-ref="requiredOmittedRef(block.part, row.expandRefs)"
            :streaming="tokenStreaming"
            @expanded="emit('expanded', omittedRefForPart(block.part, row.expandRefs)!, $event)"
          />
          <PartCards
            v-else
            :part="block.part"
            :category="block.category"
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
          @select="block.sessionId !== null && emit('selectSubagent', block.sessionId)"
        />
        <template v-else-if="block.kind === 'fold'">
          <!-- Fold：折叠条（类别 icon+计数）；展开态记忆在模块级 Map。 -->
          <div :ref="(element) => fold.setFoldAnchor(block.foldKey, element)">
            <ToolFoldBar
              :counts="block.counts"
              :expanded="isFoldExpanded(block.foldKey)"
              @toggle="fold.handleFoldToggle(block.foldKey)"
            />
          </div>
          <template v-if="isFoldExpanded(block.foldKey)">
            <PartCards
              v-for="(entry, k) in block.entries"
              :key="`${block.key}-${k}`"
              :part="entry.part"
              :category="entry.category"
              :session-id="sessionId"
              :directory="directory"
              :streaming="tokenStreaming"
              :expand-refs="row.expandRefs"
              @expanded="emit('expanded', requiredOmittedRef(entry.part, row.expandRefs), $event)"
            />
          </template>
        </template>
      </template>
    </div>
    <footer class="msg-a__footer" data-testid="message-time">{{ footerLabel() }}</footer>
  </article>
</template>

<style scoped>
/* §3.3：全宽无气泡 + 左 4px primary 装饰竖条。 */
.msg-a {
  min-width: 0;
  padding-left: var(--sp-3);
  border-left: 4px solid var(--primary);
}

.msg-a__body {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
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

.msg-a__toggle {
  align-self: flex-start;
  padding: 2px var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--primary);
  background: none;
  border: none;
  cursor: pointer;
}

.msg-a__toggle:hover {
  text-decoration: underline;
}

.msg-a__md {
  font-size: var(--fs-body);
  line-height: 1.6;
  color: var(--on-surface);
}

/* footer 左对齐 hh:mm（§3.3）。 */
.msg-a__footer {
  margin-top: var(--sp-1);
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  text-align: left;
}
</style>

<script setup lang="ts">
// M4B（m4-plan §3）：单 part 摘要卡片——按类别渲染 READS/EDITS/SHELL/THINKING/
// CONTROL/OTHER 摘要（文件名 / ±行数 / $cmd 首行 / 思考摘要 / 待办计数等），
// 外壳统一 ToolCardShell。纯展示组件：数据源是 sidecar thin skeleton 投影的
// 安全字段（tool part 工具名在顶层 `tool`；输入在 `state.input` 白名单
// path/filePath/file_path/command/agent/description/subagent_type/todos；
// diffStats 在 `state.metadata`；小 output/error 阈值内联），全部做运行时
// 类型守卫，异常形状降级为类别 label + 工具名，不抛错。
import { computed, inject, ref, type Component } from 'vue'
import type { ExpandFragmentResponse, ExpandRef } from '../../api/protocol'
import { getExpand, getMessageFull, snapshotMode } from '../../api/endpoints'
import { expandCapabilityGate, extractFullPartText, isThinRouteNotFound } from '../../api/readiness'
import {
  CATEGORY_ICONS,
  CATEGORY_LABELS,
  type ToolCategory,
  type RawPart,
  omittedRefForPart,
} from '../../chat/blocks'
import ToolCardShell from './ToolCardShell.vue'
import ExpandCard from '../ExpandCard.vue'
import { CARD_EXPAND_KEY } from './ChatMessageList.vue'
import { expandEnvelopeMatches } from '../../chat/expandCache'
import {
  IconAccountTree,
  IconBuild,
  IconEdit,
  IconFileOpen,
  IconOpenInNew,
  IconPsychology,
  IconSearch,
  IconTerminal,
  IconVisibility,
} from './icons'

const props = defineProps<{
  part: RawPart
  category: ToolCategory
  /** 卡片级展开态键（blocks.ts cardKey；缺失时思考卡不可展开）。 */
  cardKey?: string
  sessionId?: string
  directory?: string
  streaming?: boolean
  expandRefs?: ExpandRef[]
}>()

const emit = defineEmits<{ expanded: [response: ExpandFragmentResponse] }>()
const omitted = computed(() => omittedRefForPart(props.part, props.expandRefs ?? []))

/** 卡片级展开态；隔离挂载时回退为静态折叠。 */
const cards = inject(CARD_EXPAND_KEY, {
  isCardExpanded: () => false,
  toggleCard: () => {},
})

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const state = computed(() => asRecord(props.part['state']))
const input = computed(() => asRecord(state.value['input']))
const metadata = computed(() => asRecord(state.value['metadata']))
const toolName = computed(
  () =>
    asString(props.part['tool']) ?? (props.part['type'] === 'patch' ? 'patch' : 'tool'),
)
const status = computed<'success' | 'error' | 'running' | 'pending' | null>(() => {
  const s = asString(state.value['status'])
  if (s === 'success' || s === 'error' || s === 'running' || s === 'pending') return s
  return null
})
const stateTitle = computed(() => asString(state.value['title']))
/** 首选文件路径：state.input.path/filePath/file_path（skeleton 白名单）。 */
const path = computed(
  () =>
    asString(input.value['path']) ??
    asString(input.value['filePath']) ??
    asString(input.value['file_path']),
)
const command = computed(() => asString(input.value['command']))
const description = computed(() => asString(input.value['description']))
/** patch part：files[] 白名单投影 {path, additions, deletions, status}。 */
const files = computed(() => {
  const raw = props.part['files']
  if (!Array.isArray(raw)) return [] as Array<{ path: string; additions: number; deletions: number }>
  return raw.flatMap((item) => {
    const rec = asRecord(item)
    const p = asString(rec['path'])
    if (p === undefined) return []
    return [
      {
        path: p,
        additions: asNumber(rec['additions']) ?? 0,
        deletions: asNumber(rec['deletions']) ?? 0,
      },
    ]
  })
})
/** diffStats：tool（上游 filediff 换算注入）与 patch（files[] 汇总）均落
 *  state.metadata.diffStats = {additions, deletions, files}。 */
const diffStats = computed(() => {
  const rec = asRecord(metadata.value['diffStats'])
  const additions = asNumber(rec['additions'])
  const deletions = asNumber(rec['deletions'])
  const fileCount = asNumber(rec['files'])
  if (additions === null && deletions === null && fileCount === null) return null
  return { additions, deletions, fileCount }
})
const todos = computed(() => {
  const raw = input.value['todos']
  return Array.isArray(raw) ? raw.map(asRecord) : []
})
/** 阈值内联的小 error 残留（大 error 被 omitted——/full 展开）。 */
const errorText = computed(() => asString(state.value['error']))

function firstLine(text: string): string {
  const idx = text.indexOf('\n')
  return (idx === -1 ? text : text.slice(0, idx)).trim()
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`
}

/* ---------------------------------------------------------------------------
 * 卡片级展开：标题默认单行截断，展开后完整换行。思考正文同时从 120 字摘要
 * 展开为全文。text 被骨架 omitted 时，标题 chevron 触发内联网络拉取；响应仍
 * emit 给 ChatView 写 expandCache。每卡独立展开态由 ChatMessageList 持有。
 * ------------------------------------------------------------------------- */
const THINKING_COLLAPSE_LIMIT = 120

const thinkingText = computed(() => asString(props.part['text']))
const fetchedThinkingText = ref<string | undefined>()
const thinkingFetchState = ref<'idle' | 'loading' | 'error'>('idle')
const omittedThinkingNeedsFetch = computed(
  () =>
    props.category === 'THINKING' &&
    omitted.value !== undefined &&
    omitted.value.category === 'part_reasoning' &&
    thinkingText.value === undefined &&
    fetchedThinkingText.value === undefined &&
    props.sessionId !== undefined &&
    props.directory !== undefined,
)
const cardExpandable = computed(
  () =>
    props.cardKey !== undefined &&
    props.cardKey !== '' &&
    !(props.category === 'THINKING' && props.streaming === true),
)
const cardExpanded = computed(
  () => cardExpandable.value && cards.isCardExpanded(props.cardKey!),
)
const thinkingExpandable = computed(
  () =>
    props.category === 'THINKING' &&
    cardExpandable.value &&
    visibleThinkingText.value !== undefined &&
    visibleThinkingText.value.length > THINKING_COLLAPSE_LIMIT,
)
const thinkingExpanded = computed(
  () =>
    props.category === 'THINKING' &&
    cardExpanded.value &&
    (thinkingExpandable.value || fetchedThinkingText.value !== undefined),
)
const visibleThinkingText = computed(() => thinkingText.value ?? fetchedThinkingText.value)

async function fetchOmittedThinking(): Promise<void> {
  const expandRef = omitted.value
  if (
    expandRef === undefined ||
    expandRef.category !== 'part_reasoning' ||
    props.sessionId === undefined ||
    props.directory === undefined ||
    thinkingFetchState.value === 'loading'
  ) return

  // F-008 expand 能力门：不可用/矛盾 → 不发送 expand 请求；确定性降级=保持
  // 折叠（不置 error、不弹重试）。
  if (!expandCapabilityGate(snapshotMode()).enabled) return
  thinkingFetchState.value = 'loading'
  try {
    const response = await getExpand(
      props.sessionId,
      expandRef.category,
      expandRef.messageID,
      expandRef.partID,
      { directory: props.directory },
    )
    if (!expandEnvelopeMatches(expandRef, response) || typeof response.data.text !== 'string') {
      throw new Error('思考展开响应不匹配')
    }
    fetchedThinkingText.value = response.data.text
    thinkingFetchState.value = 'idle'
    emit('expanded', response)
  } catch (error) {
    // F-008 防御分支：404 thin_route_not_found → /full 整消息回退提取。
    if (isThinRouteNotFound(error)) {
      try {
        const full = await getMessageFull(props.sessionId, expandRef.messageID, props.directory)
        const text = extractFullPartText(full, expandRef.partID)
        if (typeof text === 'string' && text !== '') {
          const fallback = {
            category: expandRef.category,
            messageID: expandRef.messageID,
            partID: expandRef.partID,
            data: { text },
          } as ExpandFragmentResponse
          fetchedThinkingText.value = text
          thinkingFetchState.value = 'idle'
          emit('expanded', fallback)
          return
        }
      } catch {
        // /full 亦失败 → 落入下方通用失败分支
      }
    }
    thinkingFetchState.value = 'error'
    if (cards.isCardExpanded(props.cardKey!)) cards.toggleCard(props.cardKey!)
  }
}

function onCardSelect(): void {
  if (!cardExpandable.value) return
  if (thinkingFetchState.value === 'loading') return
  if (omittedThinkingNeedsFetch.value && !cardExpanded.value) {
    cards.toggleCard(props.cardKey!)
    void fetchOmittedThinking()
    return
  }
  cards.toggleCard(props.cardKey!)
}

/**
 * Wave 3 F4：工具名 → Material 图标覆写（ocdroid 工具卡映射：
 * psychology/file_open/edit/terminal/search/account_tree/extension/visibility/
 * build）；未命中回退类别默认（blocks.ts CATEGORY_ICONS）。
 */
const TOOL_ICON_OVERRIDES: Record<string, Component> = {
  read: IconFileOpen,
  view: IconVisibility,
  glob: IconVisibility,
  grep: IconSearch,
  websearch: IconSearch,
  webfetch: IconOpenInNew,
  bash: IconTerminal,
  edit: IconEdit,
  write: IconEdit,
  str_replace: IconEdit,
  str_replace_editor: IconEdit,
  applypatch: IconEdit,
  patch: IconEdit,
  task: IconAccountTree,
  todo_write: IconAccountTree,
  todos: IconAccountTree,
  agent: IconPsychology,
  subagent: IconPsychology,
  dispatch: IconPsychology,
  spawn: IconPsychology,
  build: IconBuild,
  make: IconBuild,
}

const icon = computed(
  () => TOOL_ICON_OVERRIDES[toolName.value] ?? CATEGORY_ICONS[props.category],
)

const hasDiffStats = computed(() =>
  diffStats.value !== null &&
  (diffStats.value.additions !== null || diffStats.value.deletions !== null),
)
const diffAdditions = computed(() => diffStats.value?.additions ?? null)
const diffDeletions = computed(() => diffStats.value?.deletions ?? null)

const title = computed<string>(() => {
  switch (props.category) {
    case 'READS':
      return path.value ?? stateTitle.value ?? CATEGORY_LABELS.READS
    case 'EDITS':
      if (files.value.length > 0) return files.value[0]!.path
      return path.value ?? stateTitle.value ?? CATEGORY_LABELS.EDITS
    case 'SHELL':
      return (
        firstLine(command.value ?? '') ||
        stateTitle.value ||
        CATEGORY_LABELS.SHELL
      )
    case 'THINKING':
      return CATEGORY_LABELS.THINKING
    case 'CONTROL':
      return `${todos.value.length} 项待办`
    case 'OTHER':
      return (
        stateTitle.value ||
        description.value ||
        toolName.value
      )
  }
})

const subtitle = computed<string>(() => {
  switch (props.category) {
    case 'READS':
    case 'EDITS':
    case 'SHELL':
    case 'CONTROL':
      return toolName.value
    case 'THINKING':
      return ''
    case 'OTHER':
      return toolName.value
  }
})

const bodyLines = computed<string[]>(() => {
  const lines: string[] = []
  switch (props.category) {
    case 'READS':
      if (stateTitle.value !== undefined && path.value !== undefined) {
        lines.push(clip(stateTitle.value, 160))
      }
      break
    case 'EDITS':
      if (files.value.length > 0) {
        const shown = files.value.slice(0, 3).map((f) => f.path)
        if (files.value.length > 3) shown.push(`等 ${files.value.length} 个文件`)
        lines.push(...shown)
        if (!hasDiffStats.value) {
          const sum = files.value.reduce(
            (acc, f) => ({ a: acc.a + f.additions, d: acc.d + f.deletions }),
            { a: 0, d: 0 },
          )
          lines.push(`+${sum.a} −${sum.d}`)
        }
      }
      break
    case 'SHELL':
      if (command.value !== undefined) lines.push(`$ ${firstLine(command.value)}`)
      break
    case 'THINKING': {
      const text = visibleThinkingText.value
      if (text !== undefined && clip(text, 1) !== '') lines.push(clip(text, 120))
      break
    }
    case 'CONTROL': {
      const first = todos.value.find((t) => asString(t['content']) !== undefined)
      const content = first !== undefined ? asString(first['content']) : undefined
      if (content !== undefined) lines.push(clip(content, 120))
      break
    }
    case 'OTHER':
      break
  }
  if (status.value === 'error' && errorText.value !== undefined) {
    lines.push(`错误：${clip(errorText.value, 160)}`)
  }
  return lines
})
</script>

<template>
  <!-- 非 THINKING 类别：omitted 片段保持裸 ExpandCard（骨架截断合法展开）。 -->
  <ExpandCard
    v-if="omitted && sessionId && directory && category !== 'THINKING'"
    :session-id="sessionId"
    :directory="directory"
    :expand-ref="omitted"
    :streaming="streaming"
    @expanded="emit('expanded', $event)"
  />
  <ToolCardShell
    v-else
    :icon="icon"
    :title="title"
    :status="status"
    :expanded="cardExpanded"
    :chevron="cardExpandable"
    :interactive="cardExpandable"
    :class="{ 'part-card--toggle': cardExpandable }"
    data-testid="part-card"
    @select="onCardSelect"
  >
    <template #meta v-if="hasDiffStats">
      <span aria-hidden="true"> · </span>
      <span v-if="diffAdditions !== null" class="part-card__diff-add" data-testid="diff-add">
        +{{ diffAdditions }}
      </span>
      <span v-if="diffDeletions !== null" class="part-card__diff-delete" data-testid="diff-delete">
        −{{ diffDeletions }}
      </span>
    </template>
    <!-- T5 #10：折叠摘要区（#preview）——旧 subtitle（工具名）+ 摘要行/流式
         骨架；思考统一由标题 chevron 展开，省略文本首次展开时内联拉取。 -->
    <template #preview>
      <span v-if="subtitle" class="tool-card__subtitle" data-testid="tool-card-subtitle">{{ subtitle }}</span>
      <p v-if="category === 'THINKING' && streaming" class="part-card__line" data-testid="expand-skeleton">
        生成中…
      </p>
      <p v-else-if="thinkingFetchState === 'loading'" class="part-card__line" data-testid="thinking-network-loading">
        正在加载完整思考…
      </p>
      <p v-else-if="thinkingFetchState === 'error'" class="part-card__line" data-testid="thinking-network-error">
        加载失败，再次点击标题重试
      </p>
      <template v-else>
        <p
          v-for="(line, k) in bodyLines"
          :key="k"
          class="part-card__line"
          :class="{ 'part-card__line--mono': category === 'SHELL' }"
          data-testid="part-card-line"
        >
          {{ line }}
        </p>
      </template>
    </template>
    <!-- T5：展开详情区（#detail）——长思考全文 / 拉取态 / 摘要行。
         内容计算逻辑零改动，仅从旧默认插槽迁移渲染位置。 -->
    <template #detail>
      <p
        v-if="thinkingExpanded"
        class="part-card__thinking-full"
        data-testid="thinking-full"
      >
        {{ visibleThinkingText }}
      </p>
      <p v-else-if="category === 'THINKING' && streaming" class="part-card__line" data-testid="expand-skeleton">
        生成中…
      </p>
      <p v-else-if="thinkingFetchState === 'loading'" class="part-card__line" data-testid="thinking-network-loading">
        正在加载完整思考…
      </p>
      <p v-else-if="thinkingFetchState === 'error'" class="part-card__line" data-testid="thinking-network-error">
        加载失败，再次点击标题重试
      </p>
      <template v-else>
        <p
          v-for="(line, k) in bodyLines"
          :key="k"
          class="part-card__line"
          :class="{ 'part-card__line--mono': category === 'SHELL' }"
          data-testid="part-card-line"
        >
          {{ line }}
        </p>
      </template>
    </template>
  </ToolCardShell>
</template>

<style scoped>
/* §3.5 diff 语义色：固定色 token，不随主题切换。 */
.part-card__diff-add { color: var(--diff-added-fg); }
.part-card__diff-delete { color: var(--diff-deleted-fg); }
/* 需求①：思考卡整卡可点（折叠/展开 toggle）。 */
.part-card--toggle { cursor: pointer; }
.part-card__thinking-full {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--on-surface);
}
</style>

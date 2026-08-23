/**
 * src/chat/blocks.ts —— M4B（docs/archive/m4-plan.md §3）卡片分组器。
 *
 * 纯函数 buildRenderBlocks(parts, opts)：把一条消息的 parts 拍平为渲染块序列：
 *   - Conversation：text part（占位/直渲 markdown/纯文本，行为与既有渲染段一致）
 *   - Reasoning：reasoning part（THINKING 卡片）——硬缝：总是独立块，不参与分组
 *   - ToolRun：单个 tool part（task 等不折叠工具；或长度 1 的折叠段）
 *   （每个 tool part 独立成 ToolRun 块）
 *   - Tag：其余 part（step-start/step-finish/file 等）渲染 `[type]` 弱标签
 * question part（type=question 或 tool 名 question）隐藏——卡片通道
 * （PendingCards）已有呈现，消息流内不重复。
 *
 * 类别 classifyPart（part 形状以 sidecar thin skeleton 投影为准——
 * oc-slimapi skeleton.py：tool part 的工具名在顶层 `tool` 字段，输入在
 * `state.input`（path/filePath/file_path/command/... 白名单），状态在
 * `state.status`）：read/glob/grep→READS；write/edit→EDITS；bash→SHELL；
 * todowrite→CONTROL；task→SubAgent（独立块不折叠，携带 agentName/
 * sessionId/running）；未知 tool→OTHER（保守折叠，防时间线爆炸）；
 * patch part（apply_patch 投影，files[]+ state.metadata.diffStats）→EDITS。
 *
 * 框架注入通知（需求 1）：user 角色 text part 命中 task 完成通知 XML
 * （`<task id=.. state=..>` 开头且闭合）或跨会话通知首行
 * （`[session_notify v=N from=ses_.. ts=..]`）→ FrameworkNotice 块
 * （不再渲染成用户气泡正文）；不命中则严格回退 conversation（零回归）。
 * 检测由 opts.role === 'user' 门控（服务器只注入 user 消息）。
 *
 * user 轮硬缝天然成立：不同消息是不同 parts 流，grouper 只在单消息内分组；
 * 消息内硬缝 = text part 与 reasoning part（flush 折叠段）。
 *
 * 卡片级展开态键 = cardKey = `${messageId}|${part id}`（无 part id 回退消息内索引）——
 * 组件重建不重置（ocdroid 模式 §1）。live 流不经过本模块（useTokenStream
 * liveParts 走既有直渲路径）。
 */
import type { Component } from 'vue'
import {
  PLACEHOLDER_PART_PREFIX,
  type ExpandCategory,
  type ExpandRef,
  type MessageSkeleton,
} from '../api/protocol'
import {
  IconAccountTree,
  IconEdit,
  IconExtension,
  IconFileOpen,
  IconPsychology,
  IconTerminal,
} from '../components/chat/icons'

/** thin skeleton 投影的 part（宽松透传：{ id?, [key: string]: unknown }）。 */
export type RawPart = MessageSkeleton['parts'][number]

export type ToolCategory = 'READS' | 'EDITS' | 'SHELL' | 'THINKING' | 'CONTROL' | 'OTHER'

/** 工具卡类别 icon。 */
export const CATEGORY_ICONS: Record<ToolCategory, Component> = {
  READS: IconFileOpen,
  EDITS: IconEdit,
  SHELL: IconTerminal,
  THINKING: IconPsychology,
  CONTROL: IconAccountTree,
  OTHER: IconExtension,
}

export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  READS: '读取',
  EDITS: '编辑',
  SHELL: '命令',
  THINKING: '思考',
  CONTROL: '待办',
  OTHER: '工具',
}

export interface ConversationBlock {
  kind: 'conversation'
  key: string
  /** 已验证为 string 的 text part 文本（分类时收窄；占位块可能为空串）。 */
  text: string
  /** thin_placeholder_* part（骨架分页截断占位行；消息级展开机制已移除）。 */
  placeholder: boolean
  /**
   * 卡片级展开态键（需求①）：`${messageId}|${partId}`（无 part id 回退
   * 消息内 part 索引）——长正文折叠/展开态在 ChatMessageList 级 Record
    * 持有，键须跨分页 prepend 稳定（cardKey 同策略）。
   */
  cardKey: string
  /** sidecar 3.1.0 omitted text; the reference is retained for the UI card. */
  omitted?: ExpandRef
  /**
   * rev 修复（MINOR-1）：assistant 展开态 markdown HTML 由调用方在 computed
   * 中预计算填入（renderer 输出已 sanitize），模板 v-html 直用——避免模板内
   * 直调 renderMarkdown 在每次重渲染时重复计算。grouper 本身不依赖该字段。
   */
  html?: string
}

export interface ReasoningBlock {
  kind: 'reasoning'
  key: string
  part: RawPart
  /** 卡片级展开态键（需求①），构成同 ConversationBlock.cardKey。 */
  cardKey: string
  omitted?: ExpandRef
}

export interface ToolRunBlock {
  kind: 'tool-run'
  key: string
  part: RawPart
  category: ToolCategory
  /** 卡片标题/正文共用的展开态键。 */
  cardKey: string
}

// 分组类型已移除——每个 tool part 独立成 ToolRun 块。

export interface TagBlock {
  kind: 'tag'
  key: string
  text: string
}

/**
 * 框架注入通知块（需求 1）：user 消息里的 task 完成通知 XML / 跨会话通知
 * 首行标记折叠成条目卡（FrameworkNoticeCard 渲染；展开态在 ChatMessageList
 * 级 Map 持有，不在消息数据上）。
 */
export interface FrameworkNoticeBlock {
  kind: 'framework-notice'
  key: string
  /** 'task'（完成通知 XML）| 'notify'（跨会话通知首行标记）。 */
  noticeKind: 'task' | 'notify'
  /** task：XML id 属性；notify：from 字段（关联会话 id；缺失 → null）。 */
  refId: string | null
  /** task：state 属性（如 completed）；notify 恒 null。 */
  state: string | null
  /** notify：首行 ts 字段；task 恒 null。 */
  ts: string | null
  /** 折叠态标题（task 固定 task complete / notify=「跨会话通知」）。 */
  title: string
  /** 折叠态副标题（task=summary 首行；notify=正文首非空行，均截 80 字符）。 */
  subtitle: string
  /** 展开态 markdown 正文（task=task_result，缺省回退 summary；notify=首行后全部）。 */
  body: string
}

/**
 * 子 agent 派发块（需求 2）：tool 名 === 'task' 的 part 独立成块（不与相邻
 * 工具折叠组合），携带 SubAgentCard 所需字段。sessionId 提取链：
 * state.metadata.sessionId（camelCase）→ sessionID → state.output 内
 * `<task id="...">` XML。
 */
export interface SubAgentBlock {
  kind: 'subagent'
  key: string
  part: RawPart
  /** state.input.subagent_type ?? state.input.agent（skeleton 白名单投影）。 */
  agentName: string | null
  /** state.input.description。 */
  description: string | null
  /** 子会话 id（提取链见类型注释）；无 → null（卡仍显示但不可点）。 */
  sessionId: string | null
  /** state.status === 'running'。 */
  running: boolean
  /** part.state.status 原值透传。 */
  status: string
}

export type RenderBlock =
  | ConversationBlock
  | ReasoningBlock
  | ToolRunBlock
  | TagBlock
  | FrameworkNoticeBlock
  | SubAgentBlock

export type PartClass =
  | { kind: 'conversation'; omitted?: ExpandRef }
  | { kind: 'reasoning'; omitted?: ExpandRef }
  | { kind: 'tool'; category: ToolCategory }
  | { kind: 'subagent' }
  | { kind: 'hidden' }
  | { kind: 'tag' }

const READ_TOOLS = new Set(['read', 'glob', 'grep'])
const EDIT_TOOLS = new Set(['write', 'edit'])

/* ---------------------------------------------------------------------------
 * 框架注入通知解析（需求 1）——纯函数，role 门控在 buildRenderBlocks。
 * ------------------------------------------------------------------------- */

/** 折叠态副标题截断长度（ocdroid CompletedTaskCard 规格）。 */
export const NOTICE_SUBTITLE_LIMIT = 50

/** task 通知 XML 开标签（`<task id=".." state="..">`；id/state 属性可乱序）。 */
const TASK_OPEN_TAG_RE = /^<task\b([^>]*)>/
const TASK_CLOSE_TAG = '</task>'
const TASK_SUMMARY_RE = /<summary>([\s\S]*?)<\/summary>/
const TASK_RESULT_RE = /<task_result>([\s\S]*?)<\/task_result>/
/** 跨会话通知首行：`[session_notify v=1 from=ses_... ts=...]`。 */
const SESSION_NOTIFY_RE = /^\[session_notify v=\d+ from=(ses_\S+) ts=(\S+)\]/
/** task tool part 的 output XML 中的子会话 id。 */
const TASK_XML_ID_RE = /<task\b[^>]*\bid="([^"]+)"/

function attrValue(attrs: string, name: string): string | null {
  const match = attrs.match(new RegExp(`\\s${name}="([^"]*)"`))
  return match === null ? null : match[1]!
}

function firstNonEmptyLine(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed
  }
  return ''
}

/** 首非空行截 50 字符（折叠态副标题/标题共用）。 */
function clipLine(text: string): string {
  const line = firstNonEmptyLine(text)
  return line.length <= NOTICE_SUBTITLE_LIMIT
    ? line
    : `${line.slice(0, NOTICE_SUBTITLE_LIMIT)}…`
}

/** FrameworkNoticeBlock 的净荷字段（key 由 buildRenderBlocks 分配）。 */
export interface FrameworkNoticeFields {
  noticeKind: 'task' | 'notify'
  refId: string | null
  state: string | null
  ts: string | null
  title: string
  subtitle: string
  body: string
}

/**
 * user text → 框架通知字段（纯函数）。两类模式（均要求文本以标记开头）：
 *  - task 完成通知 XML：需开标签（含 id+state 属性）与闭合标签；summary /
 *    task_result 均可缺省（body = task_result ?? summary）。
 *  - 跨会话通知首行：from 必须形如 ses_*；正文 = 首行后全部。
 * 不命中 → null（调用方严格回退普通渲染，零回归）。
 */
export function parseFrameworkNoticeText(text: string): FrameworkNoticeFields | null {
  const open = text.match(TASK_OPEN_TAG_RE)
  if (open !== null) {
    // 未闭合（截断/伪造）→ 回退普通渲染。
    if (!text.includes(TASK_CLOSE_TAG)) return null
    const id = attrValue(open[1]!, 'id')
    const state = attrValue(open[1]!, 'state')
    if (id === null || state === null) return null
    const summary = text.match(TASK_SUMMARY_RE)?.[1]?.trim() ?? ''
    const result = text.match(TASK_RESULT_RE)?.[1]?.trim() ?? ''
    const body = result !== '' ? result : summary
    return {
      noticeKind: 'task',
      refId: id,
      state,
      ts: null,
      title: 'task complete',
      subtitle: clipLine(summary),
      body,
    }
  }
  const notify = text.match(SESSION_NOTIFY_RE)
  if (notify !== null) {
    const newline = text.indexOf('\n')
    const body = newline === -1 ? '' : text.slice(newline + 1).trim()
    return {
      noticeKind: 'notify',
      refId: notify[1]!,
      state: null,
      ts: notify[2]!,
      title: '跨会话通知',
      subtitle: clipLine(body),
      body,
    }
  }
  return null
}

/* ---------------------------------------------------------------------------
 * 子 agent 派发字段提取（需求 2）。
 * ------------------------------------------------------------------------- */

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
}

function strOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** SubAgentBlock 的净荷字段（key 由 buildRenderBlocks 分配）。 */
export interface SubAgentFields {
  agentName: string | null
  description: string | null
  sessionId: string | null
  running: boolean
  /** part.state.status 原值透传（'success'|'error'|'running'|'pending'）。 */
  status: string
}

/** 用户消息的显示文本：首个 text part 的原文（T10 ux-batch-d #13 撤回 preview 源）。
 *  无 text part / parts 缺失 → 空串。 */
export function userTextOf(m: MessageSkeleton): string {
  const parts = Array.isArray(m.parts) ? m.parts : []
  const first = parts.find((p) => (p as { type?: unknown }).type === 'text') as { text?: unknown } | undefined
  return typeof first?.text === 'string' ? first.text : ''
}

/** task tool part 的子会话 id：metadata.sessionId（camelCase 优先）→ sessionID
 *  → state.output 内 `<task id="...">` XML（服务器在 task 启动后写回）。 */
export function sessionRefOf(part: RawPart): string | null {  const state = recordOf(part['state'])
  const metadata = recordOf(state['metadata'])
  const fromMeta = strOf(metadata['sessionId']) ?? strOf(metadata['sessionID'])
  if (fromMeta !== null) return fromMeta
  const output = strOf(state['output'])
  if (output === null) return null
  const match = output.match(TASK_XML_ID_RE)
  return match === null ? null : match[1]!
}

/** task tool part → SubAgentCard 字段（agentName：subagent_type 优先于 agent）。 */
export function subAgentFieldsOf(part: RawPart): SubAgentFields {
  const state = recordOf(part['state'])
  const input = recordOf(state['input'])
  const rawStatus = strOf(state['status'])
  return {
    agentName: strOf(input['subagent_type']) ?? strOf(input['agent']),
    description: strOf(input['description']),
    sessionId: sessionRefOf(part),
    running: rawStatus === 'running',
    status: rawStatus ?? 'pending',
  }
}

function usablePartExpandRef(candidate: unknown, category: ExpandCategory): candidate is ExpandRef {
  const item = candidate as Partial<ExpandRef>
  return item.category === category &&
    typeof item.messageID === 'string' &&
    typeof item.partID === 'string' && item.partID !== '' &&
    typeof item.href === 'string'
}

/** part 分类（纯函数；形状判定见文件头注释）。 */
export function classifyPart(part: RawPart): PartClass {
  const type = typeof part['type'] === 'string' ? (part['type'] as string) : ''
  if (type === 'text') {
    const ref = Array.isArray(part['expandRefs'])
      ? (part['expandRefs'] as unknown[]).find((candidate): candidate is ExpandRef => {
          return usablePartExpandRef(candidate, 'part_text')
        })
      : undefined
    // null без ref 仍 fail-closed；null + part_text ref 是合法 thin 投影。
    if (typeof part['text'] === 'string') return { kind: 'conversation' }
    return ref === undefined ? { kind: 'tag' } : { kind: 'conversation', omitted: ref }
  }
  if (type === 'reasoning') {
    const ref = Array.isArray(part['expandRefs'])
      ? (part['expandRefs'] as unknown[]).find((candidate): candidate is ExpandRef => {
          return usablePartExpandRef(candidate, 'part_reasoning')
        })
      : undefined
    return { kind: 'reasoning', ...(ref === undefined ? {} : { omitted: ref }) }
  }
  if (type === 'question' || type === 'step-start' || type === 'step-finish') {
    return { kind: 'hidden' }
  }
  if (type === 'patch') return { kind: 'tool', category: 'EDITS' }
  if (type === 'tool') {
    const tool = typeof part['tool'] === 'string' ? (part['tool'] as string) : ''
    if (tool === 'question') return { kind: 'hidden' }
    if (tool === 'task') return { kind: 'subagent' }
    if (READ_TOOLS.has(tool)) return { kind: 'tool', category: 'READS' }
    if (EDIT_TOOLS.has(tool)) return { kind: 'tool', category: 'EDITS' }
    if (tool === 'bash') return { kind: 'tool', category: 'SHELL' }
    if (tool === 'todowrite') return { kind: 'tool', category: 'CONTROL' }
    return { kind: 'tool', category: 'OTHER' }
  }
  return { kind: 'tag' }
}

export interface BuildBlocksOptions {
  /**
   * 所属消息 id（cardKey 组成部分）。null = 消息无 id → 全部平铺不折叠：
    * 展开记忆仅对跨分页稳定的键启用（rev 修复 MAJOR-1——idx 回退键在 prepend
    * 后漂移会导致展开记忆丢失/串键，故无 id 时禁用卡片展开分组）。
   */
  messageId: string | null
  /** Message-level references (for categories projected on info). */
  expandRefs?: ExpandRef[]
  /**
   * 所属消息角色（'user' | 'assistant' | ...）。'user' 时启用框架注入通知
   * 检测（task XML / session_notify 首行）；其余角色跳过（assistant 同形
   * 文本保持 conversation，零回归）。
   */
  role?: string
}

function refsOf(part: RawPart, messageRefs: ExpandRef[] = []): ExpandRef[] {
  const own = Array.isArray(part['expandRefs']) ? part['expandRefs'] : []
  return [...own, ...messageRefs].filter(
    (ref): ref is ExpandRef =>
      typeof ref === 'object' && ref !== null &&
      typeof (ref as unknown as Record<string, unknown>)['category'] === 'string' &&
      typeof (ref as unknown as Record<string, unknown>)['messageID'] === 'string' &&
      typeof (ref as unknown as Record<string, unknown>)['href'] === 'string' &&
      // skeleton.py:_emit_expand_refs only emits part refs with a truthy id.
      ((ref as unknown as Record<string, unknown>)['category'] === 'info_summary_diffs' ||
        (typeof (ref as unknown as Record<string, unknown>)['partID'] === 'string' &&
          (ref as unknown as Record<string, unknown>)['partID'] !== '')),
  )
}

/** A ref is actionable only when the projected field is actually omitted. */
export function omittedRefForPart(part: RawPart, messageRefs: ExpandRef[] = []): ExpandRef | undefined {
  const refs = refsOf(part, messageRefs)
  const type = part['type']
  const category: ExpandCategory | undefined =
    type === 'text' ? 'part_text' : type === 'reasoning' ? 'part_reasoning' : undefined
  if (category !== undefined && part['text'] === null) {
    return refs.find((ref) => ref.category === category)
  }
  const state = typeof part['state'] === 'object' && part['state'] !== null
    ? (part['state'] as Record<string, unknown>)
    : {}
  const fieldByCategory: Partial<Record<ExpandCategory, string>> = {
    part_state_output: 'output',
    part_state_error: 'error',
    part_state_input_full: 'input',
    part_state_metadata_full: 'metadata',
    part_state_attachments: 'attachments',
  }
  for (const ref of refs) {
    const field = fieldByCategory[ref.category]
    if (field !== undefined && state[field] === null) return ref
    if (ref.category === 'part_url' && part['url'] === null) return ref
    if (ref.category === 'part_source' && part['source'] === null) return ref
    if (ref.category === 'part_snapshot' && part['snapshot'] === null) return ref
  }
  return undefined
}

/** part 的稳定 id（string 非空）；无 id → null（不参与折叠分组）。 */
function stablePartId(part: RawPart): string | null {
  const id = part['id']
  return typeof id === 'string' && id !== '' ? id : null
}

/**
 * thin placeholder 判定：按 part ID 前缀（PLACEHOLDER_PART_PREFIX），先于
 * type 分类——rev 修复 BLOCKER-1：协议允许无 type/text 的占位 part
 * （useMessages.test.ts fixture：`{id:'thin_placeholder_x',messageID}`），
 * 按 type==='text' 判定会把它落成 [part] 弱标签，丢失「[未展开消息]+加载
 * 全文」展开入口。
 */
export function isPlaceholderPart(part: RawPart): boolean {
  const id = stablePartId(part)
  return id !== null && id.startsWith(PLACEHOLDER_PART_PREFIX)
}

/**
 * parts → RenderBlock[]（纯函数）。顺序保持 part 顺序；隐藏 part 不产生
 * 可见块也不打断折叠段（无可见的顺序变化）。
 */
export function buildRenderBlocks(parts: RawPart[], opts: BuildBlocksOptions): RenderBlock[] {
  const blocks: RenderBlock[] = []

  /** 卡片级展开态键（需求①）：part id 优先（跨分页稳定），回退消息内索引。 */
  const cardKeyOf = (part: RawPart, i: number): string =>
    `${opts.messageId ?? 'msg'}|${stablePartId(part) ?? `i${i}`}`

  parts.forEach((part, i) => {
    // BLOCKER-1（rev 修复）：占位判定按 ID 前缀且先于 type 分类——协议允许
    // 无 type/text 的占位 part，按 type 判定会落 Tag 弱标签丢展开入口。
    if (isPlaceholderPart(part)) {
      blocks.push({
        kind: 'conversation',
        key: `text-${i}`,
        text: typeof part['text'] === 'string' ? (part['text'] as string) : '',
        placeholder: true,
        cardKey: cardKeyOf(part, i),
      })
      return
    }
    const omitted = omittedRefForPart(part, opts.expandRefs)
    // 需求 1：user 角色 text part 命中框架注入模式 → FrameworkNotice 块。
    if (opts.role === 'user' && part['type'] === 'text' && typeof part['text'] === 'string') {
      const notice = parseFrameworkNoticeText(part['text'] as string)
      if (notice !== null) {
        blocks.push({ kind: 'framework-notice', key: `notice-${i}`, ...notice })
        return
      }
    }
    const classified = classifyPart(part)
    // Message-level refs are also valid for thin projections; let the build
    // stage promote the otherwise fail-closed text tag when the ref proves it.
    const cls: PartClass = classified.kind === 'tag' && omitted?.category === 'part_text'
      ? { kind: 'conversation', omitted }
      : classified
    switch (cls.kind) {
      case 'hidden':
        return
      case 'conversation':
        blocks.push({
          kind: 'conversation',
          key: `text-${i}`,
          text: part['text'] as string,
          placeholder: false,
          cardKey: cardKeyOf(part, i),
          ...(omitted === undefined ? (cls.omitted === undefined ? {} : { omitted: cls.omitted }) : { omitted }),
        })
        return
      case 'reasoning':
        blocks.push({
          kind: 'reasoning',
          key: `think-${i}`,
          part,
          cardKey: cardKeyOf(part, i),
          ...(omitted === undefined ? {} : { omitted }),
        })
        return
      case 'tag':
        blocks.push({
          kind: 'tag',
          key: `tag-${i}`,
          text: `[${typeof part['type'] === 'string' ? (part['type'] as string) : 'part'}]`,
        })
        return
      case 'tool': {
        blocks.push({
          kind: 'tool-run',
          key: `tool-${i}`,
          part,
          category: cls.category,
          cardKey: cardKeyOf(part, i),
        })
        return
      }
      case 'subagent': {
        blocks.push({ kind: 'subagent', key: `agent-${i}`, part, ...subAgentFieldsOf(part) })
        return
      }
    }
  })
  return blocks
}

// countCategories / partIsRunning 已移除（Lane F2）。

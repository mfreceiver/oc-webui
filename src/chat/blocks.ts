/**
 * src/chat/blocks.ts —— M4B（m4-plan §3）卡片折叠分组器。
 *
 * 纯函数 buildRenderBlocks(parts, opts)：把一条消息的 parts 拍平为渲染块序列：
 *   - Conversation：text part（占位/直渲 markdown/纯文本，行为与既有渲染段一致）
 *   - Reasoning：reasoning part（THINKING 卡片）——硬缝：总是独立块，打断折叠段
 *   - ToolRun：单个 tool part（task 等不折叠工具；或长度 1 的折叠段）
 *   - Fold：连续可折叠 tool part ≥2 的分组（条 = 类别 icon + 计数，无文字标题）
 *   - Tag：其余 part（step-start/step-finish/file 等）渲染 `[type]` 弱标签
 * question part（type=question 或 tool 名 question）隐藏——卡片通道
 * （PendingCards）已有呈现，消息流内不重复。
 *
 * 类别 classifyPart（part 形状以 sidecar thin skeleton 投影为准——
 * oc-slimapi skeleton.py：tool part 的工具名在顶层 `tool` 字段，输入在
 * `state.input`（path/filePath/file_path/command/... 白名单），状态在
 * `state.status`）：read/glob/grep→READS；write/edit→EDITS；bash→SHELL；
 * todowrite→CONTROL；task→OTHER（独立 ToolRun 不折叠）；未知 tool→OTHER
 * （保守折叠，防时间线爆炸）；patch part（apply_patch 投影，files[]+
 * state.metadata.diffStats）→EDITS。
 *
 * user 轮硬缝天然成立：不同消息是不同 parts 流，grouper 只在单消息内分组；
 * 消息内硬缝 = text part 与 reasoning part（flush 折叠段）。
 *
 * 折叠展开记忆：模块级 Set（key = foldKey = `${messageId}|${首 part id}`）——
 * 组件重建不重置（ocdroid 模式 §1）。live 流不经过本模块（useTokenStream
 * liveParts 走既有直渲路径），折叠只作用于已完成消息的 parts 渲染管线。
 */
import { ref } from 'vue'
import { PLACEHOLDER_PART_PREFIX, type MessageSkeleton } from '../api/protocol'

/** thin skeleton 投影的 part（宽松透传：{ id?, [key: string]: unknown }）。 */
export type RawPart = MessageSkeleton['parts'][number]

export type FoldCategory = 'READS' | 'EDITS' | 'SHELL' | 'THINKING' | 'CONTROL' | 'OTHER'

/** 折叠条/卡片类别 icon（无文字标题——ocdroid §1 模式）。 */
export const CATEGORY_ICONS: Record<FoldCategory, string> = {
  READS: '▤',
  EDITS: '✎',
  SHELL: '❯',
  THINKING: '◌',
  CONTROL: '☑',
  OTHER: '⚙',
}

export const CATEGORY_LABELS: Record<FoldCategory, string> = {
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
  /** 已验证为 string 的 text part 文本（分类时收窄）。 */
  text: string
  /** thin_placeholder_* part（占位行 + 加载全文按钮）。 */
  placeholder: boolean
}

export interface ReasoningBlock {
  kind: 'reasoning'
  key: string
  part: RawPart
}

export interface ToolRunBlock {
  kind: 'tool-run'
  key: string
  part: RawPart
  category: FoldCategory
}

export interface FoldEntry {
  part: RawPart
  category: FoldCategory
}

export interface FoldBlock {
  kind: 'fold'
  key: string
  /** 展开记忆键：`${messageId}|${首 part id}`（缺 id 回退索引）。 */
  foldKey: string
  entries: FoldEntry[]
  /** 折叠条计数（按类别）。 */
  counts: Partial<Record<FoldCategory, number>>
}

export interface TagBlock {
  kind: 'tag'
  key: string
  text: string
}

export type RenderBlock = ConversationBlock | ReasoningBlock | ToolRunBlock | FoldBlock | TagBlock

export type PartClass =
  | { kind: 'conversation' }
  | { kind: 'reasoning' }
  | { kind: 'tool'; category: FoldCategory; foldable: boolean }
  | { kind: 'hidden' }
  | { kind: 'tag' }

const READ_TOOLS = new Set(['read', 'glob', 'grep'])
const EDIT_TOOLS = new Set(['write', 'edit'])

/** part 分类（纯函数；形状判定见文件头注释）。 */
export function classifyPart(part: RawPart): PartClass {
  const type = typeof part['type'] === 'string' ? (part['type'] as string) : ''
  if (type === 'text') {
    // 文本非 string（异常形状）降级为 [text] 弱标签，与既有渲染段行为一致。
    return typeof part['text'] === 'string' ? { kind: 'conversation' } : { kind: 'tag' }
  }
  if (type === 'reasoning') return { kind: 'reasoning' }
  if (type === 'question') return { kind: 'hidden' }
  if (type === 'patch') return { kind: 'tool', category: 'EDITS', foldable: true }
  if (type === 'tool') {
    const tool = typeof part['tool'] === 'string' ? (part['tool'] as string) : ''
    if (tool === 'question') return { kind: 'hidden' }
    if (tool === 'task') return { kind: 'tool', category: 'OTHER', foldable: false }
    if (READ_TOOLS.has(tool)) return { kind: 'tool', category: 'READS', foldable: true }
    if (EDIT_TOOLS.has(tool)) return { kind: 'tool', category: 'EDITS', foldable: true }
    if (tool === 'bash') return { kind: 'tool', category: 'SHELL', foldable: true }
    if (tool === 'todowrite') return { kind: 'tool', category: 'CONTROL', foldable: true }
    return { kind: 'tool', category: 'OTHER', foldable: true }
  }
  return { kind: 'tag' }
}

export interface BuildBlocksOptions {
  /** 所属消息 id（foldKey 组成部分；缺省由调用方给稳定回退如行 key）。 */
  messageId: string
}

/**
 * parts → RenderBlock[]（纯函数）。顺序保持 part 顺序；隐藏 part 不产生
 * 可见块也不打断折叠段（无可见的顺序变化）。
 */
export function buildRenderBlocks(parts: RawPart[], opts: BuildBlocksOptions): RenderBlock[] {
  const blocks: RenderBlock[] = []
  let buffer: FoldEntry[] = []
  let bufferStart = 0

  const flush = (): void => {
    if (buffer.length === 0) return
    if (buffer.length >= 2) {
      const first = buffer[0]!.part
      const firstId = first['id']
      const idKey =
        typeof firstId === 'string' && firstId !== '' ? firstId : `idx${bufferStart}`
      blocks.push({
        kind: 'fold',
        key: `fold-${bufferStart}`,
        foldKey: `${opts.messageId}|${idKey}`,
        entries: buffer,
        counts: countCategories(buffer),
      })
    } else {
      blocks.push({
        kind: 'tool-run',
        key: `tool-${bufferStart}`,
        part: buffer[0]!.part,
        category: buffer[0]!.category,
      })
    }
    buffer = []
  }

  parts.forEach((part, i) => {
    const cls = classifyPart(part)
    switch (cls.kind) {
      case 'hidden':
        return
      case 'conversation':
        flush()
        blocks.push({
          kind: 'conversation',
          key: `text-${i}`,
          text: part['text'] as string,
          placeholder:
            typeof part['id'] === 'string' &&
            (part['id'] as string).startsWith(PLACEHOLDER_PART_PREFIX),
        })
        return
      case 'reasoning':
        flush()
        blocks.push({ kind: 'reasoning', key: `think-${i}`, part })
        return
      case 'tag':
        flush()
        blocks.push({
          kind: 'tag',
          key: `tag-${i}`,
          text: `[${typeof part['type'] === 'string' ? (part['type'] as string) : 'part'}]`,
        })
        return
      case 'tool': {
        if (!cls.foldable) {
          // task 等独立工具：独立 ToolRun，打断折叠段。
          flush()
          blocks.push({ kind: 'tool-run', key: `tool-${i}`, part, category: cls.category })
          return
        }
        if (buffer.length === 0) bufferStart = i
        buffer.push({ part, category: cls.category })
        return
      }
    }
  })
  flush()
  return blocks
}

function countCategories(entries: FoldEntry[]): Partial<Record<FoldCategory, number>> {
  const counts: Partial<Record<FoldCategory, number>> = {}
  for (const entry of entries) {
    counts[entry.category] = (counts[entry.category] ?? 0) + 1
  }
  return counts
}

/* ---------------------------------------------------------------------------
 * 折叠展开记忆（模块级 Set + ref 替换触发依赖更新；跨组件重建保持）。
 * ------------------------------------------------------------------------- */

const expandedFoldKeys = ref<ReadonlySet<string>>(new Set<string>())

export function isFoldExpanded(foldKey: string): boolean {
  return expandedFoldKeys.value.has(foldKey)
}

export function toggleFold(foldKey: string): void {
  const next = new Set<string>(expandedFoldKeys.value)
  if (next.has(foldKey)) {
    next.delete(foldKey)
  } else {
    next.add(foldKey)
  }
  expandedFoldKeys.value = next
}

/** 测试辅助：清空展开记忆（隔离用例；生产代码不得调用）。 */
export function resetFoldExpansionForTests(): void {
  expandedFoldKeys.value = new Set<string>()
}

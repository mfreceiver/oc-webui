import type { JsonObject, MessagePart, PartFile } from '../api/contracts'
import type { PartEntity, ToolCategory } from './domain'
import { normalizeSubagentPart, normalizeToolStatus, type ToolCardStatus } from './normalizer'

export type UiPartPhase = 'live' | 'settled'

interface UiPartBase {
  id: string
  messageID: string
  phase: UiPartPhase
}

export interface TextUiPart extends UiPartBase {
  kind: 'text' | 'reasoning'
  text: string
}

export interface ToolUiPart extends UiPartBase {
  kind: 'tool'
  toolName: string
  toolCategory: ToolCategory
  state: JsonObject | null
}

export interface SubagentUiPart extends UiPartBase {
  kind: 'subagent'
  agentName: string
  description: string
  sessionID: string | null
  status: ToolCardStatus
  summary: string
  result: string
  durationMs: number | null
}

export interface FrameworkNoticeUiPart extends UiPartBase {
  kind: 'frameworkNotice'
  noticeKind: 'task' | 'notify'
  refID: string | null
  status: ToolCardStatus | null
  timestamp: string | null
  title: string
  subtitle: string
  body: string
}

export interface PatchUiPart extends UiPartBase {
  kind: 'patch'
  files: readonly PartFile[]
  filesTotal: number | null
  state: JsonObject | null
}

export interface QuestionUiPart extends UiPartBase {
  kind: 'question'
  state: JsonObject | null
}

export interface StepUiPart extends UiPartBase {
  kind: 'step'
  state: JsonObject | null
}

export interface UnknownUiPart extends UiPartBase {
  kind: 'unknown'
  wireType: string
  raw: MessagePart
}

export type UiPart =
  | TextUiPart
  | ToolUiPart
  | SubagentUiPart
  | FrameworkNoticeUiPart
  | PatchUiPart
  | QuestionUiPart
  | StepUiPart
  | UnknownUiPart

const THIN_PLACEHOLDER_PREFIX = 'thin_placeholder_'

const TASK_OPEN_TAG_RE = /^<task\b([^>]*)>/
const TASK_CLOSE_TAG = '</task>'
const TASK_SUMMARY_RE = /<summary>([\s\S]*?)<\/summary>/
const TASK_RESULT_RE = /<task_result>([\s\S]*?)<\/task_result>/
const SESSION_NOTIFY_RE = /^\[session_notify v=\d+ from=(ses_\S+) ts=(\S+)\]/

function clipFirstLine(value: string): string {
  const line = value.split('\n').map((entry) => entry.trim()).find(Boolean) ?? ''
  return line.length > 50 ? `${line.slice(0, 49)}…` : line
}

export function parseFrameworkNoticeText(text: string): Omit<FrameworkNoticeUiPart, keyof UiPartBase> | null {
  const open = text.match(TASK_OPEN_TAG_RE)
  if (open !== null) {
    if (!text.includes(TASK_CLOSE_TAG)) return null
    const attributes = open[1] ?? ''
    const id = attributes.match(/\bid="([^"]+)"/)?.[1]
    const state = attributes.match(/\bstate="([^"]+)"/)?.[1]
    if (id === undefined || state === undefined) return null
    const summary = text.match(TASK_SUMMARY_RE)?.[1]?.trim() ?? ''
    const result = text.match(TASK_RESULT_RE)?.[1]?.trim() ?? ''
    return {
      kind: 'frameworkNotice', noticeKind: 'task', refID: id, status: normalizeToolStatus(state),
      timestamp: null, title: 'task complete', subtitle: clipFirstLine(summary), body: result || summary,
    }
  }
  const notify = text.match(SESSION_NOTIFY_RE)
  if (notify !== null) {
    const firstBreak = text.indexOf('\n')
    const body = firstBreak >= 0 ? text.slice(firstBreak + 1).trim() : ''
    return {
      kind: 'frameworkNotice', noticeKind: 'notify', refID: notify[1] ?? null, status: null,
      timestamp: notify[2] ?? null, title: '跨会话通知', subtitle: clipFirstLine(body), body,
    }
  }
  return null
}

export function buildBlocks(
  parts: readonly PartEntity[],
  phase: UiPartPhase,
  role: 'user' | 'assistant' = 'assistant',
): readonly UiPart[] {
  return parts
    .filter((part) => !part.id.startsWith(THIN_PLACEHOLDER_PREFIX))
    .map((part): UiPart => {
      const base = { id: part.id, messageID: part.messageID, phase }
      if (part.kind === 'text' && role === 'user') {
        const notice = parseFrameworkNoticeText(part.text ?? '')
        if (notice !== null) return { ...base, ...notice }
      }
      switch (part.kind) {
        case 'text':
        case 'reasoning':
          return { ...base, kind: part.kind, text: part.text ?? '' }
        case 'tool': {
          const subagent = normalizeSubagentPart(part)
          if (subagent !== null) return { ...base, kind: 'subagent', ...subagent }
          return {
            ...base,
            kind: 'tool',
            toolName: part.toolName ?? 'Tool',
            toolCategory: part.toolCategory ?? 'other',
            state: part.state,
          }
        }
        case 'patch':
          return {
            ...base,
            kind: 'patch',
            files: part.files,
            filesTotal: part.filesTotal,
            state: part.state,
          }
        case 'question':
          return { ...base, kind: 'question', state: part.state }
        case 'step':
          return { ...base, kind: 'step', state: part.state }
        case 'unknown':
          return { ...base, kind: 'unknown', wireType: part.wireType, raw: part.raw }
      }
    })
}

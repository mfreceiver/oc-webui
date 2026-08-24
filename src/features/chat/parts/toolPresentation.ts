import type { ToolUiPart } from '../../../state/blocks'
import { normalizeToolStatus, type ToolCardStatus } from '../../../state/normalizer'

export interface ToolDetailRow {
  label: string
  value: string
  code?: boolean
}

export interface ToolFileDetail {
  path: string
  additions: number | null
  deletions: number | null
}

export interface ToolTodoDetail {
  content: string
  status: string
}

export interface ToolCardViewModel {
  title: string
  summary: string
  status: ToolCardStatus
  durationMs: number | null
  rows: readonly ToolDetailRow[]
  files: readonly ToolFileDetail[]
  todos: readonly ToolTodoDetail[]
  error: string
  output: string
}

type ViewModelBuilder = (part: ToolUiPart, context: ToolContext) => ToolCardViewModel

interface ToolContext {
  state: Record<string, unknown>
  input: Record<string, unknown>
  metadata: Record<string, unknown>
  status: ToolCardStatus
  durationMs: number | null
  error: string
  output: string
}

function objectOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function stringOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    const text = stringOf(value)
    if (text) return text
  }
  return ''
}

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    const number = numberOf(value)
    if (number !== null) return number
  }
  return null
}

function durationOf(state: Record<string, unknown>, metadata: Record<string, unknown>): number | null {
  const direct = firstNumber(metadata.duration_ms, metadata.durationMs, state.duration_ms, state.durationMs, metadata.duration, state.duration)
  if (direct !== null) return direct
  const time = objectOf(state.time ?? metadata.time)
  const start = firstNumber(time.start, time.startedAt, time.started_at)
  const end = firstNumber(time.end, time.completedAt, time.completed_at)
  return start !== null && end !== null && end >= start ? end - start : null
}

function firstLine(value: string): string {
  return value.split(/\r?\n/, 1)[0]?.trim() ?? ''
}

function clip(value: string, limit = 100): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
}

function joinSummary(...values: Array<string | null>): string {
  return values.filter((value): value is string => Boolean(value)).join(' · ')
}

function pathOf(input: Record<string, unknown>): string {
  return firstString(input.path, input.filePath, input.file_path)
}

function diffStats(metadata: Record<string, unknown>): { additions: number; deletions: number; files: number | null } | null {
  const stats = objectOf(metadata.diffStats ?? metadata.diff_stats)
  const additions = firstNumber(stats.additions, metadata.additions)
  const deletions = firstNumber(stats.deletions, metadata.deletions)
  const files = firstNumber(stats.files, metadata.fileCount, metadata.filesTotal)
  if (additions === null && deletions === null && files === null) return null
  return { additions: additions ?? 0, deletions: deletions ?? 0, files }
}

function fileDetails(metadata: Record<string, unknown>, fallbackPath: string): readonly ToolFileDetail[] {
  const rawFiles = Array.isArray(metadata.files) ? metadata.files : []
  const files = rawFiles.flatMap((value): ToolFileDetail[] => {
    const file = objectOf(value)
    const path = firstString(file.path, file.filePath, file.file_path)
    if (!path) return []
    return [{ path, additions: numberOf(file.additions), deletions: numberOf(file.deletions) }]
  })
  if (files.length > 0 || !fallbackPath) return files
  const stats = diffStats(metadata)
  return [{ path: fallbackPath, additions: stats?.additions ?? null, deletions: stats?.deletions ?? null }]
}

function todosOf(input: Record<string, unknown>): readonly ToolTodoDetail[] {
  if (!Array.isArray(input.todos)) return []
  return input.todos.flatMap((value): ToolTodoDetail[] => {
    const todo = objectOf(value)
    const content = firstString(todo.content, todo.text, todo.title)
    if (!content) return []
    return [{ content, status: firstString(todo.status) || 'pending' }]
  })
}

function base(part: ToolUiPart, context: ToolContext, summary: string, rows: readonly ToolDetailRow[] = []): ToolCardViewModel {
  return {
    title: part.toolName,
    summary: clip(summary || part.toolName),
    status: context.status,
    durationMs: context.durationMs,
    rows,
    files: [],
    todos: [],
    error: context.error,
    output: context.output,
  }
}

function readViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const path = pathOf(context.input)
  const lineCount = firstNumber(context.metadata.lineCount, context.metadata.lines, context.metadata.readCount)
  return base(part, context, joinSummary(path, lineCount === null ? null : `${lineCount} lines`), path ? [{ label: 'Path', value: path, code: true }] : [])
}

function searchViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const pattern = firstString(context.input.pattern, context.input.query)
  const path = pathOf(context.input)
  const hits = firstNumber(context.metadata.matches, context.metadata.hits, context.metadata.count, context.state.matches)
  return base(part, context, joinSummary(pattern || path, hits === null ? null : `${hits} hits`), [
    ...(pattern ? [{ label: 'Pattern', value: pattern, code: true }] : []),
    ...(path ? [{ label: 'Path', value: path, code: true }] : []),
  ])
}

function editViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const path = pathOf(context.input)
  const stats = diffStats(context.metadata)
  return {
    ...base(part, context, joinSummary(path, stats === null ? null : `+${stats.additions} -${stats.deletions}`), path ? [{ label: 'Path', value: path, code: true }] : []),
    files: fileDetails(context.metadata, path),
  }
}

function writeViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const path = pathOf(context.input)
  const bytes = firstNumber(context.metadata.bytesWritten, context.metadata.bytes, context.metadata.size)
  return base(part, context, joinSummary(path, bytes === null ? null : `${bytes} bytes`), path ? [{ label: 'Path', value: path, code: true }] : [])
}

function executeViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const command = firstString(context.input.command, context.input.cmd)
  const exitCode = firstNumber(context.metadata.exitCode, context.metadata.exit_code, context.state.exitCode, context.state.exit_code)
  return base(part, context, joinSummary(firstLine(command), exitCode === null ? null : `exit ${exitCode}`), [
    ...(command ? [{ label: 'Command', value: command, code: true }] : []),
    ...(exitCode === null ? [] : [{ label: 'Exit code', value: String(exitCode) }]),
  ])
}

function delegateViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const agent = firstString(context.input.subagent_type, context.input.agent)
  const description = firstString(context.input.description, context.input.prompt)
  return base(part, context, joinSummary(agent, description), [
    ...(agent ? [{ label: 'Agent', value: agent }] : []),
    ...(description ? [{ label: 'Task', value: description }] : []),
  ])
}

function primaryInput(input: Record<string, unknown>): { label: string; value: string } | null {
  for (const key of ['taskID', 'taskId', 'id', 'path', 'description', 'reason', 'query', 'pattern']) {
    const value = firstString(input[key])
    if (value) return { label: key, value }
  }
  for (const [key, value] of Object.entries(input)) {
    const text = typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
    if (text) return { label: key, value: text }
  }
  return null
}

function otherViewModel(part: ToolUiPart, context: ToolContext): ToolCardViewModel {
  const todos = todosOf(context.input)
  if (part.toolName.toLowerCase().includes('todo') && todos.length > 0) {
    return { ...base(part, context, `${todos.length} todos`), todos }
  }
  const primary = primaryInput(context.input)
  return base(part, context, joinSummary(part.toolName, primary?.value ?? context.output), primary ? [{ label: primary.label, value: primary.value }] : [])
}

export const TOOL_VIEW_MODEL_BUILDERS: Readonly<Record<ToolUiPart['toolCategory'], ViewModelBuilder>> = {
  read: readViewModel,
  search: searchViewModel,
  edit: editViewModel,
  write: writeViewModel,
  execute: executeViewModel,
  delegate: delegateViewModel,
  other: otherViewModel,
}

export function buildToolCardViewModel(part: ToolUiPart): ToolCardViewModel {
  const state = objectOf(part.state)
  const input = objectOf(state.input)
  const metadata = objectOf(state.metadata)
  const error = firstString(state.error, metadata.error)
  const rawStatus = normalizeToolStatus(state.status)
  const status = error ? 'error' : rawStatus === 'pending' && part.phase === 'live' ? 'running' : rawStatus
  return TOOL_VIEW_MODEL_BUILDERS[part.toolCategory](part, {
    state,
    input,
    metadata,
    status,
    durationMs: durationOf(state, metadata),
    error,
    output: firstString(state.output, metadata.output),
  })
}

export function formatToolDuration(durationMs: number | null): string {
  if (durationMs === null) return ''
  return durationMs < 1000 ? `${Math.round(durationMs)}ms` : `${(durationMs / 1000).toFixed(1)}s`
}

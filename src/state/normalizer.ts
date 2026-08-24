import type {
  JsonObject,
  MessagePart,
  MessageSkeleton,
  MessagesResult,
  PermissionEntry,
  QuestionEntry,
  QuestionInfo,
  QuestionOption,
} from '../api/contracts'
import type { ControlEvent } from '../sse'
import type {
  AuthorityMessageNormalizeContext,
  AuthorityNormalizeContext,
  DomainEvent,
  MessageEntity,
  PartEntity,
  PartKind,
  ToolCategory,
} from './domain'

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringValue(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' && value !== '' ? value : null
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

export interface TransportFailure {
  abort: boolean
  retryDelayMs: number | null
}

export function normalizeTransportFailure(error: unknown): TransportFailure {
  const source = record(error)
  if (source === null) return { abort: false, retryDelayMs: null }
  if (source['name'] === 'AbortError') return { abort: true, retryDelayMs: null }
  const retryAfterSeconds = source['retryAfterSeconds']
  if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
    return { abort: false, retryDelayMs: retryAfterSeconds * 1_000 }
  }
  const retryAfter = source['retryAfter']
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter >= 0) {
    return { abort: false, retryDelayMs: retryAfter >= 1_000 ? retryAfter : retryAfter * 1_000 }
  }
  return { abort: false, retryDelayMs: source['status'] === 503 ? 30_000 : null }
}

function partKind(type: string): PartKind {
  if (type === 'step-start' || type === 'step-finish') return 'step'
  if (type === 'text' || type === 'reasoning' || type === 'patch' || type === 'question' || type === 'step') {
    return type
  }
  if (type === 'tool' || type.startsWith('tool.') || type === 'task' || type === 'delegate' || type === 'agent') return 'tool'
  return 'unknown'
}

export type ToolCardStatus = 'success' | 'error' | 'running' | 'pending'

export function normalizeToolStatus(value: unknown): ToolCardStatus {
  if (typeof value !== 'string') return 'pending'
  switch (value.toLowerCase()) {
    case 'success':
    case 'completed':
    case 'complete':
    case 'done':
      return 'success'
    case 'error':
    case 'failed':
    case 'failure':
    case 'cancelled':
    case 'canceled':
      return 'error'
    case 'running':
    case 'active':
    case 'in_progress':
      return 'running'
    default:
      return 'pending'
  }
}

function finiteNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  }
  return null
}

function xmlText(source: string | null, tag: string): string | null {
  if (source === null) return null
  const match = source.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`))
  return match?.[1]?.trim() || null
}

function firstLine(value: string | null): string | null {
  return value?.split('\n').map((line) => line.trim()).find(Boolean) ?? null
}

export interface NormalizedSubagentPart {
  agentName: string
  description: string
  sessionID: string | null
  status: ToolCardStatus
  summary: string
  result: string
  durationMs: number | null
}

/** Defensive semantic extraction for task/delegate/agent tools. */
/** 视为「子代理派发」的工具名（精确匹配；task_status/task_output 等查询类不在此列）。 */
const SUBAGENT_TOOL_NAMES = new Set(['task', 'delegate', 'agent'])

export function normalizeSubagentPart(part: PartEntity): NormalizedSubagentPart | null {
  const toolName = part.toolName?.toLowerCase() ?? ''
  if (!SUBAGENT_TOOL_NAMES.has(toolName)) return null
  const state = record(part.state) ?? {}
  const input = record(state['input']) ?? {}
  const metadata = record(state['metadata']) ?? {}
  const output = typeof state['output'] === 'string' ? state['output'] : null
  const sessionFromXml = output?.match(/<task\b[^>]*\bid="([^"]+)"/)?.[1] ?? null
  const summary = stringValue(metadata, 'summary') ?? xmlText(output, 'summary') ?? firstLine(output) ?? ''
  const result = xmlText(output, 'task_result') ?? (output?.startsWith('<task') ? '' : output ?? '')
  return {
    agentName: stringValue(input, 'subagent_type') ?? stringValue(input, 'agent') ?? 'subagent',
    description: stringValue(input, 'description') ?? stringValue(input, 'prompt') ?? '',
    sessionID: stringValue(metadata, 'sessionId') ?? stringValue(metadata, 'sessionID') ?? sessionFromXml,
    status: normalizeToolStatus(state['status']),
    summary,
    result,
    durationMs: finiteNumber(metadata['durationMs'], metadata['duration_ms'], metadata['duration'], state['durationMs'], state['duration_ms']),
  }
}

function category(toolName: string | null): ToolCategory | null {
  if (toolName === null) return null
  const name = toolName.toLowerCase()
  if (name.includes('read')) return 'read'
  if (name.includes('grep') || name.includes('glob') || name.includes('search')) return 'search'
  if (name.includes('edit') || name.includes('patch')) return 'edit'
  if (name.includes('write')) return 'write'
  if (name.includes('bash') || name.includes('shell') || name.includes('exec')) return 'execute'
  if (SUBAGENT_TOOL_NAMES.has(name)) return 'delegate'
  return 'other'
}

export function normalizePart(part: MessagePart, ownership: 'rest' | 'stream' = 'rest'): PartEntity {
  const state = part.state ?? null
  const stateRecord = state === null ? null : state as Record<string, unknown>
  const partRecord = part as unknown as Record<string, unknown>
  const toolName = stringValue(partRecord, 'tool')
    ?? (stateRecord === null ? null : stringValue(stateRecord, 'tool') ?? stringValue(stateRecord, 'name'))
    ?? (part.type.startsWith('tool.') ? part.type.slice(5) : null)
    ?? (part.type === 'task' || part.type === 'delegate' || part.type === 'agent' ? part.type : null)
  return {
    id: part.id,
    sessionID: part.sessionID,
    messageID: part.messageID,
    kind: partKind(part.type),
    wireType: part.type,
    text: part.text ?? null,
    files: part.files ?? [],
    filesTotal: part.filesTotal ?? null,
    state,
    toolName,
    toolCategory: category(toolName),
    ownership,
    partEventRevision: null,
    raw: part,
  }
}

export function normalizeMessage(message: MessageSkeleton): MessageEntity {
  const parts: Record<string, PartEntity> = {}
  const partOrder: string[] = []
  for (const part of message.parts) {
    if (parts[part.id] === undefined) partOrder.push(part.id)
    parts[part.id] = normalizePart(part)
  }
  return {
    id: message.info.id,
    sessionID: message.info.sessionID,
    info: message.info,
    parts,
    partOrder,
    contentFingerprint: message.contentFingerprint ?? null,
    authority: 'rest',
    settled: message.info.time.completed !== undefined,
  }
}

export function normalizeMessagesResult(
  result: MessagesResult,
  context: AuthorityNormalizeContext,
): DomainEvent {
  const base = {
    directory: context.directory,
    sessionID: context.sessionID,
    operation: context.operation,
    requestClock: context.requestClock,
    policy: context.policy,
    items: result.items.map(normalizeMessage),
    nextSince: result.nextSince ?? null,
  }
  switch (result.kind) {
    case 'full':
      return { type: 'authority.full', ...base, nextCursor: result.nextCursor }
    case 'delta':
      return { type: 'authority.delta', ...base, removed: result.removed }
    case 'reset':
      return { type: 'authority.reset', ...base, nextCursor: result.nextCursor }
  }
}

export function normalizeAuthorityMessage(
  message: MessageSkeleton,
  context: AuthorityMessageNormalizeContext,
): DomainEvent {
  return {
    type: 'authority.message',
    directory: context.directory,
    sessionID: context.sessionID,
    operation: 'full',
    requestClock: context.requestClock,
    item: normalizeMessage(message),
  }
}

function questionOption(value: unknown): QuestionOption | null {
  const source = record(value)
  if (source === null) return null
  const label = stringValue(source, 'label')
  if (label === null) return null
  const result: QuestionOption = { label }
  const description = stringValue(source, 'description')
  if (description !== null) result.description = description
  return result
}

function questionInfo(value: unknown): QuestionInfo | null {
  const source = record(value)
  if (source === null) return null
  const question = stringValue(source, 'question')
  if (question === null) return null
  const options = Array.isArray(source['options'])
    ? source['options'].map(questionOption).filter((option): option is QuestionOption => option !== null)
    : []
  const result: QuestionInfo = { question, options }
  const header = stringValue(source, 'header')
  if (header !== null) result.header = header
  if (typeof source['multiple'] === 'boolean') result.multiple = source['multiple']
  if (typeof source['custom'] === 'boolean') result.custom = source['custom']
  return result
}

function toolLink(source: Record<string, unknown>): { messageID?: string; callID?: string } | undefined {
  const tool = record(source['tool'])
  if (tool === null) return undefined
  const result: { messageID?: string; callID?: string } = {}
  const messageID = stringValue(tool, 'messageID')
  const callID = stringValue(tool, 'callID')
  if (messageID !== null) result.messageID = messageID
  if (callID !== null) result.callID = callID
  return messageID === null && callID === null ? undefined : result
}

function normalizeQuestion(source: Record<string, unknown>, directory: string): QuestionEntry | null {
  const id = stringValue(source, 'id')
  const sessionID = stringValue(source, 'sessionID')
  if (id === null || sessionID === null) return null
  const questions = Array.isArray(source['questions'])
    ? source['questions'].map(questionInfo).filter((item): item is QuestionInfo => item !== null)
    : []
  const entry: QuestionEntry = { id, sessionID, directory, questions }
  const tool = toolLink(source)
  if (tool !== undefined) entry.tool = tool
  return entry
}

function normalizePermission(source: Record<string, unknown>, directory: string): PermissionEntry | null {
  const id = stringValue(source, 'id')
  const sessionID = stringValue(source, 'sessionID')
  const permission = stringValue(source, 'permission')
  if (id === null || sessionID === null || permission === null) return null
  const metadata = record(source['metadata']) as JsonObject | null
  const entry: PermissionEntry = {
    id,
    sessionID,
    directory,
    permission,
    patterns: stringArray(source['patterns']),
    metadata: metadata ?? {},
    always: stringArray(source['always']),
  }
  const tool = toolLink(source)
  if (tool !== undefined) entry.tool = tool
  return entry
}

function qpEvent(event: Extract<ControlEvent, { type: 'qp' }>): DomainEvent | null {
  if (event.kind === 'question.asked') {
    const entry = normalizeQuestion(event.properties, event.directory)
    return entry === null ? null : { type: 'workflow.asked', kind: 'question', directory: event.directory, entry }
  }
  if (event.kind === 'permission.asked') {
    const entry = normalizePermission(event.properties, event.directory)
    return entry === null ? null : { type: 'workflow.asked', kind: 'permission', directory: event.directory, entry }
  }
  const id = stringValue(event.properties, 'id')
  const sessionID = stringValue(event.properties, 'sessionID')
  if (id === null || sessionID === null) return null
  return {
    type: 'workflow.resolved',
    kind: event.kind === 'question.resolved' ? 'question' : 'permission',
    directory: event.directory,
    id,
    sessionID,
    resolution: event.resolution,
  }
}

export interface DomainEventNormalizer {
  normalizeSse(event: ControlEvent, fallbackDirectory: string): DomainEvent | null
  reset(): void
}

export function createDomainEventNormalizer(): DomainEventNormalizer {
  const lastTokenSeq = new Map<string, number>()
  let currentEpoch: string | null = null

  function admit(directory: string, sessionID: string, seq: number | undefined): boolean {
    if (seq === undefined) return true
    const key = `${directory.length}:${directory}${sessionID}`
    const previous = lastTokenSeq.get(key)
    if (previous !== undefined && seq <= previous) return false
    lastTokenSeq.set(key, seq)
    return true
  }

  return {
    normalizeSse(event, fallbackDirectory) {
      switch (event.type) {
        case 'token.delta':
          if (!admit(fallbackDirectory, event.sessionID, event.seq)) return null
          return {
            type: 'stream.delta',
            directory: fallbackDirectory,
            sessionID: event.sessionID,
            messageID: event.messageID,
            partID: event.partID,
            text: event.text,
            partEventRevision: event.partEventRevision ?? null,
          }
        case 'token.snapshot.active':
          return {
            type: 'stream.snapshot', directory: fallbackDirectory, sessionID: event.sessionID,
            messageID: event.messageID, partID: event.partID, phase: 'active', text: event.text,
          }
        case 'token.snapshot.done':
          return {
            type: 'stream.snapshot', directory: fallbackDirectory, sessionID: event.sessionID,
            messageID: event.messageID, partID: event.partID, phase: 'done', text: '',
          }
        case 'token.snapshot.truncated':
          return {
            type: 'stream.snapshot', directory: fallbackDirectory, sessionID: event.sessionID,
            messageID: event.messageID, partID: event.partID, phase: 'truncated', text: '',
          }
        case 'token.message.removed':
          if (!admit(fallbackDirectory, event.sessionID, event.seq)) return null
          return {
            type: 'message.removed', directory: fallbackDirectory, sessionID: event.sessionID,
            messageID: event.messageID, source: 'sse',
          }
        case 'token.resync':
          if (!admit(fallbackDirectory, event.sessionID, event.seq)) return null
          if (event.reason === 'session_idle') {
            return { type: 'session.idle', directory: fallbackDirectory, sessionID: event.sessionID }
          }
          return {
            type: 'session.resync', directory: fallbackDirectory, sessionID: event.sessionID, reason: event.reason,
          }
        case 'heartbeat':
          return { type: 'transport.heartbeat' }
        case 'meta':
          if (currentEpoch !== null && currentEpoch !== event.meta.epoch) lastTokenSeq.clear()
          currentEpoch = event.meta.epoch
          return {
            type: 'transport.meta',
            subscriberID: event.meta.subscriberId,
            tokens: event.meta.tokens,
            capabilities: event.meta.capabilities,
            epoch: event.meta.epoch,
            seqBase: event.meta.seqBase,
          }
        case 'session.digest':
          return {
            type: 'session.digest', directory: event.directory, sessionID: event.sessionID,
            messagesRevision: event.messagesRevision ?? null,
            ...(event.lastError !== undefined ? { lastError: event.lastError } : {}),
            ...(event.deleted !== undefined ? { deleted: event.deleted } : {}),
          }
        case 'qp':
          return qpEvent(event)
        case 'resync':
          if (event.reason === 'epoch_changed') lastTokenSeq.clear()
          return { type: 'session.resync', directory: fallbackDirectory, sessionID: null, reason: event.reason }
        case 'session.error':
          return {
            type: 'global.error', eventID: event.eventID,
            ...(event.directory !== undefined ? { directory: event.directory } : {}),
            name: event.name, message: event.message, at: event.at, code: event.code,
            ...(event.provider !== undefined ? { provider: event.provider } : {}),
            ...(event.model !== undefined ? { model: event.model } : {}),
            ...(event.retryAfter !== undefined ? { retryAfter: event.retryAfter } : {}),
            ...(event.quotaResetAt !== undefined ? { quotaResetAt: event.quotaResetAt } : {}),
          }
      }
    },
    reset() {
      lastTokenSeq.clear()
      currentEpoch = null
    },
  }
}

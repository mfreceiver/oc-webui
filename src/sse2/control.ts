import { SseProtocolError, type SseEvent } from './parser'
import { parseSseMeta, type ReplayTarget, type SseMeta } from './replay'

export type ProviderErrorCode =
  | 'provider_rate_limited'
  | 'provider_quota_exceeded'
  | 'provider_model_overloaded'
  | 'provider_context_length_exceeded'
  | 'provider_unauthorized'
  | 'provider_model_not_found'
  | 'provider_error'

export interface StructuredError {
  name: string
  message: string
  at: number
  code: ProviderErrorCode
  provider?: string
  model?: string
  retryAfter?: number
  quotaResetAt?: number | string
}

export interface SessionDigestEvent {
  type: 'session.digest'
  sessionID: string
  directory: string
  status?: string
  messageID?: string
  updatedAt?: number
  archived?: number
  deleted?: boolean
  lastError?: StructuredError | null
  turnIncarnation?: number
  turn?: number
  changed?: string[]
  messagesRevision?: number
}

export type QpEventType =
  | 'question.asked'
  | 'question.v2.asked'
  | 'question.replied'
  | 'question.v2.replied'
  | 'question.rejected'
  | 'question.v2.rejected'
  | 'permission.asked'
  | 'permission.v2.asked'
  | 'permission.replied'
  | 'permission.v2.replied'

interface QpEventBase {
  type: 'qp'
  directory: string
  properties: Record<string, unknown>
}

export type QpEvent =
  | (QpEventBase & {
    kind: 'question.asked'
    eventType: 'question.asked' | 'question.v2.asked'
  })
  | (QpEventBase & {
    kind: 'question.resolved'
    eventType: 'question.replied' | 'question.v2.replied' | 'question.rejected' | 'question.v2.rejected'
    resolution: 'replied' | 'rejected'
  })
  | (QpEventBase & {
    kind: 'permission.asked'
    eventType: 'permission.asked' | 'permission.v2.asked'
  })
  | (QpEventBase & {
    kind: 'permission.resolved'
    eventType: 'permission.replied' | 'permission.v2.replied'
    resolution: 'replied'
  })

export type TokenResyncReason =
  | 'reconnect_no_replay'
  | 'subscriber_backpressure'
  | 'token_memory_limit'
  | 'session_idle'
  | 'session_deleted'
  | 'epoch_changed'
  | 'replay_expired'
  | 'replay_gap'

export type TokenEvent =
  | { type: 'token.snapshot.active'; sessionID: string; messageID: string; partID: string; text: string }
  | {
    type: 'token.delta'
    sessionID: string
    messageID: string
    partID: string
    text: string
    seq?: number
    partEventRevision?: number
  }
  | { type: 'token.snapshot.done'; sessionID: string; messageID: string; partID: string }
  | { type: 'token.snapshot.truncated'; sessionID: string; messageID: string; partID: string; done: boolean }
  | { type: 'token.resync'; reason: TokenResyncReason; sessionID: string; seq?: number }
  | { type: 'heartbeat' }
  | { type: 'token.message.removed'; sessionID: string; messageID: string; seq: number }

export type ControlEvent =
  | { type: 'meta'; meta: SseMeta }
  | SessionDigestEvent
  | QpEvent
  | { type: 'resync'; reason: 'epoch_changed' | 'replay_expired' | 'replay_gap' | 'reconnect_no_replay' }
  | ({ type: 'session.error'; directory?: string } & StructuredError)
  | TokenEvent

const ERROR_CODES = new Set<ProviderErrorCode>([
  'provider_rate_limited',
  'provider_quota_exceeded',
  'provider_model_overloaded',
  'provider_context_length_exceeded',
  'provider_unauthorized',
  'provider_model_not_found',
  'provider_error',
])
const QP_TYPES = new Set<QpEventType>([
  'question.asked',
  'question.v2.asked',
  'question.replied',
  'question.v2.replied',
  'question.rejected',
  'question.v2.rejected',
  'permission.asked',
  'permission.v2.asked',
  'permission.replied',
  'permission.v2.replied',
])
const CONTROL_RESYNC_REASONS = new Set(['epoch_changed', 'replay_expired', 'replay_gap', 'reconnect_no_replay'])
const TOKEN_RESYNC_REASONS = new Set<TokenResyncReason>([
  'reconnect_no_replay',
  'subscriber_backpressure',
  'token_memory_limit',
  'session_idle',
  'session_deleted',
  'epoch_changed',
  'replay_expired',
  'replay_gap',
])

function fail(message: string): never {
  throw new SseProtocolError('invalid_frame', message)
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label} must be an object`)
  return value as Record<string, unknown>
}

function payload(frame: SseEvent): Record<string, unknown> {
  try {
    return object(JSON.parse(frame.data) as unknown, frame.event)
  } catch (error) {
    if (error instanceof SseProtocolError) throw error
    return fail(`${frame.event} contains invalid JSON`)
  }
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || value === '') fail(`${label} must be a non-empty string`)
  return value
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string') fail(`${label} must be a string`)
  return value
}

function safeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    fail(`${label} must be a non-negative safe integer`)
  }
  return value
}

function optionalString(target: Record<string, unknown>, key: string): string | undefined {
  const value = target[key]
  if (value === undefined) return undefined
  return string(value, key)
}

function optionalNumber(target: Record<string, unknown>, key: string): number | undefined {
  const value = target[key]
  if (value === undefined) return undefined
  return safeInteger(value, key)
}

function quotaResetAt(value: unknown): number | string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const int64Limit = 9_223_372_036_854_776_000
    if (!Number.isInteger(value) || (value >= -int64Limit && value <= int64Limit)) return value
  }
  if (typeof value === 'string'
    && value.length <= 64
    && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)
    && !Number.isNaN(Date.parse(value))) return value
  return fail('lastError.quotaResetAt must be a finite number or ISO-8601 string')
}

function providerDimension(value: unknown, label: string): string {
  const parsed = string(value, label)
  const credentialPrefix = /^(?:sk[-_]|pk-|rk-|gh[pous]_|github_pat_|xox[bp]-|xoxa-|AKIA|AGPA|AIDA|AIza|eyJ)/
  if (!/^[A-Za-z0-9._\-/:]{1,64}$/.test(parsed)
    || credentialPrefix.test(parsed)
    || /[A-Za-z0-9]{32}/.test(parsed)) {
    return fail(`${label} violates the v4 provider/model constraints`)
  }
  return parsed
}

function structuredError(value: unknown): StructuredError {
  const source = object(value, 'structured error')
  const code = string(source['code'], 'lastError.code')
  if (!ERROR_CODES.has(code as ProviderErrorCode)) fail(`unknown provider error code: ${code}`)
  const name = text(source['name'], 'lastError.name')
  if (name.length > 128) fail('lastError.name must be at most 128 characters')
  const result: StructuredError = {
    name,
    message: text(source['message'], 'lastError.message'),
    at: safeInteger(source['at'], 'lastError.at'),
    code: code as ProviderErrorCode,
  }
  const provider = source['provider'] === undefined ? undefined : providerDimension(source['provider'], 'lastError.provider')
  const model = source['model'] === undefined ? undefined : providerDimension(source['model'], 'lastError.model')
  const retryAfter = optionalNumber(source, 'retryAfter')
  const quotaReset = source['quotaResetAt'] === undefined ? undefined : quotaResetAt(source['quotaResetAt'])
  if (provider !== undefined) result.provider = provider
  if (model !== undefined) result.model = model
  if (retryAfter !== undefined) {
    if (retryAfter < 1 || retryAfter > 86_400) {
      fail('lastError.retryAfter must be an integer from 1 through 86400')
    }
    result.retryAfter = retryAfter
  }
  if (quotaReset !== undefined) result.quotaResetAt = quotaReset
  return result
}

function decodeDigest(value: Record<string, unknown>): SessionDigestEvent {
  const result: SessionDigestEvent = {
    type: 'session.digest',
    sessionID: string(value['sessionID'], 'session.digest.sessionID'),
    directory: string(value['directory'], 'session.digest.directory'),
  }
  const stringKeys = ['status', 'messageID'] as const
  for (const key of stringKeys) {
    const parsed = optionalString(value, key)
    if (parsed !== undefined) result[key] = parsed
  }
  const numberKeys = ['updatedAt', 'archived', 'turnIncarnation', 'turn', 'messagesRevision'] as const
  for (const key of numberKeys) {
    const parsed = optionalNumber(value, key)
    if (parsed !== undefined) result[key] = parsed
  }
  if (value['deleted'] !== undefined) {
    if (typeof value['deleted'] !== 'boolean') fail('session.digest.deleted must be boolean')
    result.deleted = value['deleted']
  }
  if (value['lastError'] === null) result.lastError = null
  else if (value['lastError'] !== undefined) result.lastError = structuredError(value['lastError'])
  if (value['changed'] !== undefined) {
    if (!Array.isArray(value['changed'])) fail('session.digest.changed must be a string array')
    result.changed = value['changed'].map((item) => string(item, 'session.digest.changed[]'))
  }
  if ((result.turnIncarnation === undefined) !== (result.turn === undefined)) {
    fail('session.digest.turnIncarnation and turn must appear together')
  }
  return result
}

function tokenIdentity(value: Record<string, unknown>): { sessionID: string; messageID: string; partID: string } {
  return {
    sessionID: string(value['sessionID'], 'sessionID'),
    messageID: string(value['messageID'], 'messageID'),
    partID: string(value['partID'], 'partID'),
  }
}

function optionalSeq(value: Record<string, unknown>): number | undefined {
  return value['seq'] === undefined ? undefined : safeInteger(value['seq'], 'seq')
}

function decodeQp(value: Record<string, unknown>): QpEvent | null {
  const rawEventType = string(value['type'], 'q/p type')
  if (!QP_TYPES.has(rawEventType as QpEventType)) return null
  const eventType = rawEventType as QpEventType
  const base: QpEventBase = {
    type: 'qp',
    directory: string(value['directory'], 'q/p directory'),
    properties: object(value['properties'], 'q/p properties'),
  }
  switch (eventType) {
    case 'question.asked':
    case 'question.v2.asked':
      return { ...base, kind: 'question.asked', eventType }
    case 'question.replied':
    case 'question.v2.replied':
      return { ...base, kind: 'question.resolved', eventType, resolution: 'replied' }
    case 'question.rejected':
    case 'question.v2.rejected':
      return { ...base, kind: 'question.resolved', eventType, resolution: 'rejected' }
    case 'permission.asked':
    case 'permission.v2.asked':
      return { ...base, kind: 'permission.asked', eventType }
    case 'permission.replied':
    case 'permission.v2.replied':
      return { ...base, kind: 'permission.resolved', eventType, resolution: 'replied' }
  }
}

function decodeTokenSnapshot(value: Record<string, unknown>): TokenEvent {
  const identity = tokenIdentity(value)
  if (value['truncated'] === true) {
    if (typeof value['done'] !== 'boolean') fail('truncated snapshot.done must be boolean')
    if (value['text'] !== undefined) fail('truncated snapshot must not contain full text')
    return { type: 'token.snapshot.truncated', ...identity, done: value['done'] }
  }
  if (value['done'] === false) {
    return { type: 'token.snapshot.active', ...identity, text: text(value['text'], 'snapshot.text') }
  }
  if (value['done'] === true) {
    if (value['text'] !== undefined) fail('terminal snapshot must not contain full text')
    return { type: 'token.snapshot.done', ...identity }
  }
  return fail('snapshot must carry done or truncated marker')
}

function decodeResync(value: Record<string, unknown>): ControlEvent {
  const reason = string(value['reason'], 'resync.reason')
  const sessionID = value['sessionID']
  if (sessionID === undefined) {
    if (!CONTROL_RESYNC_REASONS.has(reason)) fail(`unknown control resync reason: ${reason}`)
    return { type: 'resync', reason: reason as 'epoch_changed' | 'replay_expired' | 'replay_gap' | 'reconnect_no_replay' }
  }
  if (!TOKEN_RESYNC_REASONS.has(reason as TokenResyncReason)) fail(`unknown token resync reason: ${reason}`)
  const result: Extract<TokenEvent, { type: 'token.resync' }> = {
    type: 'token.resync',
    reason: reason as TokenResyncReason,
    sessionID: string(sessionID, 'resync.sessionID'),
  }
  const seq = optionalSeq(value)
  if (seq !== undefined) result.seq = seq
  if (result.reason === 'token_memory_limit' && result.seq === undefined) {
    fail('token_memory_limit resync must carry seq')
  }
  return result
}

function decodeFrame(frame: SseEvent): ControlEvent | null {
  if (frame.event === 'slimapi.meta') return { type: 'meta', meta: parseSseMeta(frame.data) }
  const value = payload(frame)
  switch (frame.event) {
    case 'message': {
      return decodeQp(value)
    }
    case 'session.digest':
      return decodeDigest(value)
    case 'session.error': {
      const error = structuredError(value)
      const result: Extract<ControlEvent, { type: 'session.error' }> = { type: 'session.error', ...error }
      const directory = optionalString(value, 'directory')
      if (directory !== undefined) result.directory = directory
      return result
    }
    case 'resync':
      return decodeResync(value)
    case 'server.heartbeat':
      return { type: 'heartbeat' }
    case 'message.part.snapshot':
      // v2/v3 historical frame shape: unreachable on v4 wire, tolerated defensively.
      return decodeTokenSnapshot(value)
    case 'message.part.delta': {
      const identity = tokenIdentity(value)
      const result: Extract<TokenEvent, { type: 'token.delta' }> = {
        type: 'token.delta',
        ...identity,
        text: text(value['text'], 'delta.text'),
      }
      const seq = optionalSeq(value)
      if (seq !== undefined) result.seq = seq
      const partEventRevision = optionalNumber(value, 'partEventRevision')
      if (partEventRevision !== undefined) result.partEventRevision = partEventRevision
      return result
    }
    case 'message.removed':
      return {
        type: 'token.message.removed',
        sessionID: string(value['sessionID'], 'message.removed.sessionID'),
        messageID: string(value['messageID'], 'message.removed.messageID'),
        seq: safeInteger(value['seq'], 'message.removed.seq'),
      }
    default:
      return fail(`unsupported v4 SSE event: ${frame.event}`)
  }
}

function assertTarget(event: ControlEvent, target: ReplayTarget): void {
  if (event.type === 'meta' || event.type === 'heartbeat') return
  const tokenEvent = event.type.startsWith('token.')
  if ((target.scope === 'token') !== tokenEvent) {
    fail(`${event.type} is not valid on the ${target.scope} SSE stream`)
  }
  if (target.scope === 'token' && 'sessionID' in event && event.sessionID !== target.sessionID) {
    fail(`${event.type}.sessionID does not match the token stream target`)
  }
}

export function decodeControlEvent(frame: SseEvent, target: ReplayTarget): ControlEvent | null {
  const event = decodeFrame(frame)
  if (event === null) return null
  assertTarget(event, target)
  return event
}

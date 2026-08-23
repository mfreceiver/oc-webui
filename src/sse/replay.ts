import {
  parseReplayEventId,
  SseProtocolError,
  type ReplayEventId,
  type SseEvent,
} from './parser'

export type ReplayTarget = { scope: 'global' } | { scope: 'token'; sessionID: string }

export interface SseMeta {
  subscriberId: string
  tokens: boolean
  capabilities: {
    sseReplay: true
    tokenFrameSeq?: true
  }
  epoch: string
  seqBase: number
}

export type ReplayDecision =
  | { kind: 'accepted'; event: SseEvent; cursorCleared: boolean }
  | { kind: 'duplicate'; id: ReplayEventId }

export interface ReplayStateMachine {
  /** Begins one HTTP connection and injects the private cursor when non-empty. */
  beginConnection(baseHeaders?: HeadersInit): Headers
  /** Strictly validates meta/id scope and performs epoch dedup/resync transitions. */
  admit(event: SseEvent, beforeCommit?: (event: SseEvent) => void): ReplayDecision
  readonly epoch: string | null
  readonly lastAppliedSeq: number | null
}

const EPOCH_RE = /^[0-9a-f]{16}$/
const CONTINUITY_REASONS = new Set([
  'epoch_changed',
  'replay_expired',
  'replay_gap',
  'reconnect_no_replay',
])

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SseProtocolError('invalid_frame', `${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

function jsonRecord(data: string, label: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(data) as unknown
  } catch {
    throw new SseProtocolError('invalid_frame', `${label} contains invalid JSON`)
  }
  return record(parsed, label)
}

export function parseSseMeta(data: string): SseMeta {
  const value = jsonRecord(data, 'slimapi.meta')
  const subscriberId = value['subscriberId']
  const tokens = value['tokens']
  const epoch = value['epoch']
  const seqBase = value['seqBase']
  const capabilities = record(value['capabilities'], 'slimapi.meta.capabilities')
  if (typeof subscriberId !== 'string' || subscriberId === '') {
    throw new SseProtocolError('invalid_meta', 'slimapi.meta.subscriberId must be a non-empty string')
  }
  if (typeof tokens !== 'boolean') {
    throw new SseProtocolError('invalid_meta', 'slimapi.meta.tokens must be boolean')
  }
  if (capabilities['sseReplay'] !== true) {
    throw new SseProtocolError('invalid_meta', 'slimapi.meta.capabilities.sseReplay must be true')
  }
  if (typeof epoch !== 'string' || !EPOCH_RE.test(epoch)) {
    throw new SseProtocolError('invalid_meta', 'slimapi.meta.epoch must be 16 lowercase hex characters')
  }
  if (typeof seqBase !== 'number' || !Number.isSafeInteger(seqBase) || seqBase < 0) {
    throw new SseProtocolError('invalid_meta', 'slimapi.meta.seqBase must be a non-negative safe integer')
  }
  const parsedCapabilities: SseMeta['capabilities'] = { sseReplay: true }
  if (capabilities['tokenFrameSeq'] === true) parsedCapabilities.tokenFrameSeq = true
  return { subscriberId, tokens, capabilities: parsedCapabilities, epoch, seqBase }
}

function continuityResyncReason(event: SseEvent): string | null {
  if (event.event !== 'resync') return null
  const payload = jsonRecord(event.data, 'resync')
  const reason = payload['reason']
  if (typeof reason !== 'string' || reason === '') {
    throw new SseProtocolError('invalid_frame', 'resync.reason must be a non-empty string')
  }
  return CONTINUITY_REASONS.has(reason) ? reason : null
}

function assertTarget(id: ReplayEventId, target: ReplayTarget): void {
  if (id.scope !== target.scope) {
    throw new SseProtocolError('invalid_event_id', `SSE id scope ${id.scope} does not match ${target.scope} stream`)
  }
  if (id.scope === 'token' && target.scope === 'token' && id.sessionID !== target.sessionID) {
    throw new SseProtocolError('invalid_event_id', 'token SSE id session does not match the subscribed session')
  }
}

function assertTokenPayloadSequence(event: SseEvent, id: ReplayEventId): void {
  if (id.scope !== 'token') return
  if (!['message.part.delta', 'message.removed', 'resync'].includes(event.event)) return
  const value = jsonRecord(event.data, event.event)
  const seq = value['seq']
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq !== id.seq) {
    throw new SseProtocolError('invalid_frame', `${event.event}.seq must equal its SSE id sequence`)
  }
}

/**
 * Cursor single ownership is enforced structurally: `cursor` is closure-private,
 * no getter/setter/reset method is exported, and only beginConnection/admit can
 * observe or mutate it.
 */
export function createReplayStateMachine(target: ReplayTarget): ReplayStateMachine {
  let cursor: string | null = null
  let epoch: string | null = null
  let lastAppliedSeq: number | null = null
  let awaitingMeta = true

  return {
    beginConnection(baseHeaders: HeadersInit = {}): Headers {
      awaitingMeta = true
      const headers = new Headers(baseHeaders)
      if (cursor !== null) headers.set('Last-Event-ID', cursor)
      else headers.delete('Last-Event-ID')
      return headers
    },

    admit(event: SseEvent, beforeCommit?: (event: SseEvent) => void): ReplayDecision {
      if (awaitingMeta) {
        if (event.event !== 'slimapi.meta' || event.id !== undefined) {
          throw new SseProtocolError('invalid_meta', 'the first v4 SSE frame must be id-less slimapi.meta')
        }
        const meta = parseSseMeta(event.data)
        if (target.scope === 'token' && (!meta.tokens || meta.capabilities.tokenFrameSeq !== true)) {
          throw new SseProtocolError('invalid_meta', 'token stream meta must advertise tokens and tokenFrameSeq')
        }
        if (target.scope === 'global' && meta.tokens) {
          throw new SseProtocolError('invalid_meta', 'global stream meta.tokens must be false')
        }
        beforeCommit?.(event)
        if (epoch !== meta.epoch) {
          epoch = meta.epoch
          lastAppliedSeq = null
        }
        awaitingMeta = false
        return { kind: 'accepted', event, cursorCleared: false }
      }

      if (event.event === 'slimapi.meta') {
        throw new SseProtocolError('invalid_meta', 'slimapi.meta may only appear as the first frame')
      }

      const resyncReason = continuityResyncReason(event)
      if (resyncReason !== null) {
        if (event.id !== undefined) {
          throw new SseProtocolError('invalid_event_id', 'continuity resync control frames must not carry an SSE id')
        }
        const cursorCleared = cursor !== null
        beforeCommit?.(event)
        cursor = null
        return { kind: 'accepted', event, cursorCleared }
      }

      if (event.id === undefined) {
        if (event.event !== 'server.heartbeat' && event.event !== 'resync') {
          throw new SseProtocolError('invalid_event_id', `${event.event} business frame is missing its v4 SSE id`)
        }
        beforeCommit?.(event)
        return { kind: 'accepted', event, cursorCleared: false }
      }

      if (event.event === 'server.heartbeat') {
        throw new SseProtocolError('invalid_event_id', 'heartbeat control frames must not carry an SSE id')
      }

      const id = parseReplayEventId(event.id)
      assertTarget(id, target)
      if (epoch === null || id.epoch !== epoch) {
        throw new SseProtocolError('invalid_event_id', 'SSE id epoch does not match the connection meta epoch')
      }
      if (lastAppliedSeq !== null && id.seq <= lastAppliedSeq) return { kind: 'duplicate', id }
      assertTokenPayloadSequence(event, id)
      beforeCommit?.(event)
      lastAppliedSeq = id.seq
      cursor = event.id
      return { kind: 'accepted', event, cursorCleared: false }
    },

    get epoch(): string | null {
      return epoch
    },

    get lastAppliedSeq(): number | null {
      return lastAppliedSeq
    },
  }
}

import type { PermissionEntry, QuestionEntry } from '../../api/contracts'
import type { GlobalErrorProperties, SessionLastError } from '../../api/contracts'
import type { MessageEntity } from './messages'

export type AuthorityOperation = 'initial' | 'refresh' | 'delta' | 'page' | 'recovery' | 'full'
export type AuthorityCommitPolicy = 'replace' | 'merge-latest' | 'prepend' | 'resync'

interface SessionEvent {
  directory: string
  sessionID: string
}

interface AuthorityEventBase extends SessionEvent {
  operation: AuthorityOperation
  requestClock: number
  policy: AuthorityCommitPolicy
  items: readonly MessageEntity[]
  nextSince: string | null
}

export interface AuthorityFullEvent extends AuthorityEventBase {
  type: 'authority.full'
  nextCursor: string | null
}

export interface AuthorityDeltaEvent extends AuthorityEventBase {
  type: 'authority.delta'
  removed: readonly string[]
}

export interface AuthorityResetEvent extends AuthorityEventBase {
  type: 'authority.reset'
  nextCursor: string | null
}

export interface AuthorityMessageEvent extends SessionEvent {
  type: 'authority.message'
  operation: 'full'
  requestClock: number
  item: MessageEntity
}

export interface StreamDeltaEvent extends SessionEvent {
  type: 'stream.delta'
  messageID: string
  partID: string
  text: string
  partEventRevision: number | null
}

export interface StreamSnapshotEvent extends SessionEvent {
  type: 'stream.snapshot'
  messageID: string
  partID: string
  phase: 'active' | 'done' | 'truncated'
  text: string
}

export interface MessageRemovedEvent extends SessionEvent {
  type: 'message.removed'
  messageID: string
  source: 'sse' | 'authority'
}

export interface SessionResyncEvent {
  type: 'session.resync'
  directory: string
  sessionID: string | null
  reason: string
}

export interface SessionIdleEvent extends SessionEvent {
  type: 'session.idle'
}

export interface SessionDigestEvent extends SessionEvent {
  type: 'session.digest'
  messagesRevision: number | null
  lastError?: SessionLastError | null
  deleted?: boolean
}

export interface GlobalErrorEvent extends GlobalErrorProperties {
  type: 'global.error'
  eventID: string
}

interface WorkflowAskedEventBase {
  type: 'workflow.asked'
  directory: string
}

export interface QuestionWorkflowAskedEvent extends WorkflowAskedEventBase {
  kind: 'question'
  entry: QuestionEntry
}

export interface PermissionWorkflowAskedEvent extends WorkflowAskedEventBase {
  kind: 'permission'
  entry: PermissionEntry
}

export type WorkflowAskedEvent = QuestionWorkflowAskedEvent | PermissionWorkflowAskedEvent

export interface WorkflowResolvedEvent {
  type: 'workflow.resolved'
  kind: 'question' | 'permission'
  directory: string
  id: string
  sessionID: string
  resolution: string
}

export interface TransportMetaEvent {
  type: 'transport.meta'
  subscriberID: string
  tokens: boolean
  capabilities: {
    sseReplay: true
    tokenFrameSeq?: true
  }
  epoch: string
  seqBase: number
}

export interface TransportHeartbeatEvent {
  type: 'transport.heartbeat'
}

export type DomainEvent =
  | AuthorityFullEvent
  | AuthorityDeltaEvent
  | AuthorityResetEvent
  | AuthorityMessageEvent
  | StreamDeltaEvent
  | StreamSnapshotEvent
  | MessageRemovedEvent
  | SessionResyncEvent
  | SessionIdleEvent
  | SessionDigestEvent
  | GlobalErrorEvent
  | WorkflowAskedEvent
  | WorkflowResolvedEvent
  | TransportMetaEvent
  | TransportHeartbeatEvent

export interface AuthorityNormalizeContext {
  directory: string
  sessionID: string
  operation: AuthorityOperation
  requestClock: number
  policy: AuthorityCommitPolicy
}

export interface AuthorityMessageNormalizeContext {
  directory: string
  sessionID: string
  requestClock: number
}

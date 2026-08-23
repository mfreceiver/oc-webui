import type { JsonObject, MessageInfo, MessagePart, PartFile, SessionLastError } from '../../api/contracts'

export type PartKind = 'text' | 'reasoning' | 'tool' | 'patch' | 'question' | 'step' | 'unknown'
export type PartOwnership = 'stream' | 'rest'
export type ToolCategory = 'read' | 'search' | 'edit' | 'write' | 'execute' | 'delegate' | 'other'

export interface PartEntity {
  id: string
  sessionID: string
  messageID: string
  kind: PartKind
  wireType: string
  text: string | null
  files: readonly PartFile[]
  filesTotal: number | null
  state: JsonObject | null
  toolName: string | null
  toolCategory: ToolCategory | null
  ownership: PartOwnership
  partEventRevision: number | null
  raw: MessagePart
}

export interface MessageEntity {
  id: string
  sessionID: string
  info: MessageInfo
  parts: Readonly<Record<string, PartEntity>>
  partOrder: readonly string[]
  contentFingerprint: string | null
  authority: 'stream' | 'rest'
  settled: boolean
}

/** Live generation points at the canonical entity; it never owns a second part model. */
export interface GenerationDraft {
  messageID: string
  partIDs: readonly string[]
  phase: 'streaming' | 'done' | 'truncated' | 'frozen'
}

export interface MessageTombstone {
  messageID: string
  clock: number
  source: 'sse' | 'authority'
}

export interface SessionSnapshot {
  key: string
  directory: string
  sessionID: string
  clock: number
  entities: Readonly<Record<string, MessageEntity>>
  order: readonly string[]
  generation: GenerationDraft | null
  tombstones: Readonly<Record<string, MessageTombstone>>
  nextCursor: string | null
  nextSince: string | null
  loadedPages: number
  messagesRevision: number | null
  lastError: SessionLastError | null
  needsResync: boolean
}

export function sessionKey(directory: string, sessionID: string): string {
  return `${directory}\u0000${sessionID}`
}

export function createSessionSnapshot(directory: string, sessionID: string): SessionSnapshot {
  return {
    key: sessionKey(directory, sessionID),
    directory,
    sessionID,
    clock: 0,
    entities: {},
    order: [],
    generation: null,
    tombstones: {},
    nextCursor: null,
    nextSince: null,
    loadedPages: 0,
    messagesRevision: null,
    lastError: null,
    needsResync: false,
  }
}

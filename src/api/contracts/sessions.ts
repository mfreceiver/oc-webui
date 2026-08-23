/** Canonical project projection shared by list and single session (§13.1/§13.5). */
export interface SessionProject {
  id: string
  name?: string
  worktree: string
}

/** Canonical model projection shared by list and single session (§13.1). */
export interface SessionModel {
  id: string
  providerID: string
  variant?: string
}

/** Canonical numeric session time projection (§13.1). */
export interface SessionTime {
  created: number
  updated: number
  archived: number | null
}

/** Canonical session summary projection (§13.1). */
export interface SessionSummary {
  additions: number
  deletions: number
  files: number
}

/** Canonical session revert projection (§13.1). */
export interface SessionRevert {
  messageID: string
  partID?: string
}

/** Current canonical v4 session skeleton, including five token columns (§13.1). */
export interface SessionSkeletonV4 {
  id: string
  directory: string
  parentID: string | null
  projectID: string | null
  project?: SessionProject | null
  title: string
  agent: string | null
  model: SessionModel | null
  time: SessionTime
  summary: SessionSummary | null
  tokens_input: number | null
  tokens_output: number | null
  tokens_reasoning: number | null
  tokens_cache_read: number | null
  tokens_cache_write: number | null
  revert: SessionRevert | null
  partial: boolean
  degraded: boolean
}

/** Canonical global sessions envelope (§13.1/§13.4). */
export interface SessionsResult {
  items: SessionSkeletonV4[]
  nextCursor: string | null
  complete: boolean
  degraded: boolean
}

/** Current session status entry (§10.1 thin session-status). */
export interface SessionStatus {
  type: 'busy' | 'idle' | 'retry'
  turnIncarnation?: number
  turn?: number
}

/** Batch details response using the same canonical projector (§18.2). */
export interface SessionDetailsResult {
  sessions: SessionSkeletonV4[]
  missing: string[]
}

/** Global sessions list filters (§4.1). */
export interface SessionsQuery {
  archived?: 'omit' | 'only' | 'all'
  parent?: 'all' | 'none' | 'only' | string
  search?: string
  cursor?: string
  limit?: number
}

/** Session update payload accepted by POST-equivalent action route (§16.2-a). */
export interface UpdateSessionInput {
  title?: string
  metadata?: Record<string, unknown>
  permission?: Record<string, unknown>
  time?: { archived: number | null }
}

/** Session creation payload for the controlled write route (§10.1 write #1). */
export interface CreateSessionInput {
  title?: string
  parentID?: string
}

/** Minimal business payload returned by session creation (§10.1 write #1). */
export interface CreatedSession {
  id: string
}

/** Successful fork response; only the new session identity is needed by navigation. */
export interface ForkedSession {
  id: string
}

/** Command invocation payload (§10.1 write #12). */
export interface CommandInput {
  command: string
  arguments: string
  agent?: string
}

/** Thin todo item (§10.1 thin todo). */
export interface TodoEntry {
  content: string
  status: string
  priority: string
}

/** Single-step revert request (§10.1 write #8). */
export interface RevertInput {
  messageID: string
  partID?: string
}

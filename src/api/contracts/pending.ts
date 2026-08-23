import type { JsonObject } from './common'

/** Pending question option (§10.1 thin questions). */
export interface QuestionOption {
  label: string
  description?: string
}

/** Pending question prompt (§10.1 thin questions). */
export interface QuestionInfo {
  question: string
  header?: string
  options: QuestionOption[]
  multiple?: boolean
  custom?: boolean
}

/** Pending question item; sessionID is the sole canonical spelling (§10.1). */
export interface QuestionEntry {
  id: string
  sessionID: string
  directory: string
  questions: QuestionInfo[]
  tool?: { messageID?: string; callID?: string }
}

/** Pending permission item; sessionID is the sole canonical spelling (§10.1). */
export interface PermissionEntry {
  id: string
  sessionID: string
  directory: string
  permission: string
  patterns: string[]
  metadata: JsonObject
  always: string[]
  tool?: { messageID?: string; callID?: string }
}

/** Per-directory isolated aggregation failure (§10.1 q/p envelope). */
export interface PendingDirectoryError {
  directory: string
  code: string
  message?: string
}

/** Cross-directory pending aggregation envelope (§10.1 q/p envelope). */
export interface PendingResult<T> {
  items: T[]
  errors: PendingDirectoryError[]
  authoritativeDirectories: string[] | null
  discoveryComplete: boolean
  truncated?: boolean
}

/** Permission answer value (§10.1 write #9). */
export type PermissionReply = 'once' | 'always' | 'reject'

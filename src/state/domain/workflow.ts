import type { PendingDirectoryError, PermissionEntry, PermissionReply, QuestionEntry } from '../../api/contracts'

export type WorkflowKind = 'question' | 'permission'
export type WorkflowStatus = 'asked' | 'resolving' | 'resolved' | 'failed'

interface WorkflowRequestBase {
  key: string
  directory: string
  id: string
  sessionID: string
  status: WorkflowStatus
  mutation: number
  error: string | null
}

export interface QuestionWorkflowRequest extends WorkflowRequestBase {
  kind: 'question'
  entry: QuestionEntry
  resolution: 'replied' | 'rejected' | null
  answers: string[][] | null
}

export interface PermissionWorkflowRequest extends WorkflowRequestBase {
  kind: 'permission'
  entry: PermissionEntry
  resolution: PermissionReply | null
}

export type WorkflowRequest = QuestionWorkflowRequest | PermissionWorkflowRequest

export interface WorkflowSnapshot {
  requests: Readonly<Record<string, WorkflowRequest>>
  visibleKeys: readonly string[]
  errors: readonly PendingDirectoryError[]
  clock: number
}

export function workflowKey(kind: WorkflowKind, directory: string, id: string): string {
  return `${kind}:${directory.length}:${directory}${id}`
}

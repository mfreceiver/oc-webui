import { effectScope, getCurrentScope, onScopeDispose, shallowRef } from 'vue'
import type { ShallowRef } from 'vue'
import type {
  PendingResult,
  PendingDirectoryError,
  PermissionEntry,
  PermissionReply,
  QuestionEntry,
} from '../api/contracts'
import {
  getPermissions,
  getQuestions,
  rejectQuestion as rejectQuestionResource,
  replyPermission as replyPermissionResource,
  replyQuestion as replyQuestionResource,
} from '../api/resources/pending'
import type { DirectoryRequestOptions, RequestOptions } from '../api/resources/sessions'
import type { DomainEvent, WorkflowRequest, WorkflowSnapshot } from './domain'
import { workflowKey } from './domain'

export interface WorkflowDependencies {
  getQuestions?: (options?: RequestOptions) => Promise<PendingResult<QuestionEntry>>
  getPermissions?: (options?: RequestOptions) => Promise<PendingResult<PermissionEntry>>
  replyQuestion?: (id: string, answers: string[][], options: DirectoryRequestOptions) => Promise<void>
  rejectQuestion?: (id: string, options: DirectoryRequestOptions) => Promise<void>
  replyPermission?: (
    sessionID: string,
    id: string,
    reply: PermissionReply,
    options: DirectoryRequestOptions,
  ) => Promise<void>
}

function initialSnapshot(): WorkflowSnapshot {
  return { requests: {}, visibleKeys: [], errors: [], clock: 0 }
}

function questionRequest(entry: QuestionEntry, mutation: number): WorkflowRequest {
  return {
    key: workflowKey('question', entry.directory, entry.id),
    kind: 'question',
    directory: entry.directory,
    id: entry.id,
    sessionID: entry.sessionID,
    status: 'asked',
    mutation,
    error: null,
    entry,
    resolution: null,
    answers: null,
  }
}

function permissionRequest(entry: PermissionEntry, mutation: number): WorkflowRequest {
  return {
    key: workflowKey('permission', entry.directory, entry.id),
    kind: 'permission',
    directory: entry.directory,
    id: entry.id,
    sessionID: entry.sessionID,
    status: 'asked',
    mutation,
    error: null,
    entry,
    resolution: null,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class WorkflowStore {
  readonly snapshot: ShallowRef<WorkflowSnapshot>
  private readonly scope = effectScope(true)
  private readonly dependencies: Required<WorkflowDependencies>
  private readonly writes = new Map<string, AbortController>()
  private questionErrors: readonly PendingDirectoryError[] = []
  private permissionErrors: readonly PendingDirectoryError[] = []
  private refreshController: AbortController | null = null
  private disposed = false

  constructor(dependencies: WorkflowDependencies = {}) {
    this.snapshot = this.scope.run(() => shallowRef(initialSnapshot()))!
    this.dependencies = {
      getQuestions: dependencies.getQuestions ?? getQuestions,
      getPermissions: dependencies.getPermissions ?? getPermissions,
      replyQuestion: dependencies.replyQuestion ?? replyQuestionResource,
      rejectQuestion: dependencies.rejectQuestion ?? rejectQuestionResource,
      replyPermission: dependencies.replyPermission ?? replyPermissionResource,
    }
    if (getCurrentScope() !== undefined) onScopeDispose(() => this.dispose())
  }

  applyEvent(event: DomainEvent): boolean {
    if (event.type === 'workflow.asked') {
      if (event.entry.directory !== event.directory) return false
      if (event.kind === 'question') {
        return this.adoptAsked(questionRequest(event.entry, this.snapshot.value.clock))
      }
      return this.adoptAsked(permissionRequest(event.entry, this.snapshot.value.clock))
    }
    if (event.type !== 'workflow.resolved') return false
    const key = workflowKey(event.kind, event.directory, event.id)
    const existing = this.snapshot.value.requests[key]
    if (existing === undefined || existing.sessionID !== event.sessionID) return false
    this.retireWrite(key)
    this.resolveRequest(key, event.resolution)
    return true
  }

  async refresh(): Promise<void> {
    this.assertActive()
    this.refreshController?.abort()
    const controller = new AbortController()
    this.refreshController = controller
    const requestClock = this.snapshot.value.clock
    try {
      const [questions, permissions] = await Promise.all([
        this.dependencies.getQuestions({ signal: controller.signal }),
        this.dependencies.getPermissions({ signal: controller.signal }),
      ])
      if (controller.signal.aborted) return
      this.adoptQuestions(questions, requestClock)
      this.adoptPermissions(permissions, requestClock)
    } finally {
      if (this.refreshController === controller) this.refreshController = null
    }
  }

  adoptQuestions(result: PendingResult<QuestionEntry>, requestClock = this.snapshot.value.clock): void {
    this.adoptAuthority('question', result, requestClock)
  }

  adoptPermissions(result: PendingResult<PermissionEntry>, requestClock = this.snapshot.value.clock): void {
    this.adoptAuthority('permission', result, requestClock)
  }

  async replyQuestion(directory: string, id: string, answers: string[][]): Promise<void> {
    const key = workflowKey('question', directory, id)
    const request = this.requireRequest(key, 'question')
    await this.mutate(key, async (signal) => {
      await this.dependencies.replyQuestion(id, answers, { directory, signal })
    }, 'replied', answers)
    void request
  }

  async rejectQuestion(directory: string, id: string): Promise<void> {
    const key = workflowKey('question', directory, id)
    this.requireRequest(key, 'question')
    await this.mutate(key, async (signal) => {
      await this.dependencies.rejectQuestion(id, { directory, signal })
    }, 'rejected', null)
  }

  async replyPermission(directory: string, id: string, reply: PermissionReply): Promise<void> {
    const key = workflowKey('permission', directory, id)
    const request = this.requireRequest(key, 'permission')
    await this.mutate(key, async (signal) => {
      await this.dependencies.replyPermission(request.sessionID, id, reply, { directory, signal })
    }, reply, null)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.refreshController?.abort()
    this.refreshController = null
    for (const controller of this.writes.values()) controller.abort()
    this.writes.clear()
    this.scope.stop()
  }

  private adoptAsked(request: WorkflowRequest): boolean {
    const current = this.snapshot.value
    const existing = current.requests[request.key]
    if (existing !== undefined && existing.status !== 'asked') return false
    const requests = { ...current.requests, [request.key]: request }
    const visibleKeys = current.visibleKeys.includes(request.key)
      ? current.visibleKeys
      : [...current.visibleKeys, request.key]
    this.snapshot.value = { ...current, requests, visibleKeys, clock: current.clock + 1 }
    return true
  }

  private adoptAuthority(
    kind: 'question' | 'permission',
    result: PendingResult<QuestionEntry> | PendingResult<PermissionEntry>,
    requestClock: number,
  ): void {
    const current = this.snapshot.value
    if (kind === 'question') this.questionErrors = result.errors
    else this.permissionErrors = result.errors
    const requests: Record<string, WorkflowRequest> = { ...current.requests }
    const fullAuthority = result.authoritativeDirectories === null
      && result.discoveryComplete
      && result.truncated !== true
      && result.errors.length === 0
    const directories = fullAuthority
      ? null
      : new Set(result.authoritativeDirectories ?? result.items.map((item) => item.directory))
    const seen = new Set<string>()

    for (const entry of result.items) {
      const key = workflowKey(kind, entry.directory, entry.id)
      seen.add(key)
      const existing = requests[key]
      if (existing !== undefined && existing.mutation > requestClock) continue
      requests[key] = kind === 'question'
        ? questionRequest(entry as QuestionEntry, requestClock)
        : permissionRequest(entry as PermissionEntry, requestClock)
    }

    for (const [key, request] of Object.entries(requests)) {
      if (request.kind !== kind || request.status !== 'asked' || seen.has(key)) continue
      if (request.mutation > requestClock) continue
      if (directories === null || directories.has(request.directory)) delete requests[key]
    }

    const visibleKeys = current.visibleKeys.filter((key) => {
      const request = requests[key]
      return request !== undefined && request.status !== 'resolved'
    })
    for (const entry of result.items) {
      const key = workflowKey(kind, entry.directory, entry.id)
      if (requests[key]?.status === 'asked' && !visibleKeys.includes(key)) visibleKeys.push(key)
    }
    this.snapshot.value = {
      requests,
      visibleKeys,
      errors: [...this.questionErrors, ...this.permissionErrors],
      clock: current.clock + 1,
    }
  }

  private requireRequest<K extends 'question' | 'permission'>(
    key: string,
    kind: K,
  ): Extract<WorkflowRequest, { kind: K }> {
    this.assertActive()
    const request = this.snapshot.value.requests[key]
    if (request === undefined || request.kind !== kind) throw new Error(`Unknown ${kind} request: ${key}`)
    return request as Extract<WorkflowRequest, { kind: K }>
  }

  private async mutate(
    key: string,
    write: (signal: AbortSignal) => Promise<void>,
    resolution: string,
    answers: string[][] | null,
  ): Promise<void> {
    this.writes.get(key)?.abort()
    const controller = new AbortController()
    this.writes.set(key, controller)
    this.updateMutation(key, 'resolving', null, resolution, answers)
    try {
      await write(controller.signal)
      if (!controller.signal.aborted) this.updateMutation(key, 'resolved', null, resolution, answers)
    } catch (error) {
      if (!controller.signal.aborted) this.updateMutation(key, 'failed', errorMessage(error), null, answers)
      throw error
    } finally {
      if (this.writes.get(key) === controller) this.writes.delete(key)
    }
  }

  private resolveRequest(key: string, resolution: string): void {
    this.updateMutation(key, 'resolved', null, resolution, null)
  }

  private retireWrite(key: string): void {
    const controller = this.writes.get(key)
    if (controller === undefined) return
    controller.abort()
    this.writes.delete(key)
  }

  private updateMutation(
    key: string,
    status: WorkflowRequest['status'],
    error: string | null,
    resolution: string | null,
    answers: string[][] | null,
  ): void {
    const current = this.snapshot.value
    const request = current.requests[key]
    if (request === undefined) return
    const mutation = current.clock + 1
    const updated: WorkflowRequest = request.kind === 'question'
      ? {
          ...request,
          status,
          error,
          mutation,
          resolution: resolution === 'replied' || resolution === 'rejected' ? resolution : null,
          answers,
        }
      : {
          ...request,
          status,
          error,
          mutation,
          resolution: resolution === 'once' || resolution === 'always' || resolution === 'reject'
            ? resolution
            : null,
        }
    const visibleKeys = status === 'resolved'
      ? current.visibleKeys.filter((candidate) => candidate !== key)
      : current.visibleKeys.includes(key) ? current.visibleKeys : [...current.visibleKeys, key]
    this.snapshot.value = {
      ...current,
      requests: { ...current.requests, [key]: updated },
      visibleKeys,
      clock: mutation,
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('WorkflowStore is disposed')
  }
}

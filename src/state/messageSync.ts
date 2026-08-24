import type { MessageSkeleton, MessagesQuery, MessagesResult } from '../api/contracts'
import { getMessageFull, listMessages } from '../api/resources/messages'
import type { DirectoryRequestOptions } from '../api/resources/sessions'
import { ApiError } from '../api/transport'
import type { AuthorityCommitPolicy, AuthorityOperation } from './domain'
import { normalizeAuthorityMessage, normalizeMessagesResult, normalizeTransportFailure } from './normalizer'
import type { SessionMessageStore } from './SessionMessageStore'

export interface AuthorityReadIntent {
  operation: AuthorityOperation
  query?: MessagesQuery
}

export interface AuthorityPageRead {
  intent: AuthorityReadIntent
  requestClock: number
  result: MessagesResult
}

export type AuthorityReader = (
  sessionID: string,
  query: MessagesQuery,
  options: DirectoryRequestOptions,
) => Promise<MessagesResult>

export type AuthorityFullReader = (
  sessionID: string,
  messageID: string,
  options: DirectoryRequestOptions,
) => Promise<MessageSkeleton>

export interface AuthorityMessageRead {
  messageID: string
  requestClock: number
  result: MessageSkeleton
}

export interface MessageSyncDependencies {
  read?: AuthorityReader
  readFull?: AuthorityFullReader
  now?: () => number
  trailingMs?: number
  schedule?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  cancelSchedule?: (handle: ReturnType<typeof setTimeout>) => void
}

export class AuthorityCircuitOpenError extends Error {
  readonly retryAt: number

  constructor(retryAt: number) {
    super(`Authority reads are unavailable until ${retryAt}`)
    this.name = 'AuthorityCircuitOpenError'
    this.retryAt = retryAt
  }
}

export type AuthoritySyncResult =
  | { status: 'committed'; changed: boolean; read: AuthorityPageRead }
  | { status: 'failed'; error: unknown; retryAt: number | null }

export type AuthorityMessageSyncResult =
  | { status: 'committed'; changed: boolean; read: AuthorityMessageRead }
  | { status: 'failed'; error: unknown; retryAt: number | null }

interface TrailingRead {
  intent: AuthorityReadIntent
  policy: AuthorityCommitPolicy
}

function defaultPolicy(operation: AuthorityOperation): AuthorityCommitPolicy {
  switch (operation) {
    case 'page': return 'prepend'
    case 'delta': return 'merge-latest'
    case 'recovery': return 'resync'
    case 'initial':
    case 'refresh':
    case 'full':
      return 'replace'
  }
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted', 'AbortError')
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(abortError())
    signal.addEventListener('abort', aborted, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}

function authorityTransportFailure(error: unknown): ReturnType<typeof normalizeTransportFailure> {
  if (error instanceof ApiError && (error.detail.kind === 'http' || error.detail.kind === 'envelope')) {
    const retryAfterSeconds = error.detail.retryAfterSeconds
    if (retryAfterSeconds !== undefined) {
      return { abort: false, retryDelayMs: retryAfterSeconds * 1_000 }
    }
  }
  return normalizeTransportFailure(error)
}

export class MessageSyncCoordinator {
  readonly store: SessionMessageStore
  private readonly controllers = new Map<AuthorityOperation, AbortController>()
  private readonly trailing = new Map<AuthorityOperation, TrailingRead>()
  private readonly trailingMessages = new Map<AuthorityOperation, string>()
  private readonly read: AuthorityReader
  private readonly readFull: AuthorityFullReader
  private readonly now: () => number
  private readonly trailingMs: number
  private readonly scheduleTimer: NonNullable<MessageSyncDependencies['schedule']>
  private readonly cancelTimer: NonNullable<MessageSyncDependencies['cancelSchedule']>
  private circuitUntil = 0
  /** 遭 400 拒绝后弃用的 since token：在快照换上新 token 前不再用于差分请求。 */
  private droppedSinceToken: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(store: SessionMessageStore, dependencies: MessageSyncDependencies = {}) {
    this.store = store
    this.read = dependencies.read ?? listMessages
    this.readFull = dependencies.readFull ?? getMessageFull
    this.now = dependencies.now ?? Date.now
    this.trailingMs = dependencies.trailingMs ?? 0
    this.scheduleTimer = dependencies.schedule ?? ((callback, delayMs) => setTimeout(callback, delayMs))
    this.cancelTimer = dependencies.cancelSchedule ?? ((handle) => clearTimeout(handle))
  }

  get retryAt(): number | null {
    return this.circuitUntil > this.now() ? this.circuitUntil : null
  }

  async readAuthorityPage(intent: AuthorityReadIntent): Promise<AuthorityPageRead> {
    if (this.disposed) throw new Error('MessageSyncCoordinator is disposed')
    if (this.circuitUntil > this.now()) throw new AuthorityCircuitOpenError(this.circuitUntil)

    const previous = this.controllers.get(intent.operation)
    previous?.abort()
    const controller = new AbortController()
    this.controllers.set(intent.operation, controller)
    const requestClock = this.store.clock
    // §10.3 增量链路：delta 操作自动携带快照里的 nextSince token；无 token（首次）
    // 退化为全量请求，operation 仍为 delta —— 全量形状响应由 reducer 以 resync 策略
    // 整体替换（authority.full + operation delta 分支）。before 翻页与 since 互斥，不注入。
    const token = intent.operation === 'delta'
      && intent.query?.before === undefined
      && intent.query?.since === undefined
      ? this.store.snapshot.value.nextSince
      : null
    const usableToken = token !== null && token !== this.droppedSinceToken ? token : null
    const query: MessagesQuery = usableToken !== null
      ? { ...intent.query, since: usableToken }
      : intent.query ?? {}
    try {
      const result = await withAbort(this.read(
        this.store.sessionID,
        query,
        { directory: this.store.directory, signal: controller.signal },
      ), controller.signal)
      this.circuitUntil = 0
      return { intent, requestClock, result }
    } catch (error) {
      // 400 invalid_params（token 损坏/sid 失配/超长）视为客户端 bug 信号：
      // 告警并丢弃该 token，当次降级为无 since 全量拉取（新 token 由该响应重建）。
      if (usableToken !== null && error instanceof ApiError && error.detail.kind === 'http' && error.detail.status === 400) {
        console.warn(
          `[messages] since token 被服务端拒绝（${usableToken.slice(0, 16)}…），已丢弃并降级为全量拉取：`,
          error,
        )
        this.droppedSinceToken = usableToken
        const fallback = await withAbort(this.read(
          this.store.sessionID,
          intent.query ?? {},
          { directory: this.store.directory, signal: controller.signal },
        ), controller.signal)
        this.circuitUntil = 0
        return { intent, requestClock, result: fallback }
      }
      const delay = authorityTransportFailure(error).retryDelayMs
      if (delay !== null) this.circuitUntil = Math.max(this.circuitUntil, this.now() + delay)
      throw error
    } finally {
      if (this.controllers.get(intent.operation) === controller) this.controllers.delete(intent.operation)
    }
  }

  commitAuthoritySnapshot(read: AuthorityPageRead, policy = defaultPolicy(read.intent.operation)): boolean {
    return this.store.dispatch(normalizeMessagesResult(read.result, {
      directory: this.store.directory,
      sessionID: this.store.sessionID,
      operation: read.intent.operation,
      requestClock: read.requestClock,
      policy,
    }))
  }

  async readAuthorityMessage(messageID: string): Promise<AuthorityMessageRead> {
    if (this.disposed) throw new Error('MessageSyncCoordinator is disposed')
    if (this.circuitUntil > this.now()) throw new AuthorityCircuitOpenError(this.circuitUntil)

    const previous = this.controllers.get('full')
    previous?.abort()
    const controller = new AbortController()
    this.controllers.set('full', controller)
    const requestClock = this.store.clock
    try {
      const result = await withAbort(this.readFull(
        this.store.sessionID,
        messageID,
        { directory: this.store.directory, signal: controller.signal },
      ), controller.signal)
      this.circuitUntil = 0
      return { messageID, requestClock, result }
    } catch (error) {
      const delay = authorityTransportFailure(error).retryDelayMs
      if (delay !== null) this.circuitUntil = Math.max(this.circuitUntil, this.now() + delay)
      throw error
    } finally {
      if (this.controllers.get('full') === controller) this.controllers.delete('full')
    }
  }

  commitAuthorityMessage(read: AuthorityMessageRead): boolean {
    return this.store.dispatch(normalizeAuthorityMessage(read.result, {
      directory: this.store.directory,
      sessionID: this.store.sessionID,
      requestClock: read.requestClock,
    }))
  }

  async syncAuthorityMessage(messageID: string): Promise<AuthorityMessageSyncResult> {
    try {
      const read = await this.readAuthorityMessage(messageID)
      return { status: 'committed', changed: this.commitAuthorityMessage(read), read }
    } catch (error) {
      if (!authorityTransportFailure(error).abort) this.enqueueTrailingMessage(messageID)
      return { status: 'failed', error, retryAt: this.retryAt }
    }
  }

  async sync(intent: AuthorityReadIntent, policy = defaultPolicy(intent.operation)): Promise<AuthoritySyncResult> {
    try {
      const read = await this.readAuthorityPage(intent)
      return { status: 'committed', changed: this.commitAuthoritySnapshot(read, policy), read }
    } catch (error) {
      if (!authorityTransportFailure(error).abort) this.enqueueTrailing(intent, policy)
      return { status: 'failed', error, retryAt: this.retryAt }
    }
  }

  schedule(intent: AuthorityReadIntent, policy = defaultPolicy(intent.operation)): void {
    this.enqueueTrailing(intent, policy)
  }

  scheduleAuthorityMessage(messageID: string): void {
    this.enqueueTrailingMessage(messageID)
  }

  abort(operation: AuthorityOperation): void {
    this.controllers.get(operation)?.abort()
    this.controllers.delete(operation)
  }

  async flushTrailing(): Promise<void> {
    if (this.disposed) return
    if (this.circuitUntil > this.now()) {
      this.ensureTrailingTimer()
      return
    }
    if (this.timer !== null) {
      this.cancelTimer(this.timer)
      this.timer = null
    }
    const pending = [...this.trailing.values()]
    const pendingMessages = [...this.trailingMessages.entries()]
    this.trailing.clear()
    this.trailingMessages.clear()
    await Promise.all([
      ...pending.map(async ({ intent, policy }) => {
        const result = await this.sync(intent, policy)
        if (result.status === 'failed' && result.retryAt === null) this.trailing.delete(intent.operation)
      }),
      ...pendingMessages.map(async ([operation, messageID]) => {
        const result = await this.syncAuthorityMessage(messageID)
        if (result.status === 'failed' && result.retryAt === null) this.trailingMessages.delete(operation)
      }),
    ])
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
    this.trailing.clear()
    this.trailingMessages.clear()
    if (this.timer !== null) this.cancelTimer(this.timer)
    this.timer = null
  }

  private enqueueTrailing(intent: AuthorityReadIntent, policy: AuthorityCommitPolicy): void {
    this.trailing.set(intent.operation, { intent, policy })
    this.ensureTrailingTimer()
  }

  private enqueueTrailingMessage(messageID: string): void {
    this.trailingMessages.set('full', messageID)
    this.ensureTrailingTimer()
  }

  private ensureTrailingTimer(): void {
    if (this.timer !== null || this.disposed) return
    const delay = Math.max(this.trailingMs, this.circuitUntil - this.now() + this.trailingMs)
    this.timer = this.scheduleTimer(() => {
      this.timer = null
      void this.flushTrailing()
    }, delay)
  }
}

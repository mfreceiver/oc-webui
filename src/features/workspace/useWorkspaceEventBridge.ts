import { watch, type WatchStopHandle } from 'vue'
import type { ControlEvent, SseAdapter } from '../../sse'
import { createDomainEventNormalizer, sessionKey, type MessageRecovery, type SessionMessageStore } from '../../state'
import type { ErrorStore, MessageSyncCoordinator, WorkflowStore } from '../../state'

const RECOVERY_RETRY_DELAYS_MS = [250, 500, 1_000] as const
type TimerHandle = ReturnType<typeof setTimeout>

export interface BridgeSessionTarget {
  store: SessionMessageStore
  sync: Pick<MessageSyncCoordinator, 'schedule'>
  recovery: MessageRecovery
  expandedMessageIDs: ReadonlySet<string>
}
export interface WorkspaceEventDispatcherDependencies {
  fallbackDirectory(): string
  resolveSession(directory: string, sessionID: string): BridgeSessionTarget | null
  errors: Pick<ErrorStore, 'applyEvent'>
  workflow: Pick<WorkflowStore, 'applyEvent'>
  onDigest?: (event: Extract<ControlEvent, { type: 'session.digest' }>) => void
  onResync?: () => void
}
export interface WorkspaceEventDispatcher {
  (event: ControlEvent): void
  dispose(): void
}

export function createWorkspaceEventDispatcher(dependencies: WorkspaceEventDispatcherDependencies): WorkspaceEventDispatcher {
  interface RecoveryOwner {
    failures: number
    timer: TimerHandle | null
  }
  interface ObservedSession {
    target: BridgeSessionTarget
    stop: WatchStopHandle
    owner: RecoveryOwner | null
  }

  const normalizer = createDomainEventNormalizer()
  const observed = new Map<string, ObservedSession>()
  let disposed = false

  function cancelRecovery(session: ObservedSession): void {
    const timer = session.owner?.timer
    if (timer !== null && timer !== undefined) clearTimeout(timer)
    session.owner = null
  }

  function runRecovery(session: ObservedSession, owner: RecoveryOwner): void {
    if (disposed || session.owner !== owner) return
    owner.timer = null
    void session.target.recovery.resync({ revalidateMessageIDs: [...session.target.expandedMessageIDs] })
      .then(() => {
        if (session.owner === owner) cancelRecovery(session)
      })
      .catch(() => {
        if (disposed || session.owner !== owner) return
        const delay = RECOVERY_RETRY_DELAYS_MS[owner.failures]
        if (delay === undefined) {
          session.owner = null
          return
        }
        owner.failures += 1
        owner.timer = setTimeout(() => runRecovery(session, owner), delay)
      })
  }

  function recover(session: ObservedSession): void {
    if (session.owner !== null) return
    const owner: RecoveryOwner = { failures: 0, timer: null }
    session.owner = owner
    runRecovery(session, owner)
  }

  function observe(key: string, target: BridgeSessionTarget): ObservedSession {
    const existing = observed.get(key)
    if (existing !== undefined) {
      if (existing.target.store === target.store && existing.target.recovery === target.recovery) {
        existing.target = target
        return existing
      }
      cancelRecovery(existing)
      existing.stop()
    }

    let session: ObservedSession
    const stop = watch(
      () => target.store.snapshot.value.needsResync,
      (value) => { if (value) recover(session) },
      { flush: 'sync' },
    )
    session = { target, stop, owner: null }
    observed.set(key, session)
    return session
  }
  const dispatch = ((event: ControlEvent) => {
    if (disposed) return
    if (event.type === 'session.digest') {
      dependencies.onDigest?.(event)
    }
    if (event.type === 'resync') dependencies.onResync?.()
    const domain = normalizer.normalizeSse(event, dependencies.fallbackDirectory())
    if (domain === null || domain.type === 'transport.heartbeat' || domain.type === 'transport.meta') return
    if (domain.type === 'global.error') { dependencies.errors.applyEvent(domain); return }
    if (domain.type === 'workflow.asked' || domain.type === 'workflow.resolved') { dependencies.workflow.applyEvent(domain); return }
    if (domain.type === 'session.resync' && domain.sessionID === null) return
    if (!('sessionID' in domain) || domain.sessionID === null) return
    const target = dependencies.resolveSession(domain.directory, domain.sessionID)
    if (target === null) return
    const session = observe(sessionKey(domain.directory, domain.sessionID), target)
    if (domain.type === 'session.digest') {
      // revision 门控（§10.3 since 增量链路）：仅当 digest 显式携带 messagesRevision
      // 且与快照不一致（消息域确有变化）时才调度 delta；相同/缺席 → 什么都不做，
      // 消灭无条件全量拉取。先 dispatch 再比较快照前后值，等价于 event vs snapshot。
      const revisionBefore = target.store.snapshot.value.messagesRevision
      target.store.dispatch(domain)
      if (domain.messagesRevision !== null && domain.messagesRevision !== revisionBefore) {
        target.sync.schedule({ operation: 'delta' })
      }
      return
    }
    target.store.dispatch(domain)
    if (domain.type === 'session.resync') recover(session)
  }) as WorkspaceEventDispatcher
  dispatch.dispose = () => {
    if (disposed) return
    disposed = true
    for (const session of observed.values()) {
      cancelRecovery(session)
      session.stop()
    }
    observed.clear()
  }
  return dispatch
}

export function useWorkspaceEventBridge(adapters: readonly SseAdapter[], dependencies: WorkspaceEventDispatcherDependencies) {
  const dispatch = createWorkspaceEventDispatcher(dependencies)
  const unsubscribers = adapters.map((adapter) => adapter.subscribe(dispatch))
  return {
    dispatch,
    dispose: () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe())
      dispatch.dispose()
    },
  }
}

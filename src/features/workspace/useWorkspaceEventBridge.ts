import { watch, type WatchStopHandle } from 'vue'
import type { ControlEvent, SseAdapter, StructuredError } from '../../sse'
import { createDomainEventNormalizer, type MessageRecovery, type SessionMessageStore } from '../../state'
import type { MessageSyncCoordinator, WorkflowStore } from '../../state'

export interface BridgeSessionTarget {
  store: SessionMessageStore
  sync: Pick<MessageSyncCoordinator, 'schedule'>
  recovery: MessageRecovery
  expandedMessageIDs: ReadonlySet<string>
  setProviderError?: (error: StructuredError | null) => void
}
export interface WorkspaceEventDispatcherDependencies {
  fallbackDirectory(): string
  resolveSession(directory: string, sessionID: string): BridgeSessionTarget | null
  workflow: Pick<WorkflowStore, 'applyEvent'>
  onDigest?: (event: Extract<ControlEvent, { type: 'session.digest' }>) => void
  onResync?: () => void
}
export interface WorkspaceEventDispatcher {
  (event: ControlEvent): void
  dispose(): void
}

export function createWorkspaceEventDispatcher(dependencies: WorkspaceEventDispatcherDependencies): WorkspaceEventDispatcher {
  const normalizer = createDomainEventNormalizer()
  const observed = new Map<SessionMessageStore, WatchStopHandle>()
  const recoveryInFlight = new Set<SessionMessageStore>()
  let disposed = false
  function recover(target: BridgeSessionTarget): void {
    if (recoveryInFlight.has(target.store)) return
    recoveryInFlight.add(target.store)
    void target.recovery.resync({ revalidateMessageIDs: [...target.expandedMessageIDs] }).finally(() => recoveryInFlight.delete(target.store))
  }
  function observe(target: BridgeSessionTarget): void {
    if (observed.has(target.store)) return
    observed.set(target.store, watch(() => target.store.snapshot.value.needsResync, (value) => { if (value) recover(target) }, { flush: 'sync' }))
  }
  const dispatch = ((event: ControlEvent) => {
    if (disposed) return
    if (event.type === 'session.digest') {
      dependencies.onDigest?.(event)
      if (event.lastError !== undefined) {
        dependencies.resolveSession(event.directory, event.sessionID)?.setProviderError?.(event.lastError)
      }
    }
    if (event.type === 'resync') dependencies.onResync?.()
    const domain = normalizer.normalizeSse(event, dependencies.fallbackDirectory())
    if (domain === null || domain.type === 'transport.heartbeat' || domain.type === 'transport.meta') return
    if (domain.type === 'workflow.asked' || domain.type === 'workflow.resolved') { dependencies.workflow.applyEvent(domain); return }
    if (domain.type === 'session.resync' && domain.sessionID === null) return
    if (!('sessionID' in domain) || domain.sessionID === null) return
    const target = dependencies.resolveSession(domain.directory, domain.sessionID)
    if (target === null) return
    observe(target)
    if (domain.type === 'session.digest') { target.store.dispatch(domain); target.sync.schedule({ operation: 'delta' }); return }
    target.store.dispatch(domain)
    if (domain.type === 'session.resync') recover(target)
  }) as WorkspaceEventDispatcher
  dispatch.dispose = () => {
    if (disposed) return
    disposed = true
    for (const stop of observed.values()) stop()
    observed.clear()
    recoveryInFlight.clear()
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

import { computed, effectScope, readonly, ref, watch, type ComputedRef, type InjectionKey, type Ref, type ShallowRef } from 'vue'
import { sendPrompt as sendPromptResource } from '../../../api/resources/messages'
import type { MessageSkeleton, PromptInput } from '../../../api/contracts'
import type { StructuredError } from '../../../sse'
import type { SessionSnapshot } from '../../../state/domain'
import { createMessageRecovery, type MessageRecovery } from '../../../state/messageRecovery'
import { MessageSyncCoordinator } from '../../../state/messageSync'
import { SessionMessageStore } from '../../../state/SessionMessageStore'
import { createSessionCommands, type SessionCommands } from '../../sessions/useSessionCommands'
import type { BridgeSessionTarget } from '../../workspace/useWorkspaceEventBridge'
import { sessionDrafts, type SessionDrafts } from '../useSessionDrafts'
import { useComposerPreferences, type ComposerModelSelection } from '../composer/useComposerPreferences'

export type ChatMutation = 'idle' | 'sending' | 'reverting' | 'forking' | 'aborting'
type TimerHandle = ReturnType<typeof setTimeout>
type SyncPort = Pick<MessageSyncCoordinator, 'sync' | 'syncAuthorityMessage' | 'schedule' | 'dispose'>

export interface ChatSessionController {
  readonly directory: string
  readonly sessionID: string
  readonly snapshot: ShallowRef<SessionSnapshot>
  readonly draft: Ref<string>
  readonly loading: Ref<boolean>
  readonly error: Ref<string | null>
  readonly mutation: Ref<ChatMutation>
  readonly selectedAgent: Ref<string | null>
  readonly selectedModel: Ref<ComposerModelSelection | null>
  readonly providerError: Ref<StructuredError | null>
  readonly expandedMessageIDs: ComputedRef<readonly string[]>
  readonly authorityMessages: ComputedRef<MessageSkeleton[]>
  readonly eventTarget: BridgeSessionTarget
  loadInitial(): Promise<void>
  loadMore(): Promise<void>
  send(): Promise<boolean>
  selectAgent(agent: string | null): void
  selectModel(model: ComposerModelSelection | null): void
  retryProviderError(): Promise<void>
  revert(messageID: string): Promise<boolean>
  fork(messageID?: string): Promise<boolean>
  abort(): Promise<boolean>
  setExpanded(messageID: string, expanded: boolean): void
  recover(): Promise<void>
  dispose(): void
}

export const CHAT_SESSION_CONTROLLER: InjectionKey<ChatSessionController> = Symbol('ChatSessionController')

export interface ChatSessionControllerOptions {
  directory: string
  sessionID: string
  store?: SessionMessageStore
  sync?: SyncPort
  recovery?: MessageRecovery
  commands?: SessionCommands
  drafts?: SessionDrafts
  sendPrompt?: typeof sendPromptResource
  schedule?: (callback: () => void, delayMs: number) => TimerHandle
  cancelSchedule?: (handle: TimerHandle) => void
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }

export function createChatSessionController(options: ChatSessionControllerOptions): ChatSessionController {
  const store = options.store ?? new SessionMessageStore(options.directory, options.sessionID)
  const snapshot = store.snapshot
  const sync = options.sync ?? new MessageSyncCoordinator(store)
  const recovery = options.recovery ?? createMessageRecovery(store, sync as MessageSyncCoordinator)
  const commands = options.commands ?? createSessionCommands()
  const drafts = options.drafts ?? sessionDrafts
  const sendPrompt = options.sendPrompt ?? sendPromptResource
  const schedule = options.schedule ?? ((callback, delay) => setTimeout(callback, delay))
  const cancelSchedule = options.cancelSchedule ?? ((handle) => clearTimeout(handle))
  const scope = effectScope(true)
  const draft = ref(drafts.restore(options.directory, options.sessionID))
  const preferences = useComposerPreferences(options.directory)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const providerError = ref<StructuredError | null>(null)
  const mutation = ref<ChatMutation>('idle')
  const expanded = ref(new Set<string>())
  const catchups = new Map<string, TimerHandle>()
  const authorityMessages = computed<MessageSkeleton[]>(() => snapshot.value.order.flatMap((messageID) => {
    const entity = snapshot.value.entities[messageID]
    if (entity === undefined) return []
    const message: MessageSkeleton = {
      info: entity.info,
      parts: entity.partOrder.flatMap((partID) => {
        const part = entity.parts[partID]
        return part === undefined ? [] : [part.raw]
      }),
    }
    if (entity.contentFingerprint !== null) message.contentFingerprint = entity.contentFingerprint
    return [message]
  }))
  let disposed = false

  scope.run(() => {
    watch(draft, (value) => drafts.save(options.directory, options.sessionID, value), { flush: 'sync' })
    watch(
      snapshot,
      async (nextSnapshot, previousSnapshot) => {
        const next = nextSnapshot.generation
        const previous = previousSnapshot?.generation
        if (next === null || next.phase === 'streaming' || (next.messageID === previous?.messageID && next.phase === previous.phase)) return
        const result = await sync.syncAuthorityMessage(next.messageID)
        if (disposed || result.status !== 'failed') return
        const old = catchups.get(next.messageID)
        if (old !== undefined) cancelSchedule(old)
        catchups.set(next.messageID, schedule(() => {
          catchups.delete(next.messageID)
          void sync.sync({ operation: 'refresh' })
        }, 60_000))
      },
      { flush: 'sync' },
    )
  })

  async function loadInitial(): Promise<void> {
    loading.value = true; error.value = null
    const result = await sync.sync({ operation: 'initial' })
    loading.value = false
    if (result.status === 'failed') error.value = message(result.error)
  }

  async function loadMore(): Promise<void> {
    const before = snapshot.value.nextCursor
    if (before === null || loading.value) return
    loading.value = true; error.value = null
    const result = await sync.sync({ operation: 'page', query: { before } }, 'prepend')
    loading.value = false
    if (result.status === 'failed') error.value = message(result.error)
  }

  async function send(): Promise<boolean> {
    const text = draft.value.trim()
    if (text === '' || mutation.value !== 'idle') return false
    mutation.value = 'sending'; error.value = null
    try {
      const input: PromptInput = { parts: [{ type: 'text', text }] }
      if (preferences.selectedAgent.value !== null) input.agent = preferences.selectedAgent.value
      if (preferences.selectedModel.value !== null) input.model = { ...preferences.selectedModel.value }
      await sendPrompt(options.sessionID, input, { directory: options.directory })
      draft.value = ''
      return true
    } catch (cause) {
      error.value = message(cause)
      return false
    } finally { mutation.value = 'idle' }
  }

  async function runCommand(kind: Exclude<ChatMutation, 'idle' | 'sending'>, action: () => Promise<void>): Promise<boolean> {
    if (mutation.value !== 'idle') return false
    mutation.value = kind; error.value = null
    try { await action(); return true }
    catch (cause) { error.value = message(cause); return false }
    finally { mutation.value = 'idle' }
  }

  const eventTarget: BridgeSessionTarget = {
    store,
    sync,
    recovery,
    get expandedMessageIDs() { return expanded.value },
    setProviderError(value) { providerError.value = value },
  }
  return {
    directory: options.directory,
    sessionID: options.sessionID,
    snapshot,
    draft,
    loading: readonly(loading) as Ref<boolean>,
    error: readonly(error) as Ref<string | null>,
    mutation: readonly(mutation) as Ref<ChatMutation>,
    selectedAgent: preferences.selectedAgent,
    selectedModel: preferences.selectedModel,
    providerError: readonly(providerError) as Ref<StructuredError | null>,
    expandedMessageIDs: computed(() => [...expanded.value]),
    authorityMessages,
    eventTarget,
    loadInitial,
    loadMore,
    send,
    selectAgent: preferences.selectAgent,
    selectModel: preferences.selectModel,
    async retryProviderError() {
      try {
        await recovery.resync({ revalidateMessageIDs: [...expanded.value] })
        providerError.value = null
      } catch (cause) { error.value = message(cause) }
    },
    revert: (messageID) => runCommand('reverting', () => commands.revert(options.sessionID, options.directory, messageID)),
    fork: (messageID) => runCommand('forking', () => commands.fork(options.sessionID, options.directory, messageID)),
    abort: () => runCommand('aborting', () => commands.abort(options.sessionID, options.directory)),
    setExpanded(messageID, value) {
      const next = new Set(expanded.value)
      if (value) next.add(messageID); else next.delete(messageID)
      expanded.value = next
    },
    async recover() {
      try { await recovery.resync({ revalidateMessageIDs: [...expanded.value] }) }
      catch (cause) { error.value = message(cause) }
    },
    dispose() {
      if (disposed) return
      disposed = true
      scope.stop()
      for (const handle of catchups.values()) cancelSchedule(handle)
      catchups.clear()
      sync.dispose()
      store.dispose()
    },
  }
}

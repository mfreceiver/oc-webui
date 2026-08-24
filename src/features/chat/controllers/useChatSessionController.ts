import { computed, effectScope, readonly, ref, shallowRef, watch, type ComputedRef, type InjectionKey, type Ref, type ShallowRef } from 'vue'
import type { ProviderEntry } from '../../../api/contracts/catalogs'
import { sendPrompt as sendPromptResource } from '../../../api/resources/messages'
import { executeCommand as executeCommandResource, getChildren as getChildrenResource, getSessionStatus as getSessionStatusResource } from '../../../api/resources/sessions'
import type { SessionSkeletonV4, SessionStatus } from '../../../api/contracts/sessions'
import { getProviders, listCommands } from '../../../api/resources/catalogs'
import type { CommandInput, MessageSkeleton, PromptInput } from '../../../api/contracts'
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

interface ProjectedTokenUsage {
  total: number
  input?: number
  output?: number
  reasoning?: number
  cache?: { read?: number; write?: number }
}

interface ProjectedLastRequestTokens {
  tokens: ProjectedTokenUsage
  model: string | null
  providerID: string | null
  agent: string | null
}

interface ProjectedContextUsage {
  tokens: ProjectedTokenUsage
  limit: number
  estimated?: boolean
}

interface ProjectedTodoSnapshot {
  items: Array<{ content: string; status: string }>
  completed: number
}

interface SessionComposerSelection {
  agent: string | null
  model: ComposerModelSelection | null
}

export interface ChatSessionController {
  readonly directory: string
  readonly sessionID: string
  readonly snapshot: ShallowRef<SessionSnapshot>
  readonly draft: Ref<string>
  readonly loading: Ref<boolean>
  readonly error: Ref<string | null>
  readonly mutation: Ref<ChatMutation>
  readonly selfBusy: Ref<boolean>
  readonly busyChildCount: Ref<number>
  readonly selectedAgent: Ref<string | null>
  readonly selectedModel: Ref<ComposerModelSelection | null>
  readonly expandedMessageIDs: ComputedRef<readonly string[]>
  readonly authorityMessages: ComputedRef<MessageSkeleton[]>
  readonly contextUsage: ComputedRef<ProjectedContextUsage | null>
  readonly lastRequestTokens: ComputedRef<ProjectedLastRequestTokens | null>
  readonly todos: ComputedRef<ProjectedTodoSnapshot | null>
  readonly sessionTitle: Ref<string | null>
  readonly eventTarget: BridgeSessionTarget
  loadInitial(): Promise<void>
  loadMore(): Promise<void>
  send(): Promise<boolean>
  selectAgent(agent: string | null): void
  selectModel(model: ComposerModelSelection | null): void
  setSessionTitle(title: string | null | undefined): void
  retryProviderError(): Promise<void>
  revert(messageID: string): Promise<boolean>
  fork(messageID?: string): Promise<boolean>
  abort(): Promise<boolean>
  refreshSessionStatus(): Promise<void>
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
  executeCommand?: typeof executeCommandResource
  listCommands?: typeof listCommands
  schedule?: (callback: () => void, delayMs: number) => TimerHandle
  cancelSchedule?: (handle: TimerHandle) => void
  getSessionStatus?: typeof getSessionStatusResource
  getChildren?: typeof getChildrenResource
  /** 会话状态轮询间隔；0 = 禁用（测试用手动 refreshSessionStatus）。 */
  statusPollMs?: number
  providers?: Readonly<ShallowRef<ProviderEntry[]>>
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error) }

const FALLBACK_CONTEXT_LIMIT = 200_000

/** 会话 busy 指示（composer 计数 pill / 强制中止）的默认轮询间隔。 */
const SESSION_STATUS_POLL_MS = 15_000

/** 子树遍历（busy 计数与强制中止收集）的节点上限，防环与失控。 */
const SUBTREE_NODE_LIMIT = 64

function objectValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function tokenUsage(value: unknown): ProjectedTokenUsage | null {
  const raw = objectValue(value)
  const total = finiteNumber(raw?.['total'])
  if (total === undefined || total <= 0) return null
  const usage: ProjectedTokenUsage = { total }
  const input = finiteNumber(raw?.['input'])
  const output = finiteNumber(raw?.['output'])
  const reasoning = finiteNumber(raw?.['reasoning'])
  if (input !== undefined) usage.input = input
  if (output !== undefined) usage.output = output
  if (reasoning !== undefined) usage.reasoning = reasoning
  const cache = objectValue(raw?.['cache'])
  const read = finiteNumber(cache?.['read'])
  const write = finiteNumber(cache?.['write'])
  if (read !== undefined || write !== undefined) {
    usage.cache = {}
    if (read !== undefined) usage.cache.read = read
    if (write !== undefined) usage.cache.write = write
  }
  return usage
}

function resolveContextLimit(providers: ProviderEntry[], providerID: string, modelID: string): { limit: number; estimated: boolean } {
  const provider = providers.find((entry) => entry.id === providerID)
  const ownLimit = provider?.models.find((model) => model.id === modelID)?.limit?.context
  if (typeof ownLimit === 'number' && Number.isFinite(ownLimit) && ownLimit > 0) {
    return { limit: ownLimit, estimated: false }
  }
  const providerLimit = Math.max(0, ...(provider?.models.map((model) => model.limit?.context ?? 0) ?? []))
  return providerLimit > 0
    ? { limit: providerLimit, estimated: true }
    : { limit: FALLBACK_CONTEXT_LIMIT, estimated: true }
}

function latestSessionComposerSelection(snapshot: SessionSnapshot): SessionComposerSelection {
  let agent: string | null = null
  let model: ComposerModelSelection | null = null
  for (let index = snapshot.order.length - 1; index >= 0; index -= 1) {
    const info = snapshot.entities[snapshot.order[index]!]?.info
    if (info === undefined || (info.role !== 'assistant' && info.role !== 'user')) continue
    if (agent === null) agent = stringValue(info.agent)
    if (model === null) {
      const providerID = stringValue(info.providerID)
      const modelID = stringValue(info.modelID)
      if (providerID !== null && modelID !== null) model = { providerID, modelID }
    }
    if (agent !== null && model !== null) break
  }
  return { agent, model }
}

export function createChatSessionController(options: ChatSessionControllerOptions): ChatSessionController {
  const store = options.store ?? new SessionMessageStore(options.directory, options.sessionID)
  const snapshot = store.snapshot
  const sync = options.sync ?? new MessageSyncCoordinator(store)
  const recovery = options.recovery ?? createMessageRecovery(store, sync as MessageSyncCoordinator)
  const commands = options.commands ?? createSessionCommands()
  const drafts = options.drafts ?? sessionDrafts
  const sendPrompt = options.sendPrompt ?? sendPromptResource
  const executeCommand = options.executeCommand ?? executeCommandResource
  const loadCommands = options.listCommands ?? listCommands
  /** 已知命令名集合（小写）。null = 尚未加载/加载失败 → 不拦截，按普通 prompt 发送。 */
  const knownCommands = shallowRef<Set<string> | null>(null)
  let commandsPromise: Promise<void> | null = null

  /** 首次发送 /xxx 时懒加载命令目录（失败降级为普通 prompt，参考 ocdroid 分类路由）。 */
  function ensureCommands(): Promise<void> {
    if (commandsPromise === null) {
      commandsPromise = loadCommands()
        .then((entries) => { knownCommands.value = new Set(entries.map((entry) => entry.name.toLowerCase())) })
        .catch(() => { knownCommands.value = null })
    }
    return commandsPromise
  }
  const schedule = options.schedule ?? ((callback, delay) => setTimeout(callback, delay))
  const cancelSchedule = options.cancelSchedule ?? ((handle) => clearTimeout(handle))
  const ownedProviders = shallowRef<ProviderEntry[]>([])
  const providers = options.providers ?? ownedProviders
  const scope = effectScope(true)
  const draft = ref(drafts.restore(options.directory, options.sessionID))
  const preferences = useComposerPreferences(options.directory)
  const defaultAgent = preferences.selectedAgent.value
  const defaultModel = preferences.selectedModel.value === null ? null : { ...preferences.selectedModel.value }
  let agentManuallySelected = false
  let modelManuallySelected = false
  const loading = ref(false)
  const error = ref<string | null>(null)
  const mutation = ref<ChatMutation>('idle')
  const selfBusy = ref(false)
  const busyChildCount = ref(0)
  const getSessionStatusDep = options.getSessionStatus ?? getSessionStatusResource
  const getChildrenDep = options.getChildren ?? getChildrenResource
  let statusTimer: ReturnType<typeof setInterval> | null = null
  const sessionTitle = ref<string | null>(null)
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
  const lastRequestTokens = computed<ProjectedLastRequestTokens | null>(() => {
    for (let index = snapshot.value.order.length - 1; index >= 0; index -= 1) {
      const entity = snapshot.value.entities[snapshot.value.order[index]!]
      if (entity?.info.role !== 'assistant') continue
      const info = objectValue(entity.info)
      const tokens = tokenUsage(info?.['tokens'])
      if (tokens === null) continue
      return {
        tokens,
        model: stringValue(info?.['modelID']) ?? stringValue(info?.['model']),
        providerID: stringValue(info?.['providerID']),
        agent: stringValue(info?.['agent']),
      }
    }
    return null
  })
  const contextSample = computed(() => {
    for (let index = snapshot.value.order.length - 1; index >= 0; index -= 1) {
      const entity = snapshot.value.entities[snapshot.value.order[index]!]
      if (entity?.info.role !== 'assistant') continue
      const info = objectValue(entity.info)
      const tokens = tokenUsage(info?.['tokens'])
      const providerID = stringValue(info?.['providerID'])
      const modelID = stringValue(info?.['modelID']) ?? stringValue(info?.['model'])
      if (tokens !== null && providerID !== null && modelID !== null) return { tokens, providerID, modelID }
    }
    return null
  })
  const contextUsage = computed<ProjectedContextUsage | null>(() => {
    const sample = contextSample.value
    if (sample === null) return null
    return { tokens: sample.tokens, ...resolveContextLimit(providers.value, sample.providerID, sample.modelID) }
  })
  const todos = computed<ProjectedTodoSnapshot | null>(() => {
    for (let messageIndex = snapshot.value.order.length - 1; messageIndex >= 0; messageIndex -= 1) {
      const entity = snapshot.value.entities[snapshot.value.order[messageIndex]!]
      if (entity?.info.role !== 'assistant') continue
      for (let partIndex = entity.partOrder.length - 1; partIndex >= 0; partIndex -= 1) {
        const raw = objectValue(entity.parts[entity.partOrder[partIndex]!]?.raw)
        const state = objectValue(raw?.['state'])
        const tool = stringValue(raw?.['tool']) ?? stringValue(state?.['tool']) ?? stringValue(state?.['name'])
        if (tool !== 'todowrite') continue
        const rawTodos = objectValue(state?.['input'])?.['todos']
        if (!Array.isArray(rawTodos)) return null
        const items = rawTodos.flatMap((value) => {
          const item = objectValue(value)
          const content = stringValue(item?.['content'])
          const status = stringValue(item?.['status'])
          return content !== null && status !== null ? [{ content, status }] : []
        })
        return items.length > 0
          ? { items, completed: items.filter((item) => item.status === 'completed').length }
          : null
      }
    }
    return null
  })
  let disposed = false
  let initialLoadGeneration = 0
  let providerLoad: AbortController | null = null

  scope.run(() => {
    watch(draft, (value) => drafts.save(options.directory, options.sessionID, value), { flush: 'sync' })
    watch(snapshot, (nextSnapshot) => {
      const selection = latestSessionComposerSelection(nextSnapshot)
      if (!agentManuallySelected) preferences.selectedAgent.value = selection.agent ?? defaultAgent
      if (!modelManuallySelected) preferences.selectedModel.value = selection.model ?? defaultModel
    }, { immediate: true, flush: 'sync' })
    if (options.providers === undefined) {
      watch(contextSample, (sample) => {
        if (sample === null || ownedProviders.value.length > 0 || providerLoad !== null) return
        const controller = new AbortController()
        providerLoad = controller
        void getProviders({ signal: controller.signal })
          .then((result) => { if (!controller.signal.aborted) ownedProviders.value = result.providers })
          .catch(() => undefined)
          .finally(() => { if (providerLoad === controller) providerLoad = null })
      }, { immediate: true })
    }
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
    const generation = ++initialLoadGeneration
    startStatusPolling()
    loading.value = true; error.value = null
    const result = await sync.sync({ operation: 'initial' })
    if (disposed || generation !== initialLoadGeneration) return
    loading.value = false
    error.value = result.status === 'failed' ? message(result.error) : null
  }

  async function loadMore(): Promise<void> {
    const before = snapshot.value.nextCursor
    if (before === null || loading.value) return
    loading.value = true; error.value = null
    const result = await sync.sync({ operation: 'page', query: { before } }, 'prepend')
    loading.value = false
    if (result.status === 'failed') error.value = message(result.error)
  }

  /** `/cmd args...` 拆分：command 去斜杠小写；arguments 为首个空白后的原样余串（可空）。 */
  function parseSlashCommand(text: string): { command: string; arguments: string } | null {
    const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text)
    if (match === null) return null
    return { command: match[1]!.toLowerCase(), arguments: match[2]!.trim() }
  }

  /** 发送链锁：busy/sending 期间允许继续发送（服务端把 prompt 排队到下一 turn 自动消费），
   * 本地按序 POST——并发 send 共享 mutation 状态机，若并行会导致先完成者把状态拨回 idle 而后者仍在飞。 */
  let sendChain: Promise<boolean> | null = null

  async function send(): Promise<boolean> {
    const text = draft.value.trim()
    if (text === '') return false
    const previous = sendChain
    const inflight = (async () => {
      if (previous !== null) await previous
      mutation.value = 'sending'; error.value = null
      try {
        const parsed = text.startsWith('/') ? parseSlashCommand(text) : null
        if (parsed !== null) await ensureCommands()
        if (parsed !== null && knownCommands.value?.has(parsed.command) === true) {
          const input: CommandInput = { command: parsed.command, arguments: parsed.arguments }
          if (preferences.selectedAgent.value !== null) input.agent = preferences.selectedAgent.value
          await executeCommand(options.sessionID, input, { directory: options.directory })
        } else {
          const input: PromptInput = { parts: [{ type: 'text', text }] }
          if (preferences.selectedAgent.value !== null) input.agent = preferences.selectedAgent.value
          if (preferences.selectedModel.value !== null) input.model = { ...preferences.selectedModel.value }
          await sendPrompt(options.sessionID, input, { directory: options.directory })
        }
        draft.value = ''
        selfBusy.value = true // 乐观置位：提示已受理，服务器侧 busy 由轮询校正
        void refreshSessionStatus()
        return true
      } catch (cause) {
        error.value = message(cause)
        return false
      } finally { mutation.value = 'idle' }
    })()
    sendChain = inflight
    // 链尾清理：仅当没有后继接链时清引用（已有后继则由后继自行清理）。
    void inflight.finally(() => { if (sendChain === inflight) sendChain = null })
    return inflight
  }

  async function runCommand(kind: Exclude<ChatMutation, 'idle' | 'sending'>, action: () => Promise<void>): Promise<boolean> {
    if (mutation.value !== 'idle') return false
    mutation.value = kind; error.value = null
    try { await action(); return true }
    catch (cause) { error.value = message(cause); return false }
    finally { mutation.value = 'idle' }
  }

  /** 广度优先收集子树会话 ID（自 + 全部后代）；单个 getChildren 失败跳过该分支。 */
  async function collectSubtreeIDs(): Promise<string[]> {
    const ids = [options.sessionID]
    const visited = new Set<string>([options.sessionID])
    const queue = [options.sessionID]
    while (queue.length > 0 && visited.size < SUBTREE_NODE_LIMIT) {
      const current = queue.shift()!
      let children: SessionSkeletonV4[]
      try { children = await getChildrenDep(current, { directory: options.directory }) }
      catch { continue }
      for (const child of children) {
        if (visited.has(child.id) || visited.size >= SUBTREE_NODE_LIMIT) continue
        visited.add(child.id)
        ids.push(child.id)
        queue.push(child.id)
      }
    }
    return ids
  }

  /** 会话状态刷新：selfBusy（自身）+ busyChildCount（全部 busy 后代，递归）。 */
  async function refreshSessionStatus(): Promise<void> {
    if (disposed) return
    try {
      const statuses: Record<string, SessionStatus> = await getSessionStatusDep({ directory: options.directory })
      if (disposed) return
      selfBusy.value = statuses[options.sessionID]?.type === 'busy'
      let count = 0
      const visited = new Set<string>([options.sessionID])
      const queue = [options.sessionID]
      while (queue.length > 0 && visited.size < SUBTREE_NODE_LIMIT) {
        const current = queue.shift()!
        let children: SessionSkeletonV4[]
        try { children = await getChildrenDep(current, { directory: options.directory }) }
        catch { continue }
        for (const child of children) {
          if (visited.has(child.id) || visited.size >= SUBTREE_NODE_LIMIT) continue
          visited.add(child.id)
          if (statuses[child.id]?.type === 'busy') count += 1
          queue.push(child.id)
        }
      }
      busyChildCount.value = count
    } catch {
      // 状态端点失败：保持既有指示，不打断聊天。
    }
  }

  /** loadInitial 首次调用时启动（幂等）；statusPollMs<=0 禁用。 */
  function startStatusPolling(): void {
    const interval = options.statusPollMs ?? SESSION_STATUS_POLL_MS
    if (statusTimer !== null || interval <= 0) return
    void refreshSessionStatus()
    statusTimer = setInterval(() => { void refreshSessionStatus() }, interval)
  }

  const eventTarget: BridgeSessionTarget = {
    store,
    sync,
    recovery,
    get expandedMessageIDs() { return expanded.value },
  }
  return {
    directory: options.directory,
    sessionID: options.sessionID,
    snapshot,
    draft,
    loading: readonly(loading) as Ref<boolean>,
    error: readonly(error) as Ref<string | null>,
    mutation: readonly(mutation) as Ref<ChatMutation>,
    selfBusy: readonly(selfBusy) as Ref<boolean>,
    busyChildCount: readonly(busyChildCount) as Ref<number>,
    selectedAgent: preferences.selectedAgent,
    selectedModel: preferences.selectedModel,
    expandedMessageIDs: computed(() => [...expanded.value]),
    authorityMessages,
    contextUsage,
    lastRequestTokens,
    todos,
    sessionTitle: readonly(sessionTitle) as Ref<string | null>,
    eventTarget,
    loadInitial,
    loadMore,
    send,
    selectAgent(value) {
      agentManuallySelected = true
      preferences.selectAgent(value)
    },
    selectModel(value) {
      modelManuallySelected = true
      preferences.selectModel(value)
    },
    setSessionTitle(title) {
      const value = title?.trim()
      sessionTitle.value = value === undefined || value.length === 0 ? null : value
    },
    async retryProviderError() {
      try {
        await recovery.resync({ revalidateMessageIDs: [...expanded.value] })
      } catch (cause) { error.value = message(cause) }
    },
    revert: (messageID) => runCommand('reverting', () => commands.revert(options.sessionID, options.directory, messageID)),
    fork: (messageID) => runCommand('forking', () => commands.fork(options.sessionID, options.directory, messageID)),
    /** 强制中止：子代理运行中（busyChildCount>0）中止整个子树；否则仅当前会话。
        sending 态可用（打断本地在途发送）；reverting/forking/aborting 互斥拒绝。 */
    abort: async () => {
      if (mutation.value !== 'idle' && mutation.value !== 'sending') return false
      mutation.value = 'aborting'; error.value = null
      try {
        const ids = busyChildCount.value > 0 ? await collectSubtreeIDs() : [options.sessionID]
        await Promise.allSettled(ids.map((id) => commands.abort(id, options.directory)))
        return true
      } catch (cause) {
        error.value = message(cause)
        return false
      } finally {
        mutation.value = 'idle'
        selfBusy.value = false
        void refreshSessionStatus()
      }
    },
    refreshSessionStatus,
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
      providerLoad?.abort()
      providerLoad = null
      for (const handle of catchups.values()) cancelSchedule(handle)
      catchups.clear()
      if (statusTimer !== null) {
        clearInterval(statusTimer)
        statusTimer = null
      }
      sync.dispose()
      store.dispose()
    },
  }
}

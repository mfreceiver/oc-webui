<script lang="ts">
/**
 * 会话草稿暂存（模块级，跨 ChatView 实例存活）：未发送的输入框内容是
 * session 的属性——切走暂存、切回恢复、发送成功即出暂存。仅内存态，
 * 不落 localStorage（用户未要求跨刷新，刷新即弃）。空稿不占坑：
 * saveSessionDraft('') 语义 = 删除既有暂存（手动清空后切走不得复活旧稿）。
 * 上限 100 条：超限按插入序淘汰最旧；save 先删后插，最近暂存的最迟
 * 淘汰（LRU 语义）。普通 script 块 = 真模块作用域（script setup 顶层
 * 是每实例 setup 作用域，放这里无法跨实例存活）。
 */
const SESSION_DRAFT_LIMIT = 100
const sessionDrafts = new Map<string, string>()

function saveSessionDraft(sessionId: string, text: string): void {
  if (text === '') {
    sessionDrafts.delete(sessionId)
    return
  }
  sessionDrafts.delete(sessionId) // 已存在时重置插入序（LRU）
  sessionDrafts.set(sessionId, text)
  while (sessionDrafts.size > SESSION_DRAFT_LIMIT) {
    const oldest = sessionDrafts.keys().next().value
    if (oldest === undefined) break
    sessionDrafts.delete(oldest)
  }
}

function loadSessionDraft(sessionId: string): string {
  return sessionDrafts.get(sessionId) ?? ''
}
</script>

<script setup lang="ts">
// 中栏聊天主视图（redesign §3，自 MessageView 迁移）。
// 行为正确性关键逻辑一行不改地迁移：
//  - useMessages/useTokenStream/useCatalogs 接线（onAuthoritySettled/serverMerge 透传）；
//  - liveInList 判定与 session_idle→refreshImmediate 交接门（authorityRefreshMessageID/
//    idleNeedsFreshRead/authorityFreshRead/completeAuthorityRefresh/onAuthoritySettled）；
//  - liveHandover watch → token.clearLive；defineExpose({onDigest,onResync})；
//  - expand 缓存（expandCache 纯函数）与 rows 分组管线（buildRenderBlocks）。
// 模板按 §3 重写：ChatTopBar / ChatMessageList（用户气泡+助手全宽）/ StatusSlot /
// ChatComposer；滚动锚定与自动分页下沉 ChatMessageList；流式渲染走 useStreamPacer。
import { computed, onMounted, onUnmounted, provide, ref, toRef, watch } from 'vue'
import {
  type ExpandCategory,
  type ExpandFragmentResponse,
  type ExpandRef,
  type MessageSkeleton,
  type PermissionEntry,
  type PermissionReplyValue,
  type ProviderErrorShape,
  type QuestionEntry,
  type SessionStatusEntry,
} from '../../api/protocol'
import { finalizedPartsOf } from '../../api/protocol'
import { abortSession, executeCommand, forkSession, getFileRaw, revertSession, sendPrompt, sseReplayEnabled } from '../../api/endpoints'
import { errorCopy } from '../../api/errorCopy'
import {
  expandEnvelopeMatches,
  expandRefKey as refKey,
  expandRefSignature as refSignature,
  upsertExpandCache,
  type CachedExpand,
} from '../../chat/expandCache'
import { useMessages } from '../../composables/useMessages'
import { useSessionSubtree } from '../../composables/useSessionSubtree'
import { useTokenStream } from '../../composables/useTokenStream'
import { fileLinksEnabled, offHighlighterReady, onHighlighterReady } from '../../markdown/renderer'
import { cachedRenderMarkdown } from '../../markdown/renderCache'
import { useCatalogs } from '../../composables/useCatalogs'
import {
  useModelCatalog,
  type SelectedModel,
} from '../../composables/useModelCatalog'
import { useStreamPacer } from '../../composables/useStreamPacer'
import { dirBasename } from '../../utils/path'
import { basenameFromPath, triggerDownload } from '../../utils/fileDownload'
import { directoryColor } from '../../composables/useDirectoryColor'
import { resolveContextLimit } from './contextLimit'
import { LIVE_CLOSURE_ESCAPE_MS, isLiveHandoverSettled } from './handover'
import { narrowSessionModel } from '../../utils/model'
import { buildRenderBlocks, omittedRefForPart, userTextOf } from '../../chat/blocks'
import ChatTopBar from './ChatTopBar.vue'
import ChatMessageList, { BODY_CLICK_KEY, formatClock, type MessageRow, type MessageTokenUsage } from './ChatMessageList.vue'
import ChatComposer from './ChatComposer.vue'
import StatusSlot from './StatusSlot.vue'
import ProviderErrorCard from './ProviderErrorCard.vue'
import { IconSmartToy } from './icons'
import { type TokenStreamDiagnostics } from '../../composables/useRightPane'
import { getClosedTurn } from '../../composables/useTurnEdges'
import type { CompositeStatus } from '../../composables/useRecentSessions'
import type { ContextUsage } from '../panes/UsageRing.vue'

const props = withDefaults(defineProps<{
  sessionId: string
  directory: string
  /** serverMerge 能力探测结果（health.features.serverMerge === true）。 */
  serverMerge?: boolean
  /** 顶栏标题（会话 title；缺省回退 id 前 8 位）。 */
  sessionTitle?: string | null
  /** 当前会话状态（左栏 digest 驱动；StatusSlot Retry/Running 数据源）。 */
  sessionStatus?: SessionStatusEntry | null
  /** 无 sid 的 v4 session.error 直推帧（MainShell 保留结构化安全字段）。 */
  providerError?: ProviderErrorShape | string | null
  /** 当前会话 skeleton 的默认 agent（仅用于未显式选择时回填）。 */
  sessionAgent?: string | null
  /** 当前会话 skeleton 的模型标识，格式为 providerID/modelID。 */
  sessionModel?: string | null
  /** 控制面 SSE 连接态（顶栏状态点）。 */
  /** 选中会话的 question/permission 卡片（MainShell 已按 sessionID 过滤）。 */
  questions?: QuestionEntry[]
  permissions?: PermissionEntry[]
  /** q/p 卡片动作 per-key latch（`directory ${id}`）。 */
  pendingKeys?: string[]
  /** q/p 卡片动作错误（key 同上）。 */
  actionErrors?: Record<string, string>
  /** q/p 卡片已失效提示（一次性，可关闭）。 */
  staleNotice?: string | null
  /** one 档：顶栏显示左抽屉按钮；two/one 档：显示右抽屉按钮。 */
  showLeftToggle?: boolean
  showRightToggle?: boolean
  /**
   * 需求④：当前会话是 subagent（MainShell 由会话骨架 parentID 非空判定下传；
   * 缺省 false 不影响既有调用方/测试）——composer 整体替换为只读提示条，
   * 不发请求、不渲染发送控件。
   */
  subagent?: boolean
  /** 父会话标题（子会话在面包屑中显示「父 / 子」）。 */
  parentTitle?: string | null
  /** T8（ux-batch-d #6）：composite busy 状态（MainShell selectedComposite 下发）。 */
  sessionComposite?: CompositeStatus | null
  /** T8（ux-batch-d #6）：子任务拓扑不完整（topologyComplete=false）。 */
  topologyIncomplete?: boolean
  /** T10（ux-batch-d #13）：分支许可（MainShell 由 parentID 非空判定下发；缺省 true）。 */
  canFork?: boolean
}>(), { canFork: true })

const emit = defineEmits<{
  toggleLeft: []
  toggleRight: []
  questionReply: [card: QuestionEntry, answers: string[][]]
  questionReject: [card: QuestionEntry]
  permissionReply: [card: PermissionEntry, value: PermissionReplyValue, message?: string]
  dismissStaleNotice: []
  /** 需求 2：SubAgentCard 导航子会话（directory = 当前会话资源目录——
   *  子会话与父同目录是常态；MainShell 接 onSelectSession 选择链）。 */
  selectSubagent: [sessionId: string, directory: string]
  /** T10（#13）：编排反馈（撤回/分支/状态机提示；MainShell 接 showToast）。 */
  toast: [message: string, variant?: 'info' | 'success' | 'warning' | 'error']
  /** T10（#13）：分支已创建（MainShell 接 选中新会话+刷新+toast 编排）。 */
  forkCreated: [session: { id: string; directory: string }]
}>()

// F2（rev-sgpt 终审）：directory 必填非空——会话资源按目录绑定，缺失属编程错误。
const directoryRef = computed<string>(() => props.directory)

/* --------------------------------------------------------------------------
 * M3（Wave 1）：agent 选择器接线（v4.5.2 起 command 清单回归——/command 补全）
 * ------------------------------------------------------------------------ */

/** ref to ChatMessageList for scroll-to-bottom on send. */
const messageListRef = ref<InstanceType<typeof ChatMessageList> | null>(null)

/** 选中 agent（会话内状态；null = 默认不指定）。选中态持有在本组件——
 *  ChatComposer 为纯受控展示（F6 同源语义）。 */
const selectedAgent = ref<string | null>(null)
/** 选中模型（会话内受控状态；null = provider 自动选择）。 */
const selectedModel = ref<SelectedModel | null>(null)
/**
 * Wave 3 F3：用户是否手动改过选择（显式意图优先）。手动选过（含显式选
 * 「默认（自动）」）→ 本会话内不再自动回填上一轮的 agent/model；会话/目录
 * 切换随选择一起重置，之后按新会话消息重新回填。
 */
const agentTouched = ref(false)
const modelTouched = ref(false)

/** catalog 按需加载（§6.1 红线：directory 跟随会话资源目录；目录切换重拉）。 */
const {
  agents: catalogAgents,
  commands: catalogCommands,
  loading: catalogsLoading,
  error: catalogsError,
  loaded: catalogsLoaded,
  load: loadCatalogs,
  refresh: refreshCatalogs,
} = useCatalogs(directoryRef)
const {
  providers: modelProviders,
  loading: modelsLoading,
  error: modelsError,
  refresh: refreshModels,
} = useModelCatalog(directoryRef)

/**
 * 会话/目录边界：均重置 agent 选择——
 *  - 会话边界：选择不跨会话残留；
 *  - F4（rev-sgpt）：agent catalog 随目录绑定（§6.1），selectedAgent 是
 *    目录派生状态，切目录即失效（旧目录选中的 agent 不得存活到新目录）。
 * 残余窗口（目录切换在途期）由 send() 的 catalogsLoaded 守卫兜底。
 */
watch(
  () => [props.sessionId, props.directory] as const,
  () => {
    selectedAgent.value = null
    selectedModel.value = null
    // F3：边界重置同时解除「手动改过」标记——新会话重新按消息回填。
    agentTouched.value = false
    modelTouched.value = false
  },
)

function onSelectAgent(name: string | null): void {
  selectedAgent.value = name
  agentTouched.value = true // F3：任何显式选择（含默认）都锁定用户意图
}

function onSelectModel(model: SelectedModel | null): void {
  selectedModel.value = model
  modelTouched.value = true
}

/** 同目录 refresh 也可能删除模型；catalog 落地后立即淘汰陈旧选择。 */
watch(modelProviders, (providers) => {
  const selected = selectedModel.value
  if (selected === null) return
  const exists = providers.some(
    (provider) =>
      provider.id === selected.providerID &&
      provider.models.some((model) => model.id === selected.modelID),
  )
  if (!exists) selectedModel.value = null
})

const {
  messages,
  loading,
  loadingMore,
  refreshing,
  recovering,
  error,
  recoveryError,
  hasMore,
  authorityWrite,
  authorityRequestSeq,
  loadInitial,
  loadMore,
  refresh,
  refreshImmediate,
  retryRecovery,
  fetchFullForLiveClosure, // β（修订六终态收口五步·步骤 3）：live 消息 /full 对账读
  adoptLiveClosureFull, // CQ-003：handover 前把 closure /full 终稿原位替换进列表
  syncAfterBarrier,
  onQuestionSettled,
  retireBarrierHint,
  onDigest,
  onResync,
} = useMessages(toRef(props, 'sessionId'), {
  directory: directoryRef,
  onAuthoritySettled: () => onAuthoritySettled(),
  // β（4.12.0 修订六终态收口五步·步骤 2/3 入口）：权威响应 items 落地回调——
  // live 消息仍含未完成 streamOwned part 时编排终态收口（见 onAuthorityItems）。
  onAuthorityItems: (items) => onAuthorityItems(items),
  // M3 Wave2：serverMerge 能力探测结果透传（缺省 false 等价现状——skeleton 客户端展开）。
  serverMerge: props.serverMerge === true,
})

// Token 流（M2）：挂载开流、卸载/切换关闭（composable 内 watch sid + scope dispose）。
// resync 帧上抛 → useMessages.onResync；session_idle 走 onSessionIdle 交接门。
// （4.12.0 修订六：token_memory_limit 已降级 advisory 零动作——token 层自行
// 吞掉，不再上抛，消息层无 memory-limit 恢复路径。）
// rev-3 BLOCK1：continuity resync 冻结回调发生在 freeze 之后、恢复读 bump
// 之前（同步链路，无 bump 穿插）——回调入口快照 authorityRequestSeq 即冻结
// 屏障水位，供 frozenRound 基线消费（懒建基线取当前值会引入「同拍 barrier
// 自证」误差：恢复读自身 bump 后发起，若基线取 bump 后水位，其响应永不
// 构成 post-freeze 证据）。
let pendingFreezeWatermark: number | null = null
const token = useTokenStream(toRef(props, 'sessionId'), {
  onResync: () => {
    pendingFreezeWatermark = authorityRequestSeq.value // rev-3 BLOCK1：continuity resync 冻结点水位
    onResync()
  },
  onSessionIdle: () => onSessionIdle(),
})
const subtree = useSessionSubtree()
const highlighterReady = ref(false)
// F-040：预热改订阅——挂载不触发 shiki 加载（普通文本会话零加载），首遇代码块
// 由 renderer 触发，就绪回调失效 rows 重渲染补上高亮。
const onHighlighter = (ready: boolean) => {
  highlighterReady.value = ready
}
onHighlighterReady(onHighlighter)
onMounted(() => {
  token.open()
  // M3：catalog 按需加载（useCatalogs 惰性——挂载即首次 load）。
  void loadCatalogs()
  // Wave 2：provider/model catalog 同样按需加载，失败由独立横幅重试。
  void refreshModels()
})
onUnmounted(() => {
  offHighlighterReady(onHighlighter)
  // 草稿暂存：卸载前最后落袋当前会话文本（模块级 Map 跨实例存活，
  // 重挂/新实例经 draft 初始化恢复；空稿走 save 的删除语义）。
  saveSessionDraft(props.sessionId, draft.value)
  cancelIdleFreshReadRetry()
  resetClosureEscape() // CQ-003（D2）：卸载不留逃逸 timer
  token.close()
})

// 集成层（MainShell）经模板 ref 投递 SSE 帧：
//  - onDigest：选中会话的 digest → 节流首页刷新；
//  - onResync：server.connected / resync → 节流恢复。
// §4.3 右栏数据源：原始消息供 DiffTab，窄类型行投影供 ContextTab。
const messageCount = computed(() => messages.value.length)

/**
 * Wave 3 F3：agent/model 默认沿用前一轮——会话消息落地（初始加载/刷新/交接）
 * 后，用户未手动改过选择时，从最新一条带 agent 信息的消息回填
 * （info.agent → selectedAgent；info.providerID+info.modelID → selectedModel），
 * chip 同步显示；两项独立（只动过 agent 不影响 model 回填）。手动选「默认
 * （自动）」= 清空 + touched → 本会话不再回填（显式意图优先）。
 */
watch(
  [messages, () => props.sessionAgent, () => props.sessionModel],
  ([list, sessionAgent, sessionModel]) => {
  if (agentTouched.value && modelTouched.value) return
  let agent: string | null | undefined // undefined = 尚未在消息里见到
  let model: SelectedModel | null | undefined
  for (let i = list.length - 1; i >= 0; i--) {
    const info = list[i].info as Record<string, unknown>
    if (agent === undefined) {
      const a = info.agent
      if (typeof a === 'string' && a !== '') agent = a
    }
    if (model === undefined) {
      const p = info.providerID
      const m = info.modelID
      if (typeof p === 'string' && p !== '' && typeof m === 'string' && m !== '') {
        model = { providerID: p, modelID: m }
      }
    }
    if (agent !== undefined && model !== undefined) break
  }
    if (!agentTouched.value) {
      selectedAgent.value =
        agent ?? (typeof sessionAgent === 'string' && sessionAgent !== '' ? sessionAgent : null)
    }
    if (!modelTouched.value) selectedModel.value = model ?? parseSessionModel(sessionModel)
  },
  { immediate: true },
)

function parseSessionModel(value: string | null | undefined): SelectedModel | null {
  if (typeof value !== 'string' || value === '') return null
  const separator = value.includes('/') ? '/' : value.includes(':') ? ':' : ''
  if (separator === '') return null
  const [providerID, ...modelParts] = value.split(separator)
  const modelID = modelParts.join(separator)
  if (providerID === '' || modelID === '') return null
  return { providerID, modelID }
}
const diagnostics = computed<TokenStreamDiagnostics>(() => ({
  status: token.status.value,
  heartbeatCount: token.heartbeatCount.value,
  lastEventAt: token.lastEventAt.value,
}))

/* ---------------------------------------------------------------------------
 * markdown 文件入口点击 → 应用内下载（终审 BLOCK①：同源 raw 链接不可导航）。
 * renderer 已把 gate 通过的文件链接中和为 href="#" + data-file-path（不可导航
 * 形态——右键/中键/复制地址只得到 '#'）；此处事件委托捕获点击，以当前会话
 * 资源目录（F2：directory 必填非空）为上下文经 getFileRaw 拉裸字节 →
 * triggerDownload（objectURL → click → revoke）。链接内 directory 参数不参与
 * 取数（会话资源按当前目录绑定）。VITE_ENABLE_FILE_LINKS 语义不变：只控制
 * renderer 是否产文件入口（此为纵深防御），此处再判一次。失败走既有 toast
 * 展示路径（errorCopy 文案），不引入新 UI。事件委托经 BODY_CLICK_KEY 注入到
 * 各消息行/流式文本，非文件链接不受影响。
 * ------------------------------------------------------------------------- */

/** v-html 容器统一点击委托。 */
function onMessageBodyClick(event: MouseEvent): void {
  if (!fileLinksEnabled()) return // 开关关闭：renderer 不产文件入口，此为纵深防御
  const anchor = (event.target as Element | null)?.closest?.('a[data-file-path]')
  if (!anchor) return
  const path = anchor.getAttribute('data-file-path')
  if (path === null || path === '') return
  event.preventDefault() // href="#" 接管：不让 hash 进地址栏
  void downloadFileLink(path)
}

/** 文件入口下载：Content-Type 保真 blob（响应头决定 blob.type），文件名取
 *  path 末段；错误经 toast 展示（errorCopy 统一文案）。 */
async function downloadFileLink(path: string): Promise<void> {
  try {
    const response = await getFileRaw(directoryRef.value, path)
    const blob = await response.blob()
    triggerDownload(blob, basenameFromPath(path))
  } catch (error) {
    emit('toast', `文件下载失败：${errorCopy(error)}`, 'error')
  }
}
provide(BODY_CLICK_KEY, onMessageBodyClick)

// 缓存纯语义（键/签名/envelope 校验/FIFO 上限）在 src/chat/expandCache.ts。
const expandedFragments = ref(new Map<string, CachedExpand>())

/**
 * category → fragment data 字段 → 回填目标 part 字段映射。
 * 规格边界：part_url/part_source/part_snapshot 当前在 blocks.ts 渲染为无内容
 * 语义的 tag，无 ExpandCard 入口——映射保留是为未来内容渲染升级直接可用。
 */
const EXPAND_DATA_FIELD: Partial<Record<ExpandCategory, string>> = {
  part_text: 'text',
  part_reasoning: 'text',
  part_state_output: 'output',
  part_state_error: 'error',
  part_state_input_full: 'input',
  part_state_metadata_full: 'metadata',
  part_state_attachments: 'attachments',
  part_url: 'url',
  part_source: 'source',
  part_snapshot: 'snapshot',
}

function responsePayload(expandRef: ExpandRef, response: ExpandFragmentResponse): unknown {
  const data = response.data as unknown as Record<string, unknown>
  const field = EXPAND_DATA_FIELD[expandRef.category]
  return field === undefined ? undefined : data[field]
}

function responseText(expandRef: ExpandRef, response: ExpandFragmentResponse): string | null {
  const value = responsePayload(expandRef, response)
  return typeof value === 'string' ? value : null
}

function expandedPart(part: { [key: string]: unknown }, expandRefs: ExpandRef[]): { [key: string]: unknown } {
  const ref = omittedRefForPart(part, expandRefs)
  if (ref === undefined) return part
  const cached = expandedFragments.value.get(refKey(ref))
  if (cached === undefined || cached.signature !== refSignature(ref)) return part
  const value = responsePayload(ref, cached.response)
  if (value === undefined || value === null) return part
  if (ref.category === 'part_text' || ref.category === 'part_reasoning') return { ...part, text: value }
  const stateFields: Record<string, string> = {
    part_state_output: 'output', part_state_error: 'error', part_state_input_full: 'input',
    part_state_metadata_full: 'metadata', part_state_attachments: 'attachments',
  }
  const field = stateFields[ref.category]
  if (field !== undefined) {
    const state = typeof part.state === 'object' && part.state !== null ? part.state as Record<string, unknown> : {}
    return { ...part, state: { ...state, [field]: value } }
  }
  const partFields: Partial<Record<ExpandCategory, string>> = {
    part_url: 'url',
    part_source: 'source',
    part_snapshot: 'snapshot',
  }
  const target = partFields[ref.category]
  return target === undefined ? part : { ...part, [target]: value }
}

function onExpanded(expandRef: ExpandRef, response: ExpandFragmentResponse): void {
  if (!expandEnvelopeMatches(expandRef, response)) return
  expandedFragments.value = upsertExpandCache(expandedFragments.value, expandRef, response)
}

function invalidateExpandCache(current: MessageSkeleton[]): void {
  const valid = new Map<string, string>()
  for (const message of current) {
    const messageRefs = Array.isArray(message.info?.expandRefs) ? message.info.expandRefs : []
    for (const part of partsOf(message)) {
      const ref = omittedRefForPart(part, messageRefs)
      if (ref !== undefined) valid.set(refKey(ref), refSignature(ref))
    }
  }
  const next = new Map<string, CachedExpand>()
  for (const [key, cached] of expandedFragments.value) {
    if (valid.get(key) === cached.signature) next.set(key, cached)
  }
  expandedFragments.value = next
}

watch(messages, invalidateExpandCache, { deep: true })

/** 缺省角色（info.role 缺失时不空白）。 */
function roleOf(m: MessageSkeleton): string {
  const role = m.info?.role
  return typeof role === 'string' && role !== '' ? role : '?'
}

/** 单一时间字段归一：ISO 字符串 / epoch 毫秒数字 / 纯数字字符串 → ISO（下游 parse）。 */
function isoOfValue(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const d = new Date(v)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  if (typeof v === 'string' && v !== '') {
    return /^\d+$/.test(v) ? isoOfValue(Number(v)) : v
  }
  return undefined
}

/**
 * footer 时间提取（live v3 实证形状）：updated 兼容 ISO 字符串与数字；
 * created/completed 为 epoch 毫秒（数字或纯数字字符串）。
 * assistant 取结束时间 completed ?? updated ?? created；user 取 updated ?? created。
 * 缺失/不可解析 → undefined（clock null → relTime '-' 回退链不变）。
 */
function messageTimeIso(m: MessageSkeleton): string | undefined {
  const time = m.info?.['time']
  if (typeof time !== 'object' || time === null) return undefined
  const record = time as Record<string, unknown>
  if (roleOf(m) === 'assistant') {
    return isoOfValue(record.completed) ?? isoOfValue(record.updated) ?? isoOfValue(record.created)
  }
  return isoOfValue(record.updated) ?? isoOfValue(record.created)
}

/** 简单相对时间（与左栏相同规则；按 lane 约定复制而非 import）。 */
function relTime(iso?: string): string {
  if (!iso) return '-'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '-'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

/** §3.3 footer 时钟（hh:mm；本地时区）。 */
function clockOf(m: MessageSkeleton): string | null {
  return formatClock(messageTimeIso(m))
}

/** §3.3 用户气泡 footer 的 agent/model（info 开放字段，防御性窄化）。 */
function stringFieldOf(m: MessageSkeleton, key: string): string | null {
  const v = m.info?.[key]
  return typeof v === 'string' && v !== '' ? v : null
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** assistant info.tokens 显式窄化，避免右栏直接消费开放字段。 */
function tokensOf(m: MessageSkeleton): MessageRow['tokens'] {
  const value = m.info?.['tokens']
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const total = finiteNumber(record.total)
  if (total === undefined) return null
  const cache =
    typeof record.cache === 'object' && record.cache !== null
      ? (record.cache as Record<string, unknown>)
      : null
  return {
    total,
    input: finiteNumber(record.input),
    output: finiteNumber(record.output),
    reasoning: finiteNumber(record.reasoning),
    cache: cache
      ? {
          read: finiteNumber(cache.read),
          write: finiteNumber(cache.write),
        }
      : undefined,
  }
}

function partsOf(m: MessageSkeleton): Array<{ id?: string; [key: string]: unknown }> {
  return Array.isArray(m.parts) ? m.parts : []
}

/**
 * T10（ux-batch-d #13）：PendingRevert 两阶段状态机（armed 本地投影 →
 * server-pending 服务端已撤回待重发）。投影按 hiddenMessageIDs 过滤——
 * 基于最新 authoritative messages 每次重算，SSE 新到消息不受影响。
 */
interface PendingRevert {
  sessionId: string
  directory: string
  messageID: string
  preview: string
  phase: 'armed' | 'server-pending'
  /** target 及其后消息 id（无 id 消息无法定位，不隐藏）。 */
  hiddenMessageIDs: string[]
}

const pendingRevert = ref<PendingRevert | null>(null)
const forkInFlight = ref(false)
/** 代次 token：会话切换自增——旧会话迟到的 fork/revert resolve 不得写状态。 */
let genToken = 0
const currentGeneration = ref(genToken)

/** 撤回挂起期间的本地投影（计划 T10 钉死：hiddenMessageIDs 过滤式投影）。 */
const visibleMessages = computed<MessageSkeleton[]>(() => {
  const pending = pendingRevert.value
  if (pending === null) return messages.value
  return messages.value.filter((m) => {
    const id = m.info?.id
    return typeof id !== 'string' || !pending.hiddenMessageIDs.includes(id)
  })
})

/**
 * rows computed 同时完成分组（buildRenderBlocks）与 markdown 预计算
 * （live 流不经过此管线——useTokenStream liveParts 既有直渲路径不变）。
 * 消息无 id → messageId=null → 卡片分组关闭。
 */
const rows = computed<MessageRow[]>(() => {
  void highlighterReady.value
  return visibleMessages.value.map((m, i) => {
    const rawId = m.info?.id
    const id = typeof rawId === 'string' && rawId !== '' ? rawId : null
    const role = roleOf(m)
    // Wave 3 F5：assistant 正文 part 只要全文内联（非 placeholder / 非 omitted
    // expand 形态）即走 markdown（renderMarkdown sanitize 后 v-html）——此前门控在
    // 消息级 isExpanded 上，列表响应自带全文的消息既无展开入口也永远进不了
    // expanded，终态=纯文本 + 200 字摘要截断（回归根因）。
    // 需求①：消息级展开机制（isExpanded/expanding/error）已移除——展开
    // 收敛到卡片级（思考卡/长正文卡，展开态在 ChatMessageList 级 Record）。
    const mdEnabled = role === 'assistant'
    const messageRefs = Array.isArray(m.info?.expandRefs) ? m.info.expandRefs : []
    const blocks = buildRenderBlocks(partsOf(m), {
      messageId: id,
      expandRefs: messageRefs,
      // 需求 1：框架注入通知检测按角色门控（user 才尝试，assistant 零改动）。
      role,
    }).map((block) => {
      if (block.kind === 'conversation') {
        const ref = block.omitted
        const cached = ref === undefined ? undefined : expandedFragments.value.get(refKey(ref))
        const text = ref !== undefined && cached !== undefined && cached.signature === refSignature(ref) ? responseText(ref, cached.response) : block.text
        const next = cached !== undefined && text !== null ? { ...block, text, omitted: undefined } : block
        return mdEnabled && !next.placeholder && next.omitted === undefined
          ? { ...next, html: cachedRenderMarkdown(next.text, id) }
          : next
      }
      if (block.kind === 'reasoning' && block.omitted !== undefined) {
        const cached = expandedFragments.value.get(refKey(block.omitted))
        const text = cached !== undefined && cached.signature === refSignature(block.omitted) ? responseText(block.omitted, cached.response) : null
        return text === null ? block : { ...block, part: expandedPart(block.part, messageRefs), omitted: undefined }
      }
      if (block.kind === 'tool-run') {
        return { ...block, part: expandedPart(block.part, messageRefs) }
      }
      return block
    })
    const turnInfo = role === 'assistant' && id !== null
      ? getClosedTurn(props.sessionId, id)
      : null
    return {
      key: id ?? `idx${i}`,
      id,
      role,
      time: relTime(messageTimeIso(m)),
      clock: clockOf(m),
      agent: stringFieldOf(m, 'agent'),
      providerID: stringFieldOf(m, 'providerID'),
      // live v3：user 消息 model 是对象（{providerID, modelID}）→ narrowSessionModel 窄化。
      model: stringFieldOf(m, 'modelID') ?? narrowSessionModel(m.info?.model),
      tokens: tokensOf(m),
      blocks,
      expandRefs: messageRefs,
      turnEndedAt: turnInfo ? formatClock(new Date(turnInfo.endedAt).toISOString()) ?? undefined : undefined,
      turnDurationMs: turnInfo ? turnInfo.durationMs : undefined,
    }
  })
})

/**
 * 上下文上限解析与交接门谓词已提取为纯函数（F-025 可测化，逻辑零改动）：
 * resolveContextLimit/isLiveHandoverSettled 见同目录模块。
 */
const contextUsage = computed<ContextUsage | null>(() => {
  for (let index = rows.value.length - 1; index >= 0; index -= 1) {
    const row = rows.value[index]
    if (row.role !== 'assistant' || row.tokens === null || row.tokens.total <= 0) continue
    if (row.providerID === null || row.model === null) continue
    const provider = modelProviders.value.find((entry) => entry.id === row.providerID)
    // v4 投影模型元数据可不带 limit（上下文上限未知）→ 同 provider max → 200k
    // 兜底（estimated 标记；圆环 tooltip 对估算值显示「约」前缀）。
    const { limit, estimated } = resolveContextLimit(provider, row.model)
    return { tokens: row.tokens, limit, estimated }
  }
  return null
})

/**
 * 最近一次请求的 token 分解样本（右栏 ContextTab「最近请求」区数据源）：
 * 最后一条 tokens.total>0 的 assistant 消息（ocdroid AppStateDerived 同判据）。
 * 与 contextUsage 的差异：不要求 providerID/model——那是 limit 分母解析的前置，
 * 与输入/输出分解无关；model/agent 随样本透出供右栏标注（车道 B 契约：
 * agent = 产生该最后 token 消息的 assistant/agent 名，缺省 null）。无样本=null。
 */
const lastRequestTokens = computed<{
  tokens: MessageTokenUsage
  model: string | null
  providerID: string | null
  agent: string | null
} | null>(() => {
  for (let index = rows.value.length - 1; index >= 0; index -= 1) {
    const row = rows.value[index]
    if (row.role !== 'assistant' || row.tokens === null || row.tokens.total <= 0) continue
    return { tokens: row.tokens, model: row.model, providerID: row.providerID, agent: row.agent }
  }
  return null
})

/**
 * Q1（question-sync）：question.asked 帧 → 消息层权威 barrier。hint 取当前
 * live generation（token.liveMessageID——question 工具打断的正是该
 * generation，其终稿行落库即为「权威页已含答案」的完整性判据；无 live
 * （跨端提问等）→ undefined，单次读取不重试）。kind 由本层定为 'question'
 * ——MainShell 只报事件不感知 kind/hint（C4 最小 plumbing：沿用 msgView 模板
 * ref 链路，与 onDigest/onResync 同款）。
 *
 * rev-1 BLOCK3：continuity resync 断流后 liveMessageID 已清空——fallback 到
 * 冻结快照 messageID（question 打断的仍是该 generation，其终稿行落库即完整
 * 性判据；两 SSE 通道无顺序保证，竞态真实）。useMessages 层另有结构性继承
 * （activeBarrierHint），此处 fallback 保证入口即携带最强条件。
 */
function onQuestionAsked(questionID: string): void {
  const hint = token.liveMessageID.value ?? token.frozenLive.value?.messageID
  syncAfterBarrier('question', hint, questionID)
}

/**
 * Q4（question-sync）：控制面同 epoch 重连后的节流对账（MainShell
 * decideEpochRecovery 同 epoch 空操作分支触发，30s 时间戳节流在 MainShell 侧）。
 * 无 hintMessageID——重连对账是尽力而为对账，无完整性判据（Q1 语义：单次
 * 读取不重试）；kind='reconnect' 不进 (sid,qid) 去重 Map。
 */
function onReconnectSync(): void {
  syncAfterBarrier('reconnect')
}

defineExpose({
  onDigest,
  onResync,
  onQuestionAsked,
  onQuestionSettled,
  onReconnectSync,
  sessionMessages: rows,
  sessionMessageSkeletons: messages,
  modelProviders,
  messageCount,
  diagnostics,
  contextUsage,
  lastRequestTokens,
})

/** 列表为空时的初始加载态（全屏态；loadMore/refresh 不置 loading）。 */
const initialLoading = computed(() => loading.value)

/**
 * 列表为空时的错误态（含重试）。恢复失败优先于普通错误展示，重试按钮按
 * 状态分派：recoveryError → retryRecovery（完整冷启动），普通 error → loadInitial。
 */
const initialIsRecovery = computed(
  () => messages.value.length === 0 && recoveryError.value !== null,
)
const initialError = computed(() =>
  messages.value.length === 0 ? (recoveryError.value ?? error.value) : null,
)
/** 恢复失败横幅（列表非空时；重试走 retryRecovery，不降级 refresh）。 */
const bannerRecoveryError = computed(() =>
  messages.value.length > 0 ? recoveryError.value : null,
)
/** 列表非空时的普通刷新/翻页失败横幅（列表保持旧数据；重试走 refresh）。 */
const bannerError = computed(() =>
  messages.value.length > 0 && recoveryError.value === null ? error.value : null,
)

/** 权威加载在途（与翻页按钮同公式）——composer disabled 数据源。 */
const authorityBusy = computed(() => loading.value || refreshing.value || recovering.value)

/* --------------------------------------------------------------------------
 * M2：发送 / token 流式 / abort
 * ------------------------------------------------------------------------ */

/** 发送链路（§6.1 红线：directory 用 props 传入的资源目录，mode 同 props）。 */
const sending = ref(false)
const sendError = ref<string | null>(null)
/**
 * F6 草稿所有权在父级：ChatComposer 受控（v-model）。发送乐观清空；
 * 失败恢复 merge 策略——仅当用户未在发送期间重新输入（当前框为空）才回填，
 * 用户已重新输入则不打扰（新草稿优先，失败原因仍可见于横幅）。
 * 草稿是 session 属性：初始化即恢复本会话暂存（ChatView 以 remount 方式
 * 切会话时由此接续；模块级暂存见普通 script 块）。
 */
const draft = ref(loadSessionDraft(props.sessionId))

/**
 * 草稿随会话切换（仅 sessionId 维度；directory 变化是同会话，不动草稿）：
 * 切出暂存当前文本（空稿 = 清除该会话暂存）；切入恢复目标会话暂存
 * （无则空串）。焦点语义保持：只改受控值——无 disabled 翻转、无显式
 * focus()（textarea disabled 根因修复约束不变，切会话不抢焦/不还焦）。
 */
watch(
  () => props.sessionId,
  (next, previous) => {
    saveSessionDraft(previous, draft.value)
    draft.value = loadSessionDraft(next)
  },
)

async function send(text: string): Promise<void> {
  // 需求④：subagent 会话只读——composer 不渲染，此处兜底 StatusSlot「重发」
  // 等残余入口，保证 subagent 态零写请求。
  if (props.subagent || aborting.value) return
  const trimmed = text.trim()
  if (trimmed === '' || sending.value) return
  // /command 分支（对照 ocdroid 直接路由，不做本地 /clear 特判与 picker）：
  // 首个空白切分 → command 去前导 '/'，arguments 为其后原始文本（空串合法，
  // 不拆分重组）；'/' 单字符或 command 为空 → 防呆直接返回（不发请求）。
  let slashCommand: { command: string; arguments: string } | null = null
  if (trimmed.startsWith('/')) {
    // T10（#13）：撤回挂起期间 /command 发送路径阻断——先取消或正常发送。
    if (pendingRevert.value !== null) {
      emit('toast', '请先取消或发送待撤回消息', 'warning')
      return
    }
    const rest = trimmed.slice(1)
    const split = rest.search(/\s/)
    slashCommand = {
      command: (split === -1 ? rest : rest.slice(0, split)).trim(),
      arguments: split === -1 ? '' : rest.slice(split + 1),
    }
    if (slashCommand.command === '') return
  }
  // T10（#13）B2：armed 阶段发送前目标消息已被 SSE 替换消失 → 中止发送
  // （保留挂起卡片，允许取消）；server-pending 阶段目标消失不视为取消。
  if (pendingRevert.value !== null && pendingRevert.value.phase === 'armed') {
    const stillThere = messages.value.some((m) => m.info?.id === pendingRevert.value?.messageID)
    if (!stillThere) {
      emit('toast', '消息已不存在，已取消', 'warning')
      return
    }
  }
  sending.value = true
  sendError.value = null
  // 任务 3：用户发送即强制跳底，无论此前是否在底部。
  messageListRef.value?.forceScrollToBottom()
  // 捕获发送时的会话 id 与代次：发送在途用户可能已切走，成功清除暂存不得
  // 误删新会话的暂存（props.sessionId 此时可能已变）；迟到 resolve 不写状态。
  const gen = genToken
  const sentSessionId = props.sessionId
  // T10（#13）：armed 撤回链——revert 成功才切 server-pending、才乐观清空
  // 草稿；revert 失败保留 armed 不发 prompt（草稿原样保留）。
  const pending = pendingRevert.value
  if (pending !== null && pending.phase === 'armed') {
    try {
      await revertSession(sentSessionId, pending.messageID, props.directory)
    } catch (err) {
      emit('toast', `撤回失败：${errorCopy(err)}`, 'error')
      return // finally 恢复 sending；armed 保留
    }
    if (gen !== genToken) return // 旧会话迟到：不设 server-pending、不发 prompt
    pendingRevert.value = { ...pending, phase: 'server-pending' }
    draft.value = ''
  } else {
    draft.value = '' // 乐观清空：成功路径即时爽快（F6）
  }
  // M3：选中 agent 随发送透传（sendPrompt / executeCommand 同语义）。catalog
  // 未就绪（跨目录切换在途/失败）时 selectedAgent 可能仍是旧目录的陈旧选择，
  // 不得附到当前目录的写请求。
  const agent =
    catalogsLoaded.value && selectedAgent.value !== null ? selectedAgent.value : undefined
  try {
    if (slashCommand !== null) {
      await executeCommand(
        sentSessionId,
        { command: slashCommand.command, arguments: slashCommand.arguments, agent },
        props.directory,
      )
    } else {
      await sendPrompt(
        sentSessionId,
        {
          parts: [{ type: 'text', text: trimmed }],
          agent,
          model:
            selectedModel.value === null
              ? undefined
              : {
                  providerID: selectedModel.value.providerID,
                  modelID: selectedModel.value.modelID,
                },
        },
        props.directory,
      )
    }
    if (gen !== genToken) return // 旧会话迟到：不写任何状态
    // 发送即出暂存：成功后该会话草稿清除（切回不复活已发送文本）。
    sessionDrafts.delete(sentSessionId)
    // T10（#13）：prompt 成功才清空挂起（server-pending → null，投影恢复）。
    if (pendingRevert.value !== null) pendingRevert.value = null
    // 终态不在此处落地：流式渲染由 token 流驱动，权威列表由 digest → refresh 覆盖。
  } catch (err) {
    if (gen !== genToken) return // 旧会话迟到：不设 sendError、不回填 draft
    sendError.value = errorCopy(err)
    // 失败恢复：仅当框为空（用户未在发送期间重新输入）才回填旧稿。
    // T10：server-pending 挂起与投影保留——重试只走 prompt，不再 revert。
    if (draft.value.trim() === '') draft.value = trimmed
  } finally {
    if (gen === genToken) sending.value = false
  }
}

/** §3.6 LastError 行的「重发」：草稿仍持有失败文本（发送失败已回填）。 */
function resend(): void {
  if (draft.value.trim() === '') return
  void send(draft.value)
}

/* --------------------------------------------------------------------------
 * T10（ux-batch-d #13）：撤回 / 分支编排（事件链：UserMessageRow →
 * ChatMessageList → 本组件；fork 编排结果上抛 MainShell）。
 * ------------------------------------------------------------------------ */

/** busy 门：服务端 busy 或 token 流式 → 撤回/分支钮禁用。 */
const busyGate = computed(
  () => tokenStreaming.value || (props.sessionStatus?.type ?? null) === 'busy',
)

/** 挂起期间发送禁用（busy 到达时保留卡片与取消钮，仅禁发送）。 */
const revertSendBlocked = computed(() => pendingRevert.value !== null && busyGate.value)

/** B1 校验：messageID 仍可寻址（以最新 authoritative messages 为准）。 */
function messageByID(mid: string): MessageSkeleton | undefined {
  return messages.value.find((m) => m.info?.id === mid)
}

function onRevert(messageID: string): void {
  const target = messageByID(messageID)
  if (target === undefined) {
    emit('toast', '消息已不存在，已取消', 'warning')
    return
  }
  if (pendingRevert.value !== null) return // 已有挂起，忽略重复 arming
  const preview = userTextOf(target).slice(0, 80)
  const hidden = messages.value
    .slice(messages.value.indexOf(target))
    .map((m) => (typeof m.info?.id === 'string' ? m.info.id : ''))
    .filter((id) => id !== '')
  pendingRevert.value = {
    sessionId: props.sessionId,
    directory: props.directory,
    messageID,
    preview,
    phase: 'armed',
    hiddenMessageIDs: hidden,
  }
}

function cancelRevert(): void {
  pendingRevert.value = null
}

async function onFork(messageID: string): Promise<void> {
  // B1：服务端 fork 对不存在的锚 messageID 静默全量复制——校验是唯一防线。
  if (messageByID(messageID) === undefined) {
    emit('toast', '消息已不存在，已取消', 'warning')
    return
  }
  if (forkInFlight.value) return
  forkInFlight.value = true
  const gen = genToken
  try {
    const forked = await forkSession(props.sessionId, messageID, props.directory)
    if (gen !== genToken) return // 旧会话迟到：不导航不 toast
    emit('forkCreated', { id: forked.id, directory: forked.directory })
  } catch (err) {
    if (gen !== genToken) return
    emit('toast', `创建分支失败：${errorCopy(err)}`, 'error')
  } finally {
    if (gen === genToken) forkInFlight.value = false
  }
}

function onListRevert(messageID: string): void {
  onRevert(messageID)
}

function onListFork(messageID: string): void {
  void onFork(messageID)
}

/**
 * 会话切换清理：挂起状态复位 + 代次自增（旧会话迟到 resolve 全部作废）。
 *
 * rev-sgpt B2：会话级瞬态在此一并复位——迟到完成靠 gen 守卫不回写，但若无人
 * 复位，旧会话卡住的 true 会顺着复用实例锁死新会话的发送：
 * - sending：清（发送门是会话属性；旧请求 finally 的 `gen === genToken` 守卫
 *   保证迟到完成既不写 true 也不写 false，新会话在途请求的 sending 不受影响）。
 * - sendError：清（旧会话失败横幅不带入新会话；迟到 catch 有同款 gen 守卫）。
 * - draft：不清——草稿所有权在会话切换 watch（save/restore）独立处理。
 * - aborting：清——同会话中止期间仍挡发送；切会话即释放新会话。旧 abort 返回时
 *   在发请求前后均经 `generation !== genToken` 拦截，finally 再次置 false 幂等。
 * - abortError：不清——由会话代次门控，旧请求结果不会写入新会话。
 */
watch(
  () => [props.sessionId, props.directory] as const,
  () => {
    genToken++
    currentGeneration.value = genToken
    sending.value = false
    aborting.value = false
    sendError.value = null
    pendingRevert.value = null
    forkInFlight.value = false
    const previousAbortError = abortError.value
    if (
      previousAbortError !== null &&
      previousAbortError.sessionId === props.sessionId &&
      previousAbortError.directory === props.directory
    ) {
      abortError.value = { ...previousAbortError, generation: genToken }
    }
  },
)

/** 中止当前会话及已发现子树。拓扑不完整、部分或全部失败均提供可重试错误。 */
const aborting = ref(false)
/** abort 所有权代次：每次 abort() 自增；finally 仅在仍是最新一代时复位。 */
let abortSeq = 0
const abortError = ref<{
  message: string
  generation: number
  sessionId: string
  directory: string
} | null>(null)
const currentAbortError = computed(() =>
  abortError.value !== null && abortError.value.generation === currentGeneration.value
    ? abortError.value
    : null,
)

async function abort(): Promise<void> {
  if (aborting.value) return
  const generation = genToken
  const sessionId = props.sessionId
  const directory = props.directory
  const seq = ++abortSeq
  aborting.value = true
  try {
    const snapshot = await subtree.collect(sessionId, directory)
    // collect 期间会话可能已切换；在任何写请求发出前拦截旧代次，避免误杀同 sid 新运行。
    if (generation !== genToken) return
    const outcomes = await Promise.allSettled(
      snapshot.ids.map((id) => abortSession(id, directory)),
    )
    if (generation !== genToken) return
    const failures = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
    )
    if (failures.length === outcomes.length) {
      throw failures[0]!.reason
    }
    const notices: string[] = []
    if (snapshot.failedParentIds.length > 0) {
      notices.push(`${snapshot.failedParentIds.length} 个分支未能发现，已中止已发现部分`)
    }
    if (failures.length > 0) {
      const succeeded = outcomes.length - failures.length
      notices.push(`已中止 ${succeeded}/${outcomes.length}，${failures.length} 个失败（${failures.length}/${outcomes.length}）`)
    }
    if (notices.length > 0) {
      abortError.value = { message: notices.join('；'), generation, sessionId, directory }
      return
    }
    abortError.value = null
  } catch (err) {
    if (generation === genToken) {
      abortError.value = {
        message: errorCopy(err),
        generation,
        sessionId,
        directory,
      }
    }
  } finally {
    // 所有权守卫：旧 abort（会话已切换后被更新的 abort 取代）不得清除新代的
    // aborting——否则 B 在途中止被提前释放，发送门重开、迟到 abort 误杀新运行。
    if (seq === abortSeq) aborting.value = false
  }
}

/**
 * 终态权威覆盖判定：live 消息已出现在权威列表（digest → refresh 落地）→
 * 流式 live 区块消失。id 读取规则与 rows 一致（info.id 字符串）。
 */
const liveInList = computed(() => {
  const mid = token.liveMessageID.value
  if (mid === null) return false
  return messages.value.some((m) => m.info?.['id'] === mid)
})

/**
 * Q2 + rev-1 BLOCK1/BLOCK2 + rev-2 BLOCK1：冻结回合证据机制（带来源的权威
 * 证据版）。
 *  - 回合身份 = frozenLive 快照对象身份（每次 freeze 新对象）；
 *  - 首次评估时**懒建立**基线 {snapshot, gen}（登记拍不判清——断流前旧列表
 *    不作数）。懒建消除同拍 watch 注册顺序依赖（谁先 flush 都正确）；微任务
 *    序保证 post-freeze 权威读（网络 await）不可能早于回合登记被消费；
 *  - rev-2 BLOCK1 判据收敛为**响应来源**：清冻 = post-freeze 权威响应的原始
 *    freshIds 含冻结 MID（authorityWrite.freshIds.has）；缺席告警 = post-freeze
 *    权威响应已落地但 freshIds 不含（空页 = 空 freshIds 自然覆盖）。**绝不用
 *    merge 后列表 membership 代替**——锚点合并保留断流前旧骨架行（冻结前
 *    列表已含同 MID 是 liveInList 的正常场景），membership 会把旧骨架误当
 *    新权威证据（假阳性清冻 + 告警被吞）；
 *  - rev-3 BLOCK1：post-freeze 按**请求发起代次**判定（证据 requestSeq >
 *    回合基线 seq）——冻结前已发起的在途请求（内容为断流前 skeleton，即便
 *    freshIds 含同 MID）落地不构成证据；基线 seq 来自冻结时刻水位
 *    （pendingFreezeWatermark，onResync 回调捕获；防御回退 = 懒建时当前水位）。
 *  - rev-4 BLOCK：回合边界改**显式 freezeEpoch**——连续 continuity resync
 *    下第二次事件 freezeLive() no-op（live 已清空）、frozen 对象身份不变，
 *    身份推断漏翻代：前次恢复在途读（requestSeq 仅超前旧基线）会被误判
 *    post-freeze 证据提前清冻。token 层每次实际冻结事件（新快照或快照存续）
 *    +1 翻代；回合以 (snapshot 身份, epoch) 双键登记，epoch 变化即整体重建
 *    （基线 gen/seq 取事件回调捕获的 pendingFreezeWatermark，已含此前一切
 *    bump——含前次恢复读的发起代次，故其 requestSeq ≤ 新基线判负）。
 *  - 同拍时序（rev-4 裁定，不引入第二套「恢复发起 epoch」）：requestSeq 本
 *    身就是恢复发起观测点（bump 与 fetch 相邻同步语句，执行时捕获）——
 *    事件前发起的在途读 bump 必然先于事件回调，水位已含；事件自身触发的
 *    恢复（resyncRecovery bump）在水位捕获之后，requestSeq 超前 →
 *    恰为合法 post-freeze 证据；事件前**调度**、事件后才**执行**的恢复
 *    （digest 定时器合并语义）执行时才 bump，其 fetch 发生于断流之后，
 *    按发起代次判正（查询时序模型一致）。epoch watch 于事件同步段排队，
 *    微任务 FIFO 先于其后任何网络结算回调 flush → 基线先于判定就位。
 *  - 会话切换竞态天然排除：reset 清列表不发布证据，新会话读结算时冻结已被
 *    token 层会话切换清除。
 */
let frozenRound: {
  snapshot: { messageID: string; text: string }
  epoch: number
  gen: number
  seq: number
} | null = null
let frozenWarnDone = false
/** post-freeze 权威响应是否已确认冻结 MID（gen 前进 + **请求发起代次 >
 *  回合基线** + freshIds 含冻结 MID 三重判据）。 */
function frozenConfirmedBy(write: {
  generation: number
  freshIds: ReadonlySet<string>
  requestSeq: number
}): boolean {
  const round = frozenRound
  const frozen = token.frozenLive.value
  return (
    round !== null &&
    round.snapshot === frozen &&
    frozen !== null &&
    write.generation > round.gen &&
    write.requestSeq > round.seq &&
    write.freshIds.has(frozen.messageID)
  )
}
watch(
  // authorityWrite 也在依赖里：每次权威写入触发回合**判定**（下方证据分支），
  // 但不会单独**重建**回合——重建仅由快照身份/freezeEpoch 变化驱动。
  () => [token.frozenLive.value, token.freezeEpoch.value, authorityWrite.value] as const,
  ([frozen, epoch]) => {
    if (frozen === null) {
      frozenRound = null
      return
    }
    // rev-4 BLOCK：回合边界 = 快照身份 **或 freezeEpoch** 变化——连续断流下
    // 快照身份不变（freezeLive no-op），仅 epoch 翻代；整体重建基线。
    if (frozenRound === null || frozenRound.snapshot !== frozen || frozenRound.epoch !== epoch) {
      frozenRound = {
        snapshot: frozen,
        epoch, // rev-4：显式回合代次（token 层冻结事件推进）
        gen: authorityWrite.value?.generation ?? 0, // 新回合：建立证据基线
        // rev-3 BLOCK1：冻结时刻发起水位（handler 捕获优先；防御回退=当前值）。
        seq: pendingFreezeWatermark ?? authorityRequestSeq.value,
      }
      pendingFreezeWatermark = null // 候选已消费
      frozenWarnDone = false // 重新武装缺席告警
      return
    }
    // rev-2 BLOCK1：post-freeze 响应原始 IDs 含冻结 MID → 定点清冻（响应来源
    // 证据；merge 后 membership 不参与判定）。
    const write = authorityWrite.value
    if (write !== null && frozenConfirmedBy(write)) {
      token.clearFrozenLive(frozen.messageID)
      frozenRound = null
    }
  },
)
watch(authorityWrite, (write) => {
  if (write === null) return
  const frozen = token.frozenLive.value
  if (frozen === null || frozenWarnDone) return
  // 回合未登记（同拍瞬态）、冻结回合之前的响应、或冻结前发起的在途请求
  //（requestSeq ≤ 回合基线，rev-3 BLOCK1）都不构成缺席证据。
  if (
    !frozenConfirmedBy(write) &&
    write.generation > (frozenRound?.gen ?? Number.MAX_SAFE_INTEGER) &&
    write.requestSeq > (frozenRound?.seq ?? Number.MAX_SAFE_INTEGER)
  ) {
    frozenWarnDone = true
    console.warn('[ChatView] 冻结 live 消息未被权威确认，快照常驻展示', frozen.messageID)
  }
})
/**
 * rev-2 BLOCK2：frozenLive 任何清除（removed / 异 mid snapshot / 会话切换 /
 * close / 权威确认）→ 按 MID 终结 useMessages 的 barrier hint 继承源。权威
 * 确认路径若曾有 barrier 在验证该 MID，hint 已由落地确认点先行终结（此处
 * no-op）；其余四路径的 MID 永不再落地——不 retire 则泄漏给未来无 hint
 * barrier（错误触发重试梯 + barrierPending）。零新增 plumbing（ChatView 持
 * 两实例，frozenLive watch 即全部接线，C4）。
 */
watch(
  () => token.frozenLive.value,
  (frozen, prev) => {
    if (frozen === null && prev !== null) retireBarrierHint(prev.messageID)
  },
)

/**
 * F2/F10/F11/F12/F13：唯一的 live→权威证据门。
 * idleNeedsFreshRead 只由 session_idle 与 β 终态收口（/full 全 part 收口）置位；
 * authorityFreshRead 只记录一次置位之后发起的 refreshImmediate 原始 fresh page
 * 结果。列表 merge 后是否含 live ID 不参与证据判定。
 */
const authorityRefreshMessageID = ref<string | null>(null)
const idleNeedsFreshRead = ref(false)
const authorityFreshRead = ref<{ messageID: string; freshIds: Set<string> } | null>(null)
const idleReadGen = ref(0)
const idleFreshReadInFlight = ref<{ messageID: string; gen: number } | null>(null)
let idleFreshReadRetryTimer: ReturnType<typeof setTimeout> | null = null

function cancelIdleFreshReadRetry(): void {
  idleFreshReadInFlight.value = null
  if (idleFreshReadRetryTimer !== null) {
    clearTimeout(idleFreshReadRetryTimer)
    idleFreshReadRetryTimer = null
  }
}

function resetAuthorityRefreshGate(): void {
  cancelIdleFreshReadRetry()
  idleReadGen.value += 1
  authorityRefreshMessageID.value = null
  idleNeedsFreshRead.value = false
  authorityFreshRead.value = null
}

function scheduleIdleFreshReadRetry(): void {
  if (idleFreshReadRetryTimer !== null) return
  // A failed read may have been invalidated by a concurrent recovery. Delay the
  // retry so recovery settlement and its existing compensation hook can settle
  // first; the timer is shared by all failures in the current idle generation.
  idleFreshReadRetryTimer = setTimeout(() => {
    idleFreshReadRetryTimer = null
    const messageID = authorityRefreshMessageID.value
    if (
      !idleNeedsFreshRead.value ||
      idleFreshReadInFlight.value !== null ||
      messageID === null ||
      token.liveMessageID.value !== messageID ||
      !token.liveDone.value
    ) {
      return
    }
    void completeAuthorityRefresh(messageID, idleReadGen.value)
  }, 5_000)
}

/**
 * CQ-003（D2/D4）：closure 逃逸期限与 /full 终稿缓存。
 * post-idle 且仍有未收口 streamOwned part 时，为本次 closure 回合挂起一个
 * LIVE_CLOSURE_ESCAPE_MS 兜底期限——从**首次真正发起 closure /full** 起算
 * （非 session_idle 时刻）。deadline 以 (live MID, closure 回合代次) 为键幂等：
 * 同键的后续 /full、连续 session_idle 不重启不延长；新 MID / liveDone 回落
 * （新 part 开流）/ 正常全收口 / 交接完成 / 组件卸载取消并重置（借用既有
 * liveMessageID/liveDone watchers 与 unmount cleanup，不留 timer）。
 * liveClosureGen 单调递增 = closure 回合边界计数，兼作在途 /full 结果与
 * lastClosureFull 缓存的代次闸——边界后迟到的 /full 响应整包丢弃，不得
 * 污染新回合/静态列表。
 */
const closureEscaped = ref(false)
const liveClosureGen = ref(0)
let closureEscapeTimer: ReturnType<typeof setTimeout> | null = null
let closureEscapeKey: { messageID: string; generation: number } | null = null
/**
 * CQ-003-A2（P1）：closure /full 持久化候选。只有「本次响应**单独**完成当前
 * 回合全部 outstanding streamOwned part 收口」的完整 terminal /full 才可入缓存
 * （finalsCompleteOutstanding 在 adopt 前判定）；候选同时绑定
 * messageID + closure 回合代次 + closure-read 序号三重身份。
 */
let lastClosureFull: {
  messageID: string
  episode: number
  serial: number
  full: MessageSkeleton
} | null = null
/** CQ-003-A2（P1）：closure /full 请求序号（请求 identity）——每次**发起**新 /full 即推进。 */
let closureReadSerial = 0

function cancelClosureEscapeTimer(): void {
  if (closureEscapeTimer === null) return
  clearTimeout(closureEscapeTimer)
  closureEscapeTimer = null
}

/** closure 回合边界：取消期限、清 escape 标记与终稿缓存、推进代次作废在途读。 */
function resetClosureEscape(): void {
  cancelClosureEscapeTimer()
  closureEscapeKey = null
  closureEscaped.value = false
  lastClosureFull = null
  liveClosureGen.value += 1
}

/** 幂等挂起当前 (MID, 回合) 的逃逸期限；到点经全部校验才置 closureEscaped。 */
function ensureClosureEscapeDeadline(messageID: string): void {
  const generation = liveClosureGen.value
  if (
    closureEscapeKey !== null &&
    closureEscapeKey.messageID === messageID &&
    closureEscapeKey.generation === generation
  ) {
    return // 同 (MID, 回合)：后续 /full / 连续 session_idle 不重启不延长
  }
  cancelClosureEscapeTimer()
  closureEscapeKey = { messageID, generation }
  closureEscapeTimer = setTimeout(() => {
    closureEscapeTimer = null
    // timer 回调重验：键（MID/回合代次）、live 追踪、post-idle、仍未全收口。
    const key = closureEscapeKey
    if (key === null || key.messageID !== messageID || key.generation !== liveClosureGen.value) return
    if (token.liveMessageID.value !== messageID) return
    if (!token.liveDone.value) return
    if (!token.hasUnfinishedStreamParts()) return
    closureEscaped.value = true
  }, LIVE_CLOSURE_ESCAPE_MS)
}

async function completeAuthorityRefresh(messageID: string, readGen = idleReadGen.value): Promise<void> {
  const inFlight = idleFreshReadInFlight.value
  // F14：同一 idle 代次只允许一个读；更新后的 idle 代次可以接管，
  // 旧请求由 refreshImmediate 的代次闸门自然作废。
  if (inFlight?.gen === readGen) return
  const request = { messageID, gen: readGen }
  idleFreshReadInFlight.value = request
  let result: Awaited<ReturnType<typeof refreshImmediate>> | null = null
  try {
    result = await refreshImmediate(messageID)
    if (request.gen !== idleReadGen.value) return
    if (result.status !== 'refreshed') {
      if (
        result.status === 'failed' &&
        idleNeedsFreshRead.value &&
        authorityRefreshMessageID.value === messageID &&
        token.liveMessageID.value === messageID &&
        token.liveDone.value
      ) {
        scheduleIdleFreshReadRetry()
      }
      return
    }
    if (
      token.liveMessageID.value === messageID &&
      token.liveDone.value &&
      authorityRefreshMessageID.value === messageID
    ) {
      // I2：成功 fresh read 已经完成；freshIds 为空/不含 live 时也必须记录
      // 这次判定，但不得把 merge 后列表中的旧 live 当作证据。
      idleNeedsFreshRead.value = false
      authorityFreshRead.value = { messageID, freshIds: result.freshIds }
    }
  } finally {
    if (idleFreshReadInFlight.value?.gen === request.gen) idleFreshReadInFlight.value = null
    // F14：若旧读结算时仍有更新 idle 代次待服务，且新入口尚未占用闸，
    // 补发当前代次的读；新 turn 已通过 resetAuthorityRefreshGate 使需求失效。
    const currentMessageID = authorityRefreshMessageID.value
    const currentGen = idleReadGen.value
    if (
      request.gen !== currentGen &&
      idleFreshReadInFlight.value === null &&
      idleFreshReadRetryTimer === null &&
      idleNeedsFreshRead.value &&
      currentMessageID !== null &&
      token.liveMessageID.value === currentMessageID &&
      token.liveDone.value
    ) {
      void completeAuthorityRefresh(currentMessageID, currentGen)
    }
  }
}

function onSessionIdle(): void {
  const messageID = token.liveMessageID.value
  if (messageID === null) return
  beginAuthorityRefreshGate(messageID)
}

/** 置位交接门并补发本代次权威读（session_idle 与 β 终态收口共用入口）。 */
function beginAuthorityRefreshGate(messageID: string): void {
  cancelIdleFreshReadRetry()
  authorityRefreshMessageID.value = messageID
  idleNeedsFreshRead.value = true
  authorityFreshRead.value = null
  idleReadGen.value += 1
  void completeAuthorityRefresh(messageID, idleReadGen.value)
}

/**
 * β（4.12.0 修订六 §7.7 终态收口五步）：权威响应 items 落地回调——live 消息
 * 仍含未完成 streamOwned part 时的终态收口编排。
 * 步骤 2/3：对账响应（since 差分/首页/refresh）定位 live 消息。skeleton 结构性
 * 无 part time——time.end 缺席不得推断未完成；未完成判定 = 本地流式追踪
 * （token.hasUnfinishedStreamParts）。
 * 步骤 4 判据通道：(a) 对账响应自带 time.end → 按 streamOwned 交集过滤后收口
 * （adoptFinalParts 忽略无关 part），**过滤后重查未完成集合**：仍有未完成
 * streamOwned part → 必须继续发 /full（无关终态 part 不得跳过必需读）；
 * (b) /full 对账读（fetchFullForLiveClosure，代次防护 + trailing coalescer）→
 * 非空 time.end（同 part 交集）→ token.adoptFinalParts 覆盖终稿+标记完成+解除
 * streamOwned；无 time.end → 保留 live 继续流。REST 非权威：普通 GET/delta 的
 * part 文本永不触碰 live——唯一合法 REST→live 覆盖通道是本回调的 time.end
 * 终态收口。
 * 步骤 5：message.updated 等任何 revision 事件只是本回调的触发面之一，其自身
 * 不构成终态判据。
 * 全 part 收口（liveDone=true）→ beginAuthorityRefreshGate 馈电既有交接门，
 * liveHandover 合成成立后既有 watch 接管 clearLive（门谓词 C1 不动）。
 *
 * 门控 重要-4：本回调由 publishAuthorityWrite 在权威写调用栈内**同步**触发——
 * 若此处同步 adopt → beginAuthorityRefreshGate → refreshImmediate → bumpSeq，
 * 会作废仍在写列表/游标/token 的当前权威请求（重入窗口）。故收口编排整体
 * 延迟到微任务：publish 后的余下状态写入（messages/nextCursor/adoptToken/
 * 加载闸）均为同步代码，微任务启动时当前权威写已完整落地。
 */
function onAuthorityItems(items: MessageSkeleton[]): void {
  queueMicrotask(() => runLiveClosureCheck(items))
}

function runLiveClosureCheck(items: MessageSkeleton[]): void {
  const messageID = token.liveMessageID.value
  // CQ-003（D1）：删除 liveDone 短路——session_idle 置 liveDone 但不清
  // streamOwned，post-idle 权威 items 仍须能驱动 /full 收口；仅无 live 追踪
  // 与已全收口早退。
  if (messageID === null) return
  if (!token.hasUnfinishedStreamParts()) return
  const item = items.find((m) => m.info?.id === messageID)
  if (!item) return
  const finals = finalizedPartsOf(item)
  if (finals.length > 0) {
    adoptLiveClosure(messageID, finals) // 内部按 streamOwned 交集过滤（BLOCK-2）
    // BLOCK-2：过滤后重查——无关终态 part 不构成「已收口」；仍有未完成
    // streamOwned part 时必须发 /full 补齐（不 return）。
    if (!token.hasUnfinishedStreamParts()) return
  }
  // CQ-003（D2）：仅 post-idle（liveDone=true 且未收口）为本次 closure 回合
  // 幂等挂起逃逸期限——从首次真正发起 closure /full 起算。
  if (token.liveDone.value) ensureClosureEscapeDeadline(messageID)
  void (async () => {
    // CQ-003-A2（P1）：发起即作废旧候选 + 推进 closure-read 序号（请求
    // identity）——后续更新 /full 失败/null/挂起时**不得回退**使用旧缓存；
    // 旧 partial full 永无机会覆盖新 authority 行。
    lastClosureFull = null
    const serial = ++closureReadSerial
    // CQ-003（D4）：回合代次闸——换代/回落/交接边界后迟到的 /full 整包丢弃
    // （不污染新 MID/静态列表），也不得写缓存。
    const episode = liveClosureGen.value
    const full = await fetchFullForLiveClosure(messageID)
    // null = 丢弃/失败/被更新触发取代：下轮 revision 对账自然重试（五步闭环出口）
    if (full === null) return
    if (liveClosureGen.value !== episode) return
    if (token.liveMessageID.value !== messageID) return
    if (serial !== closureReadSerial) return // 更新 /full 已发起：本响应过期
    const closure = finalizedPartsOf(full)
    if (closure.length === 0) return
    // CQ-003-A2（P1）：完整性闸——仅当本次响应**单独**完成全部 outstanding
    // streamOwned part 收口（adopt 前判定）才可成为 handover 持久化候选；
    // 部分/缺 time.end 的 /full 与混合来源完成（剩余收口来自 authority
    // items）一律不缓存，交接时列表保留权威行，不整条回写旧 partial full。
    if (token.finalsCompleteOutstanding(closure)) {
      lastClosureFull = { messageID, episode, serial, full }
    }
    adoptLiveClosure(messageID, closure)
  })()
}

/**
 * 步骤 4 落地：覆盖终稿 + 解除 streamOwned；全 part 收口则转入权威读交接。
 * CQ-003（D5）：改查**未收口集合本身**（而非 liveDone）——post-idle 部分收口
 * 不得 beginAuthorityRefreshGate（防 refresh→items→/full 忙循环；下一轮
 * /full 只由后续显式权威事件 revision/digest/T5 items 驱动）。全收口后：
 * 已有有效 post-idle fresh evidence（无待服务读、证据匹配 MID 且 freshIds
 * 含 MID）→ 跳过多余 re-gate（证据在位，handover 门直接合成）；否则保留
 * beginAuthorityRefreshGate（pre-idle closure / 尚无有效证据路径）。
 */
function adoptLiveClosure(messageID: string, finals: ReadonlyArray<{ partID: string; text: string | null }>): void {
  if (!token.adoptFinalParts(messageID, finals)) return
  if (token.liveMessageID.value !== messageID) return
  if (token.hasUnfinishedStreamParts()) return
  // 全收口：逃逸期限使命终结（交接近在咫尺，不再需要兜底放行）。
  cancelClosureEscapeTimer()
  const evidence = authorityFreshRead.value
  if (
    !idleNeedsFreshRead.value &&
    evidence !== null &&
    evidence.messageID === messageID &&
    evidence.freshIds.has(messageID)
  ) {
    return
  }
  // 无有效 post-idle 证据（pre-idle closure / 证据尚未就位）→ 开门补一次
  // 权威读，freshIds 含 MID 即结算 handover 门。
  beginAuthorityRefreshGate(messageID)
}

function onAuthoritySettled(): void {
  // F10/F12：recovery/loadInitial may have occupied the authority read when
  // session_idle arrived. Completion itself is never evidence; issue the one
  // post-idle read only after the in-flight operation has settled.
  const messageID = authorityRefreshMessageID.value
  if (
    !idleNeedsFreshRead.value ||
    idleFreshReadInFlight.value !== null ||
    idleFreshReadRetryTimer !== null ||
    messageID === null ||
    token.liveMessageID.value !== messageID ||
    !token.liveDone.value
  ) {
    return
  }
  void completeAuthorityRefresh(messageID, idleReadGen.value)
}

async function retryMessageRefresh(): Promise<void> {
  const messageID = authorityRefreshMessageID.value
  if (messageID !== null) {
    await completeAuthorityRefresh(messageID)
    return
  }
  await refresh()
}

async function retryInitialLoad(): Promise<void> {
  const messageID = authorityRefreshMessageID.value
  if (messageID !== null) {
    await completeAuthorityRefresh(messageID)
    return
  }
  await loadInitial()
}

watch(token.liveMessageID, (messageID, previousID) => {
  if (messageID !== previousID) {
    // A snapshot and session_idle can share one SSE chunk. In that case the
    // idle callback installs the new marker before Vue flushes this watcher;
    // preserve that same-generation gate instead of erasing it as "new turn".
    if (authorityRefreshMessageID.value !== messageID) resetAuthorityRefreshGate()
    // CQ-003（D2）：新 MID / clearLive 换代 → closure 期限、escape 标记、终稿
    // 缓存与在途 /full 结果一并作废。
    resetClosureEscape()
    abortError.value = null
  }
})
watch(token.liveDone, (done) => {
  if (!done) {
    resetAuthorityRefreshGate()
    // CQ-003（D2）：新 part 开流令 liveDone 回落 → 旧回合逃逸期限重置（新
    // 回合若有未收口，由下一次 post-idle /full 重新起算）。
    resetClosureEscape()
  }
})

/**
 * F2/F10/F11/F12/F13：交接必须同时满足 generation 终态与 I1 原始 fresh
 * page 证据；merge 后列表含 ID、旧 full、早于 idle 的 recovery 响应均不够。
 */
const liveHandover = computed(
  () =>
    isLiveHandoverSettled({
      liveMessageID: token.liveMessageID.value,
      liveInList: liveInList.value,
      liveDone: token.liveDone.value,
      idleNeedsFreshRead: idleNeedsFreshRead.value,
      evidence: authorityFreshRead.value,
      // CQ-003（B/D6）：显式传入未收口镜像与逃逸标记——未全收口的终稿不得
      // 交接（静态行可能是薄 skeleton），除非逃逸期限已放行。
      unfinishedStreamParts: token.unfinishedStreamParts.value,
      closureEscaped: closureEscaped.value,
    }),
)

/**
 * 交接成立 → token 流 live 态即刻清理（clearLive 幂等）——否则
 * token.active 永真，ChatComposer 停在停止形态、live 区块残留。watch
 * 合成值使 done 与 digest 的任意先后顺序都能触发一次交接。
 * CQ-003（D7）：clearLive 前先把缓存的 closure /full 终稿原位替换进列表——
 * gate fresh read 可能只落地薄 skeleton，流式文本随 clearLive 消失后该
 * /full 是唯一终稿载体。缓存必须仍属当前 MID 与 closure 回合；closure 来自
 * items 而无缓存时列表本身已持有该终态内容，不强行构造。
 */
watch(liveHandover, (settled) => {
  if (settled) {
    abortError.value = null
    const cached = lastClosureFull
    // CQ-003-A2（P1）：候选校验含 MID + 回合代次 + closure-read 序号（请求
    // identity）——任一身份失配（换代/新 /full 已发起/部分候选根本未入缓存）
    // 均不得回写列表。
    if (
      cached !== null &&
      cached.messageID === token.liveMessageID.value &&
      cached.episode === liveClosureGen.value &&
      cached.serial === closureReadSerial
    ) {
      adoptLiveClosureFull(cached.messageID, cached.full)
    }
    resetAuthorityRefreshGate()
    resetClosureEscape() // 交接完成：期限/escape/缓存清空、回合代次推进
    token.clearLive()
  }
})

/**
 * 流式形态 = token 在追踪 live 消息 **且** 交接未成立。
 * 仅 token.active 不够——权威+终态接管后必须回到发送形态。
 */
const tokenStreaming = computed(() => token.active.value && !liveHandover.value)

/** live 区块可见：token 流在流式中 且 交接（权威覆盖 + 终态）未成立。 */
const showLive = computed(() => token.active.value && !liveHandover.value)

/**
 * Q2（question-sync）：断流冻结保底区块——live 空（continuity resync 已清
 * live 且冻结快照在）→ 复用 live 行形态渲染冻结文本。流重建（snapshot →
 * token 清冻，live 接管）或权威响应确认（来源证据 watch 清冻）后自然消失；
 * 快照不跨 session/generation（token 层已隔离）。
 *
 * rev-2 BLOCK1：可见性以**响应来源证据**判定——post-freeze 权威响应含冻结
 * MID → 清冻在途，让位权威行；否则（无响应 / 响应不含 / 空页）冻结行常驻。
 * 列表 membership 不参与（merge 保留断流前旧骨架行，非权威证据）。
 */
const showFrozen = computed(() => {
  const frozen = token.frozenLive.value
  if (showLive.value || frozen === null) return false
  const write = authorityWrite.value
  return write === null || !frozenConfirmedBy(write)
})

/** Q2：冻结快照文本（静态，无 pacer——展示的是断流前最后拼接结果）。 */
const frozenText = computed(() => token.frozenLive.value?.text ?? '')

/** live 消息存在被截断的 part（服务端 oversized/超限弃流）。 */
const liveTruncated = computed(() => token.liveTruncated.value)

/**
 * token 流断开 = lastError 非空且 generation 未终态（session_idle 落定后
 * 不再提示）。重连策略不变（useTokenStream 既有指数退避 + Last-Event-ID 续连）。
 */
const streamReconnecting = computed(
  () => token.lastError.value !== null && !token.liveDone.value,
)

/** §3.6 Connecting：token 流连接中（重连退避期间亦显示）。 */
const connecting = computed(() => token.status.value === 'connecting')

/**
 * F-021：sseReplay 协商层记录的用户可见降级（服务端不支持 token 流重放，
 * 断线期间增量不可续传）。流式期间常显弱提示；非流式无增量风险不显示。
 */
const replayDegraded = computed(() => !sseReplayEnabled())

/**
 * §3.6 运行态：运行指示已移除；此判定仅驱动 Composer 的停止入口，并保持
 * StatusSlot 对 Connecting 的压制。retry 档优先；busy 或 token 流式即处理中。
 */
const composerRunning = computed(() => {
  // composite（T7 rollup）在场时以 selfBusy 为准；不可用时回退 SSE status.type；
  // 两源不叠加。
  // retry 档优先压制；tokenStreaming 为本地直证（独立于服务端状态源）。
  if (props.sessionStatus?.type === 'retry') return false
  const composite = props.sessionComposite
  const selfBusy =
    composite !== null && composite !== undefined
      ? composite.selfBusy
      : props.sessionStatus?.type === 'busy'
  return selfBusy || tokenStreaming.value
})

/* --------------------------------------------------------------------------
 * §3.4：流式文本节流渲染（useStreamPacer：150ms 窗口；窗口外首字节立即、
 * liveDone 终态 flush）。displayText 是 live 渲染唯一数据源。
 * ------------------------------------------------------------------------ */
const pacer = useStreamPacer(token.liveText, token.liveDone)

/* --------------------------------------------------------------------------
 * §3.6 StatusSlot 数据源：选中会话的 q/p 卡片由 MainShell 全量下传，
 * 此处按 sessionID 过滤（PendingCards 全量展示 → StatusSlot 会话内展示）。
 * ------------------------------------------------------------------------ */
const sessionQuestions = computed(() =>
  (props.questions ?? []).filter((q) => q.sessionID === props.sessionId),
)
const sessionPermissions = computed(() =>
  (props.permissions ?? []).filter((p) => p.sessionID === props.sessionId),
)

/** 顶栏标题/副标题。子会话时显示「父标题 / 子标题」，回退 id 前 8 位。 */
const topbarTitle = computed(() => {
  const child = props.sessionTitle?.trim()
  if (child && props.parentTitle) return `${props.parentTitle} / ${child}`
  return child || props.sessionId.slice(0, 8)
})
const topbarTitleFull = computed(() => {
  const child = props.sessionTitle?.trim()
  if (child && props.parentTitle) return `${props.parentTitle} / ${child}`
  return child || props.sessionId
})

/** 目录水印：basename 文本 + 半透明 hash 色（仅水印着色，画布背景不染色）。
 *  字号按文本长度阶梯缩放——长名自动缩小直至在聊天列宽度内完整显示。 */
const directoryWatermark = computed(() => {
  if (props.directory.trim() === '') return null
  const name = dirBasename(props.directory)
  const len = name.length
  // 视觉宽度估算：CJK/全角按 2 计，其余 1；阶梯阈值按 chat 列（1080px）目测校准。
  const width = [...name].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0)
  // 默认档（最短名）走令牌 --fs-display，其余四档保留 clamp 动态值（豁免）。
  const size =
    width <= 10 ? 'var(--fs-display)' :
    width <= 16 ? 'clamp(2rem, 6.5vw, 5.5rem)' :
    width <= 24 ? 'clamp(1.6rem, 5vw, 4.2rem)' :
    width <= 36 ? 'clamp(1.25rem, 4vw, 3.2rem)' :
    'clamp(1rem, 3vw, 2.4rem)'
  return { name, color: `${directoryColor(props.directory)}26`, size, len }
})

/* StatusSlot 事件转发（模板内不构造多参 emit 调用）。 */
function onQuestionReply(card: QuestionEntry, answers: string[][]): void {
  emit('questionReply', card, answers)
}
function onQuestionReject(card: QuestionEntry): void {
  emit('questionReject', card)
}
function onPermissionReply(card: PermissionEntry, value: PermissionReplyValue, message?: string): void {
  emit('permissionReply', card, value, message)
}
</script>

<template>
  <section class="chat-view" data-testid="chat-view">
    <div
      v-if="directoryWatermark"
      class="chat-view__directory-watermark"
      data-testid="chat-directory-watermark"
      aria-hidden="true"
      :style="{ color: directoryWatermark.color, '--wm-size': directoryWatermark.size }"
    >
      <span class="chat-view__directory-watermark-text truncate-single">{{ directoryWatermark.name }}</span>
    </div>
    <div class="chat-view__topbar-band">
      <ChatTopBar
        :title="topbarTitle"
        :full-title="topbarTitleFull"
        :show-left-toggle="showLeftToggle"
        :show-right-toggle="showRightToggle"
        :context-usage="contextUsage"
        @toggle-left="emit('toggleLeft')"
        @toggle-right="emit('toggleRight')"
      />
    </div>

    <div class="chat-view__content">
    <p v-if="initialLoading" class="chat-view__state" data-testid="message-loading">加载中…</p>
    <div v-else-if="initialError && !recovering" class="chat-view__state" data-testid="message-error">
      <span>{{ initialError }}</span>
      <button
        v-if="initialIsRecovery"
        type="button"
        data-testid="message-recovery-retry"
        @click="retryRecovery()"
      >
        重试（重新同步）
      </button>
      <button v-else type="button" data-testid="message-retry" @click="retryInitialLoad()">重试</button>
    </div>
    <template v-else>
      <ChatMessageList
        ref="messageListRef"
        :rows="rows"
        :session-id="sessionId"
        :directory="directory"
        :token-streaming="tokenStreaming"
        :has-more="hasMore"
        :loading-more="loadingMore"
        :refreshing="refreshing"
        :recovering="recovering"
        :banner-recovery-error="bannerRecoveryError"
        :banner-error="bannerError"
        :stream-reconnecting="streamReconnecting"
        :replay-degraded="replayDegraded"
        :show-live="showLive"
        :live-text="pacer.displayText.value"
        :live-done="token.liveDone.value"
        :live-truncated="liveTruncated"
        :show-frozen="showFrozen"
        :frozen-text="frozenText"
        :actions-disabled="busyGate"
        :can-fork="canFork"
        @load-more="loadMore()"
        @retry-recovery="retryRecovery()"
        @retry-refresh="retryMessageRefresh()"
        @expanded="onExpanded"
        @select-subagent="(sessionId) => emit('selectSubagent', sessionId, directory)"
        @revert="onListRevert"
        @fork="onListFork"
      />

      <!-- 仅消费当前会话代次的 abort 错误，避免旧会话重试入口误杀新运行。 -->
      <p v-if="currentAbortError" class="chat-view__banner" data-testid="message-abort-error">
        中止失败：{{ currentAbortError.message }}
        <button type="button" data-testid="message-abort-retry" :disabled="aborting" @click="abort">
          {{ aborting ? '重试中…' : '重试中止' }}
        </button>
      </p>
      <!-- agent/command 双清单失败横幅（v4.5.2：错误可能来自任一侧——中性
            文案；错误不缓存：重试强制重拉）。 -->
      <p v-if="catalogsError" class="chat-view__banner" data-testid="message-catalog-error">
        目录清单加载失败：{{ catalogsError }}
        <button type="button" data-testid="message-catalog-retry" @click="refreshCatalogs()">重试</button>
      </p>
      <p v-if="modelsError" class="chat-view__banner" data-testid="message-model-catalog-error">
        模型目录加载失败：{{ modelsError }}
        <button type="button" data-testid="message-model-catalog-retry" @click="refreshModels()">重试</button>
      </p>
      <ProviderErrorCard
        v-if="providerError"
        class="chat-view__banner"
        :error="providerError"
        testid="provider-error-banner"
      />

      <StatusSlot
        :questions="sessionQuestions"
        :permissions="sessionPermissions"
        :pending-keys="pendingKeys ?? []"
        :action-errors="actionErrors ?? {}"
        :stale-notice="!!staleNotice"
        :status="sessionStatus ?? null"
        :send-error="sendError"
        :connecting="connecting"
        :streaming="tokenStreaming"
        :session-composite="sessionComposite ?? null"
        :topology-incomplete="topologyIncomplete === true"
        @question-reply="onQuestionReply"
        @question-reject="onQuestionReject"
        @permission-reply="onPermissionReply"
        @dismiss-stale-notice="emit('dismissStaleNotice')"
        @resend="resend"
      />

      <!-- T10（#13）：撤回挂起卡片——发送下一条时生效；取消恢复全量消息。 -->
      <div
        v-if="pendingRevert"
        class="chat-view__pending-revert"
        data-testid="pending-revert-card"
        role="status"
      >
        <span class="chat-view__pending-revert-text truncate-single"
          >待撤回：{{ pendingRevert.preview }} · 发送下一条时生效</span
        >
        <button
          type="button"
          data-testid="pending-revert-cancel"
          @click="cancelRevert"
          @keydown.enter.prevent="cancelRevert"
          >取消</button
        >
      </div>

      <ChatComposer
        v-if="!subagent"
        v-model="draft"
        :session-id="props.sessionId"
        :agent-name="selectedAgent"
        :agents="catalogAgents"
        :agents-loading="catalogsLoading"
        :commands="catalogCommands"
        :selected-model="selectedModel"
        :providers="modelProviders"
        :models-loading="modelsLoading"
        :disabled="authorityBusy || revertSendBlocked"
        :streaming="tokenStreaming"
        :running="composerRunning"
        :busy-child-count="sessionComposite?.busyChildCount ?? 0"
        :directory="directory"
        :aborting="aborting"
        :abort-error="currentAbortError?.message"
        @send="send"
        @abort="abort"
        @select-agent="onSelectAgent"
        @select-model="onSelectModel"
      />
      <!-- 需求④：subagent 会话只读——不渲染 composer（无发送控件），
           不订阅发送链；提示条复用 hint 视觉（muted 小字 + 图标）。 -->
      <p v-else class="chat-view__readonly" data-testid="composer-readonly">
        <IconSmartToy :size="14" />
        子 agent 会话为只读，不支持发送消息
      </p>
    </template>
    </div>
  </section>
</template>

<style scoped>
.chat-view {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  width: 100%;
  background: var(--bg);
}

/* 目录水印：basename 居中，半透明 hash 色（内联注入）；长名自适应收缩到
 * 聊天列宽度并留边，不横向溢出。仅水印着色，画布背景不染色。 */
.chat-view__directory-watermark {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  z-index: var(--z-base);
  padding: var(--sp-8);
  overflow: hidden;
  font-size: var(--wm-size, var(--fs-display));
  font-weight: var(--fw-semibold);
  line-height: var(--lh-tight);
  text-align: center;
  pointer-events: none;
  user-select: none;
}

.chat-view__directory-watermark-text {
  max-width: min(100%, var(--chat-measure, 1080px));
}

.chat-view__topbar-band {
  position: relative;
  z-index: var(--z-raised);
  flex: none;
  width: 100%;
  background: var(--surface-band);
}

/* 宽屏顶栏与消息列共用 1080px measure；窄屏则延展到中轨边缘，让右侧
 * UsageRing 固定在视口一侧而不是漂在收束列的右缘。 */
.chat-view__topbar-band > :deep(.chat-topbar) {
  width: min(100%, var(--chat-measure, 1080px));
}

@media (max-width: 767px) {
  .chat-view__topbar-band > :deep(.chat-topbar) {
    width: 100%;
  }
}

.chat-view__content {
  position: relative;
  z-index: var(--z-raised);
  width: min(100%, var(--chat-measure, 1080px));
  margin-inline: auto;
}

.chat-view__content {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

/* 其余内容仍收束在 --chat-measure 中。 */
.chat-view__content > :deep(.chat-view__state),
.chat-view__content > :deep(.chat-view__banner),
.chat-view__content > :deep(.chat-view__pending-revert),
.chat-view__content > :deep(.status-slot),
.chat-view__content > :deep(.composer),
.chat-view__content > :deep(.chat-view__readonly) {
  width: 100%;
  align-self: stretch;
}

/* 保持输入与状态操作区使用基础底色；消息列表仍可透出目录底色。 */
.chat-view__content > :deep(.status-slot),
.chat-view__content > :deep(.composer) {
  background: var(--bg);
}

.chat-view__state {
  width: calc(100% - var(--sp-8));
  margin: var(--sp-4);
  font-size: var(--fs-body);
  color: var(--on-surface-variant);
}

.chat-view__state button,
.chat-view__banner button {
  margin-left: var(--sp-2);
  padding: var(--sp-0) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface-c);
}

.chat-view__banner {
  flex: none;
  width: calc(100% - var(--sp-8));
  margin: 0 var(--sp-4) var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-error-container);
  background: var(--error-container);
  border-radius: var(--r-md);
}

/* T10（#13）：撤回挂起卡片（弱化提示行 + 取消钮键盘可达）。 */
.chat-view__pending-revert {
  flex: none;
  width: calc(100% - var(--sp-8));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  margin: 0 var(--sp-4) var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  background: var(--surface-c);
  border-radius: var(--r-md);
}

/* 单行截断由全局 .truncate-single 提供（R6.2）。 */

/* 需求④：subagent 会话只读提示条（复用 hint 视觉：muted 小字 + 图标）。 */
.chat-view__readonly {
  flex: none;
  width: calc(100% - var(--sp-8));
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 var(--sp-4) var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  background: color-mix(in srgb, var(--surface-variant) 50%, transparent);
  border-radius: var(--r-md);
}
</style>

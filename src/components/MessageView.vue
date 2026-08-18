<script setup lang="ts">
// 消息主视图（mvp-plan §4 屏 2）：M1 只读骨架/分页/展开 + M2 发送/token 流。
// 头部（会话 id 缩略 + 返回）+ 升序消息列表（旧→新，新在底）+ 底部输入区。
// 数据流由 useMessages 供给（本组件创建 composable，HomeView 只做挂载与 back 接线）。
// R4：placeholder（thin_placeholder_* part）未展开是正常状态 —— 渲染为
// 「[未展开消息]」占位行 + 「加载全文」按钮，不算错误；展开失败才有独立错误 + 重试。
//
// M2（Wave2-T1）：
//  - 发送 = sendPrompt(sessionId, {parts:[{type:'text',text}]}, directory, mode)
//    ——directory 用 props 传入的资源目录（§6.1 红线），mode 由 HomeView 下传；
//  - token 流：useTokenStream 独立连接（挂载 open / 卸载 close / sid 切换自动
//    重开）；流式期间列表底部渲染 live 区块（renderMarkdown 渲染累积文本 +
//    「生成中…」）+ abort（abortSession）；
//  - token 流 resync 帧 → useMessages.onResync（重连无 replay → 权威冷启动）；
//  - 终态权威覆盖：流无明确 end 帧——digest → refresh → 权威列表落地，
//    liveMessageID 出现在权威列表时 live 区块消失（liveInList）。
import { computed, nextTick, onMounted, onScopeDispose, onUnmounted, ref, toRef, watch } from 'vue'
import { V3_WIRE_VERSION, type ApiMode, type ExpandCategory, type ExpandFragmentResponse, type ExpandRef, type MessageSkeleton } from '../api/protocol'
import { abortSession, parseFileContentHref, sendPrompt } from '../api/endpoints'
import { errorCopy } from '../api/errorCopy'
import { expandEnvelopeMatches, expandRefKey as refKey, expandRefSignature as refSignature, upsertExpandCache, type CachedExpand } from '../chat/expandCache'
import { useMessages } from '../composables/useMessages'
import { useTokenStream } from '../composables/useTokenStream'
import { ensureHighlighter, fileLinksEnabled, renderMarkdown } from '../markdown/renderer'
import { useCatalogs } from '../composables/useCatalogs'
import {
  buildRenderBlocks,
  isFoldExpanded,
  toggleFold,
  resetFoldState,
  omittedRefForPart,
  type RenderBlock,
} from '../chat/blocks'
import MessageInput from './MessageInput.vue'
import AgentCommandPicker from './AgentCommandPicker.vue'
import PartCards from './chat/PartCards.vue'
import ToolFoldBar from './chat/ToolFoldBar.vue'
import ExpandCard from './ExpandCard.vue'
import FileViewer from './FileViewer.vue'

const props = withDefaults(defineProps<{
  sessionId: string
  directory: string
  /** 双模（v2/v3）：写端点与 token 流 URL/头分叉，由 HomeView 检测后下传。 */
  mode: ApiMode
  /** Request-level selected wire version shared by token stream and expand requests. */
  selectedWireVersion?: number
  /** M3 Wave2 Lane B：serverMerge 能力探测结果（health.features.serverMerge === true），
   *  由 HomeView 检测后下传，本组件透传 useMessages（缺省 false 等价现状）。 */
  serverMerge?: boolean
}>(), { selectedWireVersion: V3_WIRE_VERSION })

// 预留：返回会话列表（集成层接线）。
const emit = defineEmits<{
  back: []
}>()

// F2（rev-sgpt 终审）：directory 必填非空——会话资源按目录绑定，缺失属编程错误。
const directoryRef = computed<string>(() => props.directory)

/* --------------------------------------------------------------------------
 * M3（Wave 1）：agent 选择器接线（M5 起 command 清单移除——仅 agent）
 * ------------------------------------------------------------------------ */

/** 选中 agent（会话内状态；null = 默认不指定）。选中态持有在本组件——
 *  AgentCommandPicker/MessageInput 均为纯受控展示（F6 同源语义）。 */
const selectedAgent = ref<string | null>(null)

/** catalog 按需加载（§6.1 红线：directory 跟随会话资源目录；目录切换重拉）。 */
const {
  agents: catalogAgents,
  loading: catalogsLoading,
  error: catalogsError,
  loaded: catalogsLoaded,
  load: loadCatalogs,
  refresh: refreshCatalogs,
} = useCatalogs(directoryRef)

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
  },
)

function onSelectAgent(name: string | null): void {
  selectedAgent.value = name
}

function clearAgent(): void {
  selectedAgent.value = null
}


const {
  messages,
  loading,
  loadingMore,
  refreshing,
  recovering,
  error,
  recoveryError,
  hasMore,
  expanded,
  expanding,
  expandErrors,
  loadInitial,
  loadMore,
  refresh,
  refreshImmediate,
  expandMessage,
  retryRecovery,
  onDigest,
  onResync,
} = useMessages(toRef(props, 'sessionId'), {
  directory: directoryRef,
  onAuthoritySettled: () => onAuthoritySettled(),
  // M3 Wave2：serverMerge 能力探测结果透传（Lane A 签名 opts.serverMerge?: boolean，
  // 缺省 false 等价现状——skeleton 客户端展开）。
  serverMerge: props.serverMerge === true,
})

// Token 流（M2）：挂载开流、卸载/切换关闭（composable 内 watch sid + scope dispose）。
// resync 帧上抛 → useMessages.onResync（payload 形态适配：token 流 resync 是
// {reason, sessionID}，useMessages 恢复无需 payload——帧到达即要求权威冷启动）。
const token = useTokenStream(toRef(props, 'sessionId'), toRef(props, 'mode'), {
  onResync: () => onResync(),
  wireVersion: props.selectedWireVersion,
  // F2：session_idle 是正常 generation 完成，不走 onResync 冷启动；但它
  // 必须立即取权威终稿，交接门槛在 refreshImmediate 成功后才打开。
  onSessionIdle: () => onSessionIdle(),
})
const highlighterReady = ref(false)
onMounted(() => {
  token.open()
  void ensureHighlighter().then((ready) => {
    // renderer.ts stays pure/module-scoped; this dependency invalidates existing rows/live HTML.
    highlighterReady.value = ready
  })
  // M3：catalog 按需加载（useCatalogs 惰性——挂载即首次 load）。
  void loadCatalogs()
})
onUnmounted(() => {
  cancelIdleFreshReadRetry()
  token.close()
})

// 集成层（HomeView）经模板 ref 投递 SSE 帧：
//  - onDigest：选中会话的 digest → 节流首页刷新；
//  - onResync：server.connected / resync → 节流恢复（M1 出口「断网重连恢复」）。
defineExpose({ onDigest, onResync })

/* ---------------------------------------------------------------------------
 * B5b-3 终审 F2：markdown file 链接点击 → FileViewer（生产消费通路）。
 * renderer 已保证 VITE_ENABLE_FILE_LINKS 关闭时不产出可点击 file 链接（维持
 * 纯文本现状）；此处事件委托拦截规范 href 的点击，preventDefault 阻断浏览器
 * 原始导航（直接打开 JSON API），改由 FileViewer 以业务参数发起规范请求并
 * 按四分类渲染。非 file 链接（外链/锚点）不受影响。
 * ------------------------------------------------------------------------- */
interface FileViewTarget {
  directory: string
  path: string
}
const fileTarget = ref<FileViewTarget | null>(null)

/** v-html 容器（message-md / message-live-body）统一点击委托。 */
function onMessageBodyClick(event: MouseEvent): void {
  if (!fileLinksEnabled()) return // 开关关闭：renderer 不产链接，此为纵深防御
  const anchor = (event.target as Element | null)?.closest?.('a')
  if (!anchor) return
  const href = anchor.getAttribute('href')
  if (href === null) return
  const parsed = parseFileContentHref(href)
  if (parsed === null) return
  event.preventDefault() // 不发生浏览器原始导航（打开 JSON API）
  fileTarget.value = parsed
}

function closeFileViewer(): void {
  fileTarget.value = null
}

const TEXT_SUMMARY_LIMIT = 200

interface MessageRow {
  key: string
  id: string | null
  role: string
  time: string
  /**
   * M4B（m4-plan §3）：parts → 渲染块（buildRenderBlocks 输出，含 assistant
   * 展开态 markdown 预计算 html 字段——rev 修复 MINOR-1：预计算挪回 computed，
   * 模板不再直调 renderMarkdown/buildRenderBlocks，避免每次重渲染重复计算）。
   */
  blocks: RenderBlock[]
  isExpanded: boolean
  expanding: boolean
  error: string | null
  expandRefs: ExpandRef[]
}

// 缓存纯语义（键/签名/envelope 校验/FIFO 上限）在 src/chat/expandCache.ts
//（终判 MINOR-1/MINOR-3：抽出为纯函数可直接单测）。
const expandedFragments = ref(new Map<string, CachedExpand>())

/**
 * category → fragment data 字段 → 回填目标 part 字段映射。
 * 规格边界（M6）：part_url/part_source/part_snapshot（file/step part）当前在
 * blocks.ts 渲染为无内容语义的 tag，无 ExpandCard 入口——映射保留是为未来
 * file/step 内容渲染升级直接可用；M6 UI 展开承诺范围 = text/reasoning/tool 状态。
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

function requiredOmittedRef(part: { [key: string]: unknown }, refs: ExpandRef[]): ExpandRef {
  const result = omittedRefForPart(part, refs)
  if (result === undefined) throw new Error('expand ref missing')
  return result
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

/** info.time.updated（ISO）安全读取。 */
function updatedOf(m: MessageSkeleton): string | undefined {
  const time = m.info?.['time']
  if (typeof time === 'object' && time !== null && 'updated' in time) {
    const updated = (time as { updated?: unknown }).updated
    if (typeof updated === 'string') return updated
  }
  return undefined
}

/** 简单相对时间（与 SessionList 相同规则；按 lane 约定复制而非 import）。 */
function relTime(iso?: string): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '—'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

/** 骨架文本摘要截断 ~200 字；已展开的 full 消息渲染全文。 */
function summarize(text: string, isExpanded: boolean): string {
  return isExpanded || text.length <= TEXT_SUMMARY_LIMIT
    ? text
    : `${text.slice(0, TEXT_SUMMARY_LIMIT)}…`
}

function partsOf(m: MessageSkeleton): Array<{ id?: string; [key: string]: unknown }> {
  return Array.isArray(m.parts) ? m.parts : []
}

/**
 * M4B：rows computed 同时完成分组（buildRenderBlocks）与 markdown 预计算
 * （live 流不经过此管线——useTokenStream liveParts 既有直渲路径不变）。
 * 消息无 id → messageId=null → 折叠分组关闭（rev 修复 MAJOR-1：展开记忆键
 * 只对跨分页稳定的 id 启用；旧 idx 回退键在 prepend 后漂移会丢展开记忆）。
 */
const rows = computed<MessageRow[]>(() => {
  void highlighterReady.value
  return messages.value.map((m, i) => {
    const rawId = m.info?.id
    const id = typeof rawId === 'string' && rawId !== '' ? rawId : null
    const isExpanded = id !== null && expanded.value.has(id)
    const role = roleOf(m)
    // M2：assistant 展开态走 markdown（renderMarkdown sanitize 后 v-html）；
    // user 消息与摘要态保持纯文本插值（{{ }} 天然转义）。
    const mdEnabled = isExpanded && role === 'assistant'
    const messageRefs = Array.isArray(m.info?.expandRefs) ? m.info.expandRefs : []
    const blocks = buildRenderBlocks(partsOf(m), { messageId: id, expandRefs: messageRefs }).map((block) => {
      if (block.kind === 'conversation') {
        const ref = block.omitted
        const cached = ref === undefined ? undefined : expandedFragments.value.get(refKey(ref))
        const text = ref !== undefined && cached !== undefined && cached.signature === refSignature(ref) ? responseText(ref, cached.response) : block.text
        const next = cached !== undefined && text !== null ? { ...block, text, omitted: undefined } : block
        return mdEnabled && !next.placeholder && next.omitted === undefined
          ? { ...next, html: renderMarkdown(next.text) }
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
      if (block.kind === 'fold') {
        return {
          ...block,
          entries: block.entries.map((entry) => ({ ...entry, part: expandedPart(entry.part, messageRefs) })),
        }
      }
      return block
    })
    return {
      key: id ?? `idx${i}`,
      id,
      role,
      time: relTime(updatedOf(m)),
      blocks,
      isExpanded,
      expanding: id !== null && expanding.value.has(id),
      error: id !== null ? (expandErrors.value[id] ?? null) : null,
      expandRefs: messageRefs,
    }
  })
})

/** Fold 高度变化不会必然改变 rows.length；把展开态与运行态组成签名，
 * 供跟底逻辑感知自动展开带来的布局变化。 */
const expandedFoldSignature = computed(() => rows.value
  .flatMap((row) => row.blocks
    .filter((block) => block.kind === 'fold')
    .map((block) => `${block.foldKey}:${block.hasRunning ? 'running' : 'idle'}:${isFoldExpanded(block.foldKey) ? 'open' : 'closed'}`))
  .join('|'))

/** 列表为空时的初始加载态（全屏态；loadMore/refresh 不置 loading）。 */
const initialLoading = computed(() => loading.value)

/* --------------------------------------------------------------------------
 * #2（用户需求）：限高内滚——消息滚动区跟底。
 * 滚动容器 = .message-view__scroll（模板 ref）。语义：
 *  - atBottom：距底 < 80px 视为「锁底」——scroll 事件驱动；初始/切会话为 true；
 *  - 新内容（rows 长度变化 / token 流 live 文本增长）且 atBottom → 自动滚底；
 *    用户上翻（scroll 距底 ≥80px）即解锁，不再打扰；
 *  - 「回到底部」浮动按钮：解锁且有消息时出现，点击回底并重新锁底；
 *  - 进会话/切会话初始置底：sessionId 变化先重置 atBottom，随后 rows 从空
 *    加载触发滚底。前插锚定（loadMore 旧消息前插不跳位）依赖浏览器原生
 *    overflow-anchor（Chrome 默认启用）：happy-dom 无布局引擎，前插场景的
 *    滚动位置保持属浏览器行为，不在此单测（见 MessageView.test.ts 注释）。
 * ------------------------------------------------------------------------ */
const AT_BOTTOM_THRESHOLD = 80
const scrollEl = ref<HTMLElement | null>(null)
const atBottom = ref(true)
const foldAnchors = new Map<string, HTMLElement>()
let foldToggleGeneration = 0
let pendingFoldRaf: number | null = null

function setFoldAnchor(foldKey: string, element: unknown): void {
  const candidate = element instanceof HTMLElement
    ? element
    : (element as { $el?: unknown } | null)?.$el
  if (candidate instanceof HTMLElement) foldAnchors.set(foldKey, candidate)
  else foldAnchors.delete(foldKey)
}

function cancelFoldAnchorCompensation(): void {
  if (pendingFoldRaf !== null) {
    cancelAnimationFrame(pendingFoldRaf)
    pendingFoldRaf = null
  }
}

/** plan §2.1：仅手动 toggle 做视觉锚定，自动展开和锁底交给跟底逻辑。 */
function handleFoldToggle(foldKey: string): void {
  cancelFoldAnchorCompensation()
  const generation = ++foldToggleGeneration
  const anchor = foldAnchors.get(foldKey)
  const scroll = scrollEl.value
  const locked = atBottom.value
  const beforeTop = anchor?.getBoundingClientRect().top

  toggleFold(foldKey)
  if (locked || anchor === undefined || scroll === null || beforeTop === undefined) return

  void nextTick().then(() => {
    if (generation !== foldToggleGeneration) return
    pendingFoldRaf = requestAnimationFrame(() => {
      if (generation !== foldToggleGeneration) return
      pendingFoldRaf = requestAnimationFrame(() => {
        pendingFoldRaf = null
        if (generation !== foldToggleGeneration) return
        scroll.scrollTop += anchor.getBoundingClientRect().top - beforeTop
      })
    })
  })
}

function updateAtBottom(): void {
  const el = scrollEl.value
  if (el === null) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_THRESHOLD
}

function scrollToBottom(): void {
  const el = scrollEl.value
  if (el === null) return
  el.scrollTop = el.scrollHeight
}

function onScroll(): void {
  updateAtBottom()
}

/** 解锁且有消息时悬浮「回到底部」。 */
const showJumpToBottom = computed(() => !atBottom.value && rows.value.length > 0)

function jumpToBottom(): void {
  atBottom.value = true
  scrollToBottom()
}

// 新内容（新消息/深页计数变化/live 流文本增长）且锁底 → 下一帧滚底；
// 用户在旧内容区上翻（解锁）时完全不打扰。
// rev-1 F1（MAJOR）：nextTick 回调异步执行，执行时用户可能已上滚解锁——
// 滚底动作在回调内**复查** atBottom 才执行；若已解锁则放弃本次滚底。
// jumpToBottom 为显式用户意图（先置 atBottom 再滚底），不经此路径。
watch(
  [() => rows.value.length, token.liveText],
  () => {
    if (!atBottom.value) return
    void nextTick().then(() => {
      if (atBottom.value) scrollToBottom()
    })
  },
)

// 切会话/重新进入：重置锁底，新列表落地后经上方 watch 置底（避免沿用旧会话
// 的上翻解锁状态——每次进入会话都从底部看近期内容）。
watch(
  () => props.sessionId,
  () => {
    cancelFoldAnchorCompensation()
    foldToggleGeneration += 1
    resetFoldState()
    atBottom.value = true
  },
)

onScopeDispose(() => {
  cancelFoldAnchorCompensation()
  foldToggleGeneration += 1
  foldAnchors.clear()
})

watch(expandedFoldSignature, (next, previous) => {
  if (next === previous || !atBottom.value) return
  void nextTick().then(() => {
    // 自动展开期间用户可能已经上翻，回调内必须再次复查锁底状态。
    if (atBottom.value) scrollToBottom()
  })
})
/**
 * 列表为空时的错误态（含重试）。恢复失败优先于普通错误展示，重试按钮按
 * 状态分派（rev F2）：recoveryError → retryRecovery（完整冷启动），
 * 普通 error → loadInitial。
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

/** 权威加载在途（F1：与翻页按钮同公式）——展开按钮同步禁用，防死态交错。 */
const authorityBusy = computed(() => loading.value || refreshing.value || recovering.value)

function expand(mid: string): void {
  void expandMessage(mid)
}

/* --------------------------------------------------------------------------
 * M2：发送 / token 流式 / abort
 * ------------------------------------------------------------------------ */

/** 发送链路（§6.1 红线：directory 用 props 传入的资源目录，mode 同 props）。 */
const sending = ref(false)
const sendError = ref<string | null>(null)
/**
 * F6（rev-3）草稿所有权在父级：MessageInput 受控（v-model）。发送乐观清空；
 * 失败恢复 merge 策略——仅当用户未在发送期间重新输入（当前框为空）才回填，
 * 用户已重新输入则不打扰（新草稿优先，失败原因仍可见于横幅）。
 */
const draft = ref('')

async function send(text: string): Promise<void> {
  const trimmed = text.trim()
  if (trimmed === '' || sending.value) return
  sending.value = true
  sendError.value = null
  draft.value = '' // 乐观清空：成功路径即时爽快（F6）
  try {
    await sendPrompt(
      props.sessionId,
      {
        parts: [{ type: 'text', text: trimmed }],
        // M3：选中 agent 随发送透传（protocol.ts TextPromptInput.agent?）。
        // F4（rev-sgpt）：catalog 未就绪（跨目录切换在途/失败——loaded=false）
        // 时 selectedAgent 可能仍是旧目录的陈旧选择，不得附到当前目录的写
        // 请求——忽略（不传 agent 字段）。目录数据本身是可信的，只在不可信期
        //（未落地）拦截——不校验「selectedAgent ∈ agents 列表」。
        agent:
          catalogsLoaded.value && selectedAgent.value !== null
            ? selectedAgent.value
            : undefined,
      },
      props.directory,
      props.mode,
    )
    // 终态不在此处落地：流式渲染由 token 流驱动，权威列表由 digest → refresh 覆盖。
  } catch (err) {
    // M3 Wave2 Lane B：错误文案走 errorCopy（zh-CN 映射；Error 实例仍为 message）。
    sendError.value = errorCopy(err)
    // 失败恢复：仅当框为空（用户未在发送期间重新输入）才回填旧稿。
    if (draft.value.trim() === '') draft.value = trimmed
  } finally {
    sending.value = false
  }
}

/** 中止当前生成（abortSession 写端点）。N3（rev-4）：失败不静默——提示+可重试。 */
const aborting = ref(false)
const abortError = ref<{ message: string; messageID: string } | null>(null)

async function abort(): Promise<void> {
  if (aborting.value) return
  const generationID = token.liveMessageID.value
  const previousError = abortError.value
  // N3：重试按钮属于失败时捕获的 generation；新 turn/session 已切换时，
  // 清掉旧错误但绝不发 session 级 abort，避免误杀新生成。
  if (
    generationID === null ||
    !token.active.value ||
    (previousError !== null && previousError.messageID !== generationID)
  ) {
    abortError.value = null
    return
  }
  aborting.value = true
  try {
    await abortSession(props.sessionId, props.directory, props.mode)
    if (token.liveMessageID.value === generationID) abortError.value = null
  } catch (err) {
    // N3（rev-4）：abort 是尽力而为的取消信号，但失败要让用户可见可重试。
    // M3 Wave2 Lane B：错误文案走 errorCopy（zh-CN 映射）。
    if (token.liveMessageID.value === generationID) {
      abortError.value = {
        message: errorCopy(err),
        messageID: generationID,
      }
    }
  } finally {
    aborting.value = false
  }
}

/** 输入区禁用 = 仅权威加载/恢复在途（发送中不禁输入——F6：用户可在发送期间继续编辑下一稿；send() 内 sending 防重入）。 */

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
 * F2/F10/F11/F12/F13：唯一的 live→权威证据门。
 * idleNeedsFreshRead 只由 session_idle 置位；authorityFreshRead 只记录一次
 * session_idle 之后发起的 refreshImmediate 原始 fresh page 结果。列表 merge 后
 * 是否含 live ID 不参与证据判定。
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
  cancelIdleFreshReadRetry()
  authorityRefreshMessageID.value = messageID
  idleNeedsFreshRead.value = true
  authorityFreshRead.value = null
  idleReadGen.value += 1
  void completeAuthorityRefresh(messageID, idleReadGen.value)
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
    abortError.value = null
  }
})
watch(token.liveDone, (done) => {
  if (!done) resetAuthorityRefreshGate()
})

/**
 * F2/F10/F11/F12/F13：交接必须同时满足 generation 终态与 I1 原始 fresh
 * page 证据；merge 后列表含 ID、旧 full、早于 idle 的 recovery 响应均不够。
 */
const liveHandover = computed(
  () => {
    const mid = token.liveMessageID.value
    const evidence = authorityFreshRead.value
    return (
      mid !== null &&
      liveInList.value &&
      token.liveDone.value &&
      !idleNeedsFreshRead.value &&
      evidence !== null &&
      evidence.messageID === mid &&
      evidence.freshIds.has(mid)
    )
  },
)

/**
 * F1/F2：交接成立 → token 流 live 态即刻清理（clearLive 幂等）——否则
 * token.active 永真，MessageInput 停在 abort 形态、live 区块残留。watch
 * 合成值使 done 与 digest 的任意先后顺序都能触发一次交接。
 */
watch(liveHandover, (settled) => {
  if (settled) {
    abortError.value = null
    resetAuthorityRefreshGate()
    token.clearLive()
  }
})

/**
 * F1/F2（rev-3）：流式形态 = token 在追踪 live 消息 **且** 交接未成立。
 * 仅 token.active 不够——权威+终态接管后必须回到发送形态。
 */
const tokenStreaming = computed(() => token.active.value && !liveHandover.value)

/** live 区块可见：token 流在流式中 且 交接（权威覆盖 + 终态）未成立。 */
const showLive = computed(() => token.active.value && !liveHandover.value)

/** N1（rev-4）：live 消息存在被截断的 part（服务端 oversized/超限弃流）。 */
const liveTruncated = computed(() => token.liveTruncated.value)

/**
 * M3 Wave2 Lane B（重连 UX）：token 流断开 = lastError 非空且 generation 未终态
 * （session_idle 落定后不再提示）。重连策略不变（useTokenStream 既有指数退避 +
 * Last-Event-ID 续连），此处仅补可见性。
 */
const streamReconnecting = computed(
  () => token.lastError.value !== null && !token.liveDone.value,
)

/** 累积文本经 markdown 渲染（renderer 输出已 sanitize——R8/R10 评审）。 */
const liveHtml = computed(() => {
  void highlighterReady.value
  return renderMarkdown(token.liveText.value)
})

</script>

<template>
  <section class="message-view">
    <header class="message-view__header">
      <button
        type="button"
        class="message-view__back"
        data-testid="message-back"
        @click="emit('back')"
      >
        ← 返回
      </button>
      <span class="message-view__sid" data-testid="message-sid" :title="sessionId">
        会话 {{ sessionId.slice(0, 12) }}
      </span>
    </header>

    <p v-if="initialLoading" class="message-view__state" data-testid="message-loading">加载中…</p>
    <div v-else-if="initialError && !recovering" class="message-view__state" data-testid="message-error">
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
      <!-- #2（限高内滚）：消息内容区滚动容器——header 与输入区固定，此区
           flex:1 内滚。跟底/锁底逻辑见 setup（AT_BOTTOM_THRESHOLD=80）。 -->
      <div
        ref="scrollEl"
        class="message-view__scroll"
        data-testid="message-scroll"
        @scroll="onScroll"
      >
      <!-- F2（rev 第九轮）：恢复指示与列表并存（非空时过渡显示），空会话时
           「暂无消息」不得吞掉 recovering——横幅与强制重试出口始终可见；
           恢复挂起期间列表内容不可信，空态文案暂不展示。 -->
      <p v-if="recovering" class="message-view__recovering" data-testid="message-recovering">
        重连恢复中…（正在同步最新会话数据）
        <!-- F1（rev 第八轮）兜底：病态挂起的恢复无 recoveryError——常显强制重试，
             retryRecovery 经 bumpSeq 代次接管旧恢复（晚到响应被丢弃）。 -->
        <button
          type="button"
          data-testid="message-force-retry"
          @click="retryRecovery()"
        >
          强制重试
        </button>
      </p>
      <template v-if="rows.length > 0">
      <button
        v-if="hasMore"
        type="button"
        class="message-view__more"
        data-testid="message-load-more"
        :disabled="loadingMore || refreshing || recovering"
        @click="loadMore()"
      >
        {{ loadingMore ? '加载中…' : '加载更早消息' }}
      </button>
      <p v-if="bannerRecoveryError" class="message-view__banner" data-testid="message-recovery-error">
        {{ bannerRecoveryError }}
        <button type="button" data-testid="message-recovery-retry" @click="retryRecovery()">
          重试（重新同步）
        </button>
      </p>
      <p v-if="bannerError" class="message-view__banner" data-testid="message-banner-error">
        {{ bannerError }}
        <button type="button" data-testid="message-banner-retry" @click="retryMessageRefresh()">重试</button>
      </p>
      <ol class="message-view__list">
        <li
          v-for="row in rows"
          :key="row.key"
          class="message-view__item"
          :class="{ 'message-view__item--expanded': row.isExpanded }"
          data-testid="message-item"
        >
          <div class="message-view__meta">
            <span class="message-view__role" data-testid="message-role">{{ row.role }}</span>
            <span class="message-view__time" data-testid="message-time">{{ row.time }}</span>
          </div>
          <div class="message-view__parts">
            <!-- M4B（m4-plan §3）：parts 渲染段由 buildRenderBlocks 驱动（rev
                 修复 MINOR-1：分组与 markdown 预计算都挪进 rows computed，
                 模板只消费 row.blocks——Conversation（text/placeholder）/
                 Reasoning（THINKING 卡）/ToolRun（单 tool 与 task 独立卡）/
                 Fold（连续 tool≥2 折叠条+展开）/Tag（其余 `[type]` 弱标签）。
                 live 流不走此管线（useTokenStream liveParts 既有直渲路径不变）；
                 /full 展开逻辑（expandMessage）不变——full parts 落地后本管线
                 自然重分组。 -->
            <template v-for="block in row.blocks" :key="block.key">
              <template v-if="block.kind === 'conversation'">
                <ExpandCard
                  v-if="block.omitted"
                  :session-id="sessionId"
                   :directory="directory"
                   :mode="mode"
                   :selected-wire-version="selectedWireVersion"
                   :expand-ref="block.omitted!"
                  :streaming="tokenStreaming"
                  @expanded="onExpanded(block.omitted!, $event)"
                />
                <p
                  v-else-if="block.placeholder && !row.isExpanded"
                  class="message-view__placeholder"
                  data-testid="message-placeholder"
                >
                  [未展开消息]
                  <button
                    v-if="row.id"
                    type="button"
                    class="message-view__expand"
                    data-testid="message-expand"
                    :disabled="row.expanding || authorityBusy"
                    @click="row.id && expand(row.id)"
                  >
                    {{ row.expanding ? '加载中…' : '加载全文' }}
                  </button>
                </p>
                <!-- 展开在途的 placeholder：维持既有行为（空占位行，full 落地后整体替换）。 -->
                <p
                  v-else-if="block.placeholder"
                  class="message-view__text message-view__text--muted"
                  data-testid="message-part-tag"
                ></p>
                <!-- M2：assistant 展开态 markdown（rows computed 预计算，sanitize 输出）；
                     其余纯文本插值转义。 -->
                <!-- eslint-disable-next-line vue/no-v-html -->
                <div
                  v-else-if="block.html !== undefined"
                  class="message-view__md"
                  data-testid="message-md"
                  v-html="block.html"
                  @click="onMessageBodyClick"
                ></div>
                <p v-else class="message-view__text" data-testid="message-text"
                  >{{ summarize(block.text, row.isExpanded) }}</p
                >
              </template>
              <p
                v-else-if="block.kind === 'tag'"
                class="message-view__text message-view__text--muted"
                data-testid="message-part-tag"
                >{{ block.text }}</p
              >
              <template v-else-if="block.kind === 'reasoning'">
                <ExpandCard
                  v-if="block.omitted"
                  :session-id="sessionId"
                   :directory="directory"
                   :mode="mode"
                   :selected-wire-version="selectedWireVersion"
                   :expand-ref="block.omitted!"
                  :streaming="tokenStreaming"
                  @expanded="onExpanded(block.omitted!, $event)"
                />
                <PartCards
                  v-else
                  :part="block.part"
                  category="THINKING"
                  :session-id="sessionId"
                  :directory="directory"
                  :mode="mode"
                  :streaming="tokenStreaming"
                  :expand-refs="row.expandRefs"
                  @expanded="onExpanded(requiredOmittedRef(block.part, row.expandRefs), $event)"
                />
              </template>
              <template v-else-if="block.kind === 'tool-run'">
                <ExpandCard
                  v-if="omittedRefForPart(block.part, row.expandRefs)"
                  :session-id="sessionId"
                   :directory="directory"
                   :mode="mode"
                   :selected-wire-version="selectedWireVersion"
                   :expand-ref="requiredOmittedRef(block.part, row.expandRefs)"
                  :streaming="tokenStreaming"
                  @expanded="onExpanded(omittedRefForPart(block.part, row.expandRefs)!, $event)"
                />
                <PartCards
                  v-else
                  :part="block.part"
                  :category="block.category"
                  :session-id="sessionId"
                  :directory="directory"
                  :mode="mode"
                  :streaming="tokenStreaming"
                  :expand-refs="row.expandRefs"
                  @expanded="onExpanded(requiredOmittedRef(block.part, row.expandRefs), $event)"
                />
              </template>
              <template v-else>
                <!-- Fold：折叠条（类别 icon+计数）；展开态记忆在模块级 Map
                     （key=foldKey，组件重建不重置）。 -->
                <div :ref="(element) => setFoldAnchor(block.foldKey, element)">
                  <ToolFoldBar
                    :counts="block.counts"
                    :expanded="isFoldExpanded(block.foldKey)"
                    @toggle="handleFoldToggle(block.foldKey)"
                  />
                </div>
                <template v-if="isFoldExpanded(block.foldKey)">
                  <PartCards
                    v-for="(entry, k) in block.entries"
                    :key="`${block.key}-${k}`"
                    :part="entry.part"
                    :category="entry.category"
                    :session-id="sessionId"
                    :directory="directory"
                    :mode="mode"
                    :streaming="tokenStreaming"
                    :expand-refs="row.expandRefs"
                    @expanded="onExpanded(requiredOmittedRef(entry.part, row.expandRefs), $event)"
                  />
                </template>
              </template>
            </template>
          </div>
          <p v-if="row.error" class="message-view__expand-error" data-testid="message-expand-error">
            {{ row.error }}
            <button
              v-if="row.id"
              type="button"
              data-testid="message-expand-retry"
              @click="row.id && expand(row.id)"
            >
              重试
            </button>
          </p>
        </li>
      </ol>
      </template>
      <p v-else-if="!recovering" class="message-view__state" data-testid="message-empty">
        暂无消息
      </p>
      <!-- M3 Wave2 Lane B（重连 UX）：token 流断开可见提示——重连本身由
           useTokenStream 指数退避处理，此处不新增重连策略，仅可见性。 -->
      <p
        v-if="streamReconnecting"
        class="message-view__stream-reconnect"
        data-testid="message-stream-reconnect"
        role="status"
      >
        流式连接中断，重连中…
      </p>
      <!-- M2：token 流式 live 区块（新消息在底部）——累积文本 markdown 渲染 +
            「生成中…」；权威列表覆盖该消息且 session_idle 到达后消失。 -->
      <div v-if="showLive" class="message-view__item message-view__live" data-testid="message-live">
        <div class="message-view__meta">
          <span class="message-view__role" data-testid="message-live-role">assistant</span>
          <span class="message-view__hint" data-testid="message-live-hint">生成中…</span>
        </div>
        <!-- v-html 安全性由 renderer 的 sanitize 保证（R8/R10 评审），非原始注入。 -->
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="message-view__live-body" data-testid="message-live-body" v-html="liveHtml" @click="onMessageBodyClick"></div>
        <p v-if="liveTruncated" class="message-view__live-truncated" data-testid="message-live-truncated">
          实时预览已截断，最终内容将在权威消息落地后显示。
        </p>
      </div>
      <!-- #2：锁底解除且有消息时，悬浮「回到底部」（sticky 于滚动容器底）。 -->
      <button
        v-if="showJumpToBottom"
        type="button"
        class="message-view__jump"
        data-testid="message-jump"
        @click="jumpToBottom"
      >
        ⬇ 回到底部
      </button>
      </div>
      <!-- B5b-3 终审 F2：file 链接点击拦截后的内容查看面板（FileViewer 四分类：
            text 预览 / 图片 data URL 预览 / 白名单外 binary 下载 / fail-safe 降级；
            413/403 走 FileViewer 错误文案）。不引入路由，关闭即卸载（Blob URL 由
            FileViewer 卸载钩子回收）。 -->
      <div v-if="fileTarget" class="message-view__file-panel" data-testid="file-panel">
        <FileViewer
          :key="`${fileTarget.directory}|${fileTarget.path}`"
          :directory="fileTarget.directory"
          :path="fileTarget.path"
        />
        <button type="button" data-testid="file-panel-close" @click="closeFileViewer">关闭</button>
      </div>
      <!-- M2：发送失败横幅（F6 rev-3：草稿由父级恢复——见 send() merge 策略）。 -->
      <p v-if="sendError" class="message-view__banner" data-testid="message-send-error">
        发送失败：{{ sendError }}
      </p>
      <p v-if="abortError" class="message-view__banner" data-testid="message-abort-error">
        中止失败：{{ abortError.message }}
        <button type="button" data-testid="message-abort-retry" :disabled="aborting" @click="abort">
          {{ aborting ? '重试中…' : '重试中止' }}
        </button>
      </p>
      <!-- M3：agent 选择器（输入区上方）+ catalog 失败重试横幅
            （错误不缓存：重试走 refreshCatalogs 强制重拉）。 -->
      <AgentCommandPicker
        :agents="catalogAgents"
        :loading="catalogsLoading"
        :disabled="authorityBusy"
        @select-agent="onSelectAgent"
      />
      <p v-if="catalogsError" class="message-view__banner" data-testid="message-catalog-error">
        agent 目录加载失败：{{ catalogsError }}
        <button type="button" data-testid="message-catalog-retry" @click="refreshCatalogs()">重试</button>
      </p>
      <MessageInput
        v-model="draft"
        :session-id="props.sessionId"
        :agent-name="selectedAgent"
        :disabled="authorityBusy"
        :streaming="tokenStreaming"
        :aborting="aborting"
        :abort-error="abortError?.message"
        @send="send"
        @abort="abort"
        @clear-agent="clearAgent"
      />
    </template>
  </section>
</template>

<style scoped>
.message-view {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-height: 0;
}

.message-view__header {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  /* #2：header 固定（滚动区 flex:1 收缩时不被压缩）。 */
  flex-shrink: 0;
}

.message-view__back {
  padding: 0.25rem 0.6rem;
  font: inherit;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__back:hover {
  background: var(--code-bg);
}

.message-view__sid {
  overflow: hidden;
  font-size: 0.85rem;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-view__state {
  margin: 0.5rem 0;
  font-size: 0.85rem;
  color: var(--text);
}

.message-view__state button,
.message-view__banner button,
.message-view__recovering button,
.message-view__expand-error button {
  margin-left: 0.5rem;
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__banner,
.message-view__expand-error {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  color: var(--fail);
  border: 1px solid var(--fail);
  border-radius: 6px;
}

/* B5b-3 终审 F2：file 链接点击拦截后的查看面板（输入区上方，随开随关）。 */
.message-view__file-panel {
  margin: 0.5rem 0;
  padding: 0.5rem;
  font-size: 0.85rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
}

.message-view__file-panel button {
  margin-left: 0.5rem;
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__expand-error {
  margin-top: 0.35rem;
}

.message-view__recovering {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  color: var(--warn);
  border: 1px solid var(--warn);
  border-radius: 6px;
}

.message-view__more {
  align-self: center;
  margin-bottom: 0.25rem;
  padding: 0.2rem 0.8rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__more:hover:not(:disabled) {
  background: var(--code-bg);
}

.message-view__more:disabled {
  cursor: default;
  opacity: 0.6;
}

.message-view__list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* #2（限高内滚）：消息内容区滚动容器——header 上方固定、输入区下方固定，
   此区独占剩余高度并内滚。flex-basis:0 保证子级按 flex:1 优先收缩到剩余高
   度内，其它固定元素不被挤爆。 */
.message-view__scroll {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

/* #2：锁底解除时悬浮「回到底部」（sticky 于滚动容器可视区底部）。 */
.message-view__jump {
  position: sticky;
  bottom: 0.5rem;
  align-self: flex-end;
  padding: 0.25rem 0.7rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-bg);
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.15);
  cursor: pointer;
}

.message-view__jump:hover {
  background: var(--code-bg);
}

.message-view__item {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  /* #3（渲染 lazy）：屏外条目跳过渲染/绘制（DOM 保留；滚动回视口即渲染）。
     Chrome 原生支持；旧浏览器/非 Chromium 自动降级为正常渲染——纯渐进增强。
     happy-dom（测试）不实现 content-visibility 布局语义，以行为降级断言处理
     （见 MessageView.test.ts #2 段注释）。 */
  content-visibility: auto;
  contain-intrinsic-size: auto 320px;
}

.message-view__item--expanded {
  border-color: var(--warn);
}

.message-view__meta {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.25rem;
}

.message-view__role {
  padding: 0.05rem 0.45rem;
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--text-h);
  background: var(--code-bg);
}

.message-view__time {
  font-size: 0.72rem;
  color: var(--text);
  font-variant-numeric: tabular-nums;
}

.message-view__parts {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.message-view__text {
  margin: 0;
  color: var(--text-h);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.message-view__text--muted {
  color: var(--text);
}

.message-view__placeholder {
  margin: 0;
  font-size: 0.85rem;
  color: var(--text);
}

.message-view__expand {
  margin-left: 0.5rem;
  padding: 0.1rem 0.55rem;
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-h);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel-bg);
  cursor: pointer;
}

.message-view__expand:hover:not(:disabled) {
  background: var(--code-bg);
}

.message-view__expand:disabled {
  cursor: default;
  opacity: 0.6;
}

/* M2：token 流式 live 区块。 */
.message-view__live {
  border-left: 2px solid var(--warn);
}

.message-view__hint {
  font-size: 0.8rem;
  color: var(--warn);
}

.message-view__live-truncated {
  margin: 0.5rem 0 0;
  font-size: 0.8rem;
  color: var(--warn);
}

/* M3 Wave2 Lane B：token 流断开重连提示（warn 细横幅，仅可见性）。 */
.message-view__stream-reconnect {
  margin: 0;
  padding: 0.35rem 0.5rem;
  font-size: 0.8rem;
  color: var(--warn);
  border: 1px dashed var(--warn);
  border-radius: 6px;
}

/* M2：assistant 展开态 markdown 与 live 区块共用排版。 */
.message-view__md,
.message-view__live-body {
  font-size: 0.9rem;
  line-height: 1.5;
  color: var(--text);
  word-break: break-word;
}

.message-view__md :deep(p),
.message-view__live-body :deep(p) {
  margin: 0 0 0.4rem;
}

.message-view__md :deep(p:last-child),
.message-view__live-body :deep(p:last-child) {
  margin-bottom: 0;
}

.message-view__md :deep(pre),
.message-view__live-body :deep(pre) {
  overflow-x: auto;
  padding: 0.5rem;
  border-radius: 6px;
  background: var(--code-bg);
}

/* Shiki emits both light/dark CSS variables; select the active palette locally. */
.message-view__md :deep(.shiki),
.message-view__live-body :deep(.shiki) {
  color: var(--shiki-light);
  background-color: var(--shiki-light-bg);
}

.message-view__md :deep(.shiki span),
.message-view__live-body :deep(.shiki span) {
  color: var(--shiki-light);
}

@media (prefers-color-scheme: dark) {
  .message-view__md :deep(.shiki),
  .message-view__live-body :deep(.shiki) {
    color: var(--shiki-dark) !important;
    background-color: var(--shiki-dark-bg) !important;
  }

  .message-view__md :deep(.shiki span),
  .message-view__live-body :deep(.shiki span) {
    color: var(--shiki-dark) !important;
  }
}

</style>

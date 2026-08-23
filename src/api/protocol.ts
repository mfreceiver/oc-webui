/**
 * wire 常量层（v4-only）——契约字段名全部隔离于此。
 * 服务端 design-v4 评审微调字段名/机制时，只改本文件。
 * 依据：oc-slimapi 仓库 docs/specs/v4-contract.md（v2/v3 车道已全部移除）。
 */

/** 端点路径（v2/v3 共用同一路径族，无版本段）。 */
export const API_PATHS = {
  versions: '/slimapi/versions',
  health: '/slimapi/health',
  directories: '/slimapi/directories',
  sessions: '/slimapi/sessions',
  sessionsStatus: '/slimapi/sessions/status',
  events: '/slimapi/events',
  agent: '/slimapi/agent',
  command: '/slimapi/command',
  file: '/slimapi/file',
  providers: '/slimapi/config/providers',
  /** q/p 跨目录聚合端点（M2 Wave2-Q，无参数）。 */
  questions: '/slimapi/questions',
  permissions: '/slimapi/permissions',
  /** T6（UX Batch D）actions 全局通道——全局路由，无 directory（§5 directory 消费集之外）。 */
  actions: '/slimapi/actions',
  /** §18 批量会话详情（POST，全局路由无 directory；请求体 {"sids": string[]}）。 */
  sessionsDetails: '/slimapi/sessions/details',
} as const

/** messages 路由前缀 = `/slimapi/messages/{sid}`（router prefix + ""；full = 前缀 + `/full/{mid}`）。 */
export function messagesPath(sid: string): string {
  return `/slimapi/messages/${encodeURIComponent(sid)}`
}

/** 单会话精拉路由（F10 v3 read_groups session_single，B5a-5 digest changed 定向发现用）。 */
export function sessionPath(sid: string): string {
  return `/slimapi/session/${encodeURIComponent(sid)}`
}
/** 子会话路由使用 sessions（复数）前缀，与单会话 session 路由不同。 */
export function sessionChildrenPath(sid: string): string {
  return `/slimapi/sessions/${encodeURIComponent(sid)}/children`
}
/** P6 thin diff 路由（slimapi 4.11.0）：复数 sessions 前缀（同 children）。 */
export function sessionDiffPath(sid: string): string {
  return `/slimapi/sessions/${encodeURIComponent(sid)}/diff`
}
export function messageFullPath(sid: string, mid: string): string {
  return `${messagesPath(sid)}/full/${encodeURIComponent(mid)}`
}

/** slimapi 3.1.0 expand fragment categories (wire remains v3). */
export type ExpandCategory =
  | 'info_summary_diffs'
  | 'part_text'
  | 'part_reasoning'
  | 'part_state_output'
  | 'part_state_error'
  | 'part_state_input_full'
  | 'part_state_metadata_full'
  | 'part_state_attachments'
  | 'part_url'
  | 'part_source'
  | 'part_snapshot'
  | 'compaction_full'

/** Sidecar-owned reference emitted on message.info or an individual part. */
export interface ExpandRef {
  category: ExpandCategory
  messageID: string
  partID?: string
  href: string
}

/**
 * info_summary_diffs 条目（F-018 收紧：命名候选列替代全开放 index signature）。
 * wire 形状为「字段名多候选」投影——路径/状态/文本各有契约允许的等价键
 * （live-probe + 上游 schema，F-001 同源证据）；消费端 DiffTab.toDiffFileEntry
 * 按候选序取值，无可识别路径 → 跳过。未列键运行时仍可能出现，类型层不声明。
 */
export interface FileDiff {
  /** 路径候选（按 DiffTab 取值序）。 */
  path?: string
  file?: string
  filePath?: string
  filename?: string
  /** 状态候选（added/deleted/modified 归一前原值）。 */
  status?: string
  kind?: string
  type?: string
  changeType?: string
  /** diff 文本候选。 */
  diff?: string
  patch?: string
  content?: string
  text?: string
}

export interface InfoSummaryDiffsFragmentData {
  diffs: FileDiff[] | null
}
export interface TextFragmentData {
  text: string | null
}
export interface StateOutputFragmentData {
  output: string | null
}
export interface StateErrorFragmentData {
  error: string | null
}
export interface StateInputFragmentData {
  input: Record<string, unknown> | null
}
export interface StateMetadataFragmentData {
  metadata: Record<string, unknown> | null
}
export interface StateAttachmentsFragmentData {
  attachments: Array<Record<string, unknown>> | null
}
export interface UrlFragmentData {
  url: string | null
}
export interface SourceFragmentData {
  source: Record<string, unknown> | null
}
export interface SnapshotFragmentData {
  snapshot: string | null
}

/** Complete compaction part, with the sidecar-owned expandRefs key removed. */
export interface CompactionFragmentData {
  [key: string]: unknown
}

export interface ExpandFragmentDataMap {
  info_summary_diffs: InfoSummaryDiffsFragmentData
  part_text: TextFragmentData
  part_reasoning: TextFragmentData
  part_state_output: StateOutputFragmentData
  part_state_error: StateErrorFragmentData
  part_state_input_full: StateInputFragmentData
  part_state_metadata_full: StateMetadataFragmentData
  part_state_attachments: StateAttachmentsFragmentData
  part_url: UrlFragmentData
  part_source: SourceFragmentData
  part_snapshot: SnapshotFragmentData
  compaction_full: CompactionFragmentData
}

export interface ExpandMessageFragmentResponse {
  category: 'info_summary_diffs'
  messageID: string
  data: InfoSummaryDiffsFragmentData
}

export type ExpandPartCategory = Exclude<ExpandCategory, 'info_summary_diffs'>

export type ExpandPartFragmentResponse<C extends ExpandPartCategory = ExpandPartCategory> = {
  category: C
  messageID: string
  partID: string
  data: ExpandFragmentDataMap[C]
}

export type ExpandFragmentResponse<C extends ExpandCategory = ExpandCategory> =
  C extends 'info_summary_diffs'
    ? ExpandMessageFragmentResponse
    : C extends ExpandPartCategory
      ? ExpandPartFragmentResponse<C>
      : never

/** GET /slimapi/versions capabilities["3"].expand (slimapi 3.1.0). */
export interface ExpandCapabilities {
  categories: ExpandCategory[]
  fragmentMaxBytes: number
}

export interface VersionCapabilities {
  expand?: ExpandCapabilities
  /** sidecar v4.3.0 §16：细粒度能力声明移入 readiness.satisfied 字符串数组
   *  （如 session.post-actions.v4），不再占用顶层布尔键（V4_CAPABILITY_KEYS 不变）。 */
  readiness?: { ready?: boolean; required?: string[]; satisfied?: string[] }
  [key: string]: unknown
}

/** 请求级版本/directory query（v4 契约 §2 selector：?v=4；§5：?directory= 消费集端点）。 */
export const WIRE_QUERY_KEYS = {
  version: 'v',
  directory: 'directory',
} as const

/* ---------------------------------------------------------------------------
 * B5b-1 v4 全局列表 query/错误码常量（v4-contract §4.1/§4.3；URL 收敛单一构造点）。
 * ------------------------------------------------------------------------- */

/** v4 sessions query 参数名（§4.1 参数矩阵：parent/cursor/archived/search/limit）。 */
export const V4_QUERY = {
  parent: 'parent',
  /** 根会话过滤值（承接 v3 roots=true 语义，工单 §2.2 B5b-1 ①）。 */
  parentNone: 'none',
  cursor: 'cursor',
  archived: 'archived',
} as const

/** v4 sessions 错误码（§4.3 错误族；消费方按 code 分支，工单 §2.2 B5b-1 ③）。 */
export const V4_ERROR_CODES = {
  /** keyset 指纹失配（400；优先于 503）→ 丢 cursor 重拉首页 + 指数退避（R9）。 */
  invalidCursor: 'invalid_cursor',
  /** 辅助数据源不可用（503，附 Retry-After=30）；带 cursor 时 → 清 cursor 取降级页；
   *  §18 批量详情端点同码 503 时**不属于**重试范围（dbaux 不可用非瞬态）。 */
  auxiliaryUnavailable: 'auxiliary_unavailable',
  /** 瞬态转换池满载（503，Retry-After: 2，§18）——唯一客户端自动重试的 503：
   *  withTransformBusyRetry 按 retryAfterSeconds（缺省 2s）+ 指数退避重试。 */
  transformBusy: 'transform_busy',
  /** v4 收 directory（任何形式）→ 400——v4 全局列表绝不携带 directory。 */
  directoryRetired: 'directory_retired_in_v4',
} as const

/** wire=4 整数版本（v4-only 单一事实源：所有 /slimapi HTTP 与 SSE 请求 ?v=4）。 */
export const WIRE_VERSION = 4

/* ---------------------------------------------------------------------------
 * B5a-1 版本协商常量（micro-PR，工单 §1.4/§2.1 B5a-1；单一改动点）：
 * ------------------------------------------------------------------------- */

/** 客户端生产线支持的 wire 主版本为 **[4]**（v4-only 终态，v4-adoption-plan 已清理，见 git history）；
 *  选 4 的启动门闩（协商层一次性校验）：available 含 4 **且**
 *  capabilities["4"].globalSessions === true——不满足即 fail-closed ApiError
 *  （unsupported_version；旧 sidecar 放弃，不降级）。 */
export const CLIENT_SUPPORTED_WIRE: readonly number[] = [4]

/** v4 capabilities["4"] 客户端协商消费的能力键子集（v4-contract §3.1 契约键全集
 *  为**七键**：本数组四键 + messagesSince/fileRaw/tokenFrameSeq——后三键由
 *  since 差分/原始文件读/SSE 帧序号等消费端按需直读，不经协商数组校验；
 *  对齐工单 B5a-1 实现要点①）。
 *  缺键 = 该功能 fail-closed（禁用 + UI 提示，绝不发 v3 请求——[4] 无 v3 通道）。
 *
 *  F-021（2026-08 审计整改）三静态键容忍缺失注释化：4.0.0 旧 sidecar 无这些
 *  键——缺省容忍（false 语义），不视为协商失败。消费现状：
 *  - globalSessions：启动门闩硬键（缺 → unsupported_version fail-closed）；
 *  - sseReplay：F-021 协商层记录 sseReplayEnabled()——false 时 token 流 UI
 *    常显降级提示（无主观关闭分支）；
 *  - auxiliaryFilters / qpImmediateFull：零消费容忍键（历史预留，缺省无害）。 */
export const V4_CAPABILITY_KEYS = [
  'globalSessions',
  'auxiliaryFilters',
  'sseReplay',
  'qpImmediateFull',
] as const

export type V4CapabilityKey = (typeof V4_CAPABILITY_KEYS)[number]

/**
 * v4 `resync.reason` 冻结值域（design-v4-sse-replay.md owner 终裁 + v4-contract §7；
 * sidecar `replay_wire.V4_RESYNC_REASONS` 同源）。消费端（HomeView/useTokenStream）
 * **reason 无关**：任何 resync 帧 → 全量恢复（未知 reason 容忍——服务端契约保证
 * 只发四值，客户端不据此分支，新值加性兼容）。
 */
export const V4_RESYNC_REASONS = [
  'epoch_changed',
  'replay_expired',
  'replay_gap',
  'reconnect_no_replay',
] as const

export type V4ResyncReason = (typeof V4_RESYNC_REASONS)[number]

/** wire 版本 query 参数对（URL 收敛单一构造点）：所有 /slimapi HTTP 与
 *  SSE 请求的 `?v=` 统一经此产出，恒 WIRE_VERSION=4（v4-only）。 */
export function wireVersionParam(wireVersion: number): [string, string] {
  return [WIRE_QUERY_KEYS.version, String(wireVersion)]
}

/** 分页 envelope 字段（v4 契约 §4.1：sessions/messages 页响应 {items,nextCursor,complete}；
 * sessions/status 不 envelope 化——rev4 §4.3 裸 Record，见 endpoints.getSessionStatus）。 */
export const PAGE_ENVELOPE_KEYS = {
  items: 'items',
  nextCursor: 'nextCursor',
  complete: 'complete',
} as const

/** /slimapi/versions 响应字段（v4 契约 §3.1）。 */
export const VERSIONS_FIELDS = {
  current: 'current',
  available: 'available',
  capabilities: 'capabilities',
  sidecarVersion: 'sidecarVersion',
} as const

/** skeleton 投影折叠占位 part id 前缀（skeleton.py: `thin_placeholder_{message_id}`）。 */
export const PLACEHOLDER_PART_PREFIX = 'thin_placeholder_'

/** 控制面 SSE 事件名（v2/v3 帧形不变，契约 §5）。 */
export const SSE_EVENTS = {
  digest: 'session.digest',
  connected: 'server.connected',
  heartbeat: 'server.heartbeat',
  resync: 'resync',
  /** 连接级协商帧（v2/v3 已有：subscriberId/tokens；v4 additive 扩展
   *  capabilities/epoch/seqBase——design-v4-sse-replay §2.2，meta 恒首帧、无 id:）。 */
  meta: 'slimapi.meta',
} as const

/* ---------------------------------------------------------------------------
 * 共享 wire 类型（两 lane 单一事实源；字段名对照 skeleton.py 投影 + v3 契约）。
 * ------------------------------------------------------------------------- */

/** GET /slimapi/versions 响应（v4 契约 §3.1）。 */
export interface VersionsResponse {
  current: number
  available: number[]
  capabilities?: Record<string, VersionCapabilities>
  sidecarVersion?: string
}

/** 统一分页形状（v3 body envelope / v2 响应头归一后的上层视图）。 */
export interface Page<T> {
  items: T[]
  /** 向旧方向翻页游标（v3: body nextCursor；v2: X-Next-Cursor）；null = 无更多页。 */
  nextCursor: string | null
  /** 全量加载完成（v3: body complete；v2: X-Complete）。 */
  complete: boolean
}

/**
 * B5b-1 v4 sessions 统一返回形态：Page 基础上叠加 v4-only 的 degraded 投影
 * （v4-contract §4.1 响应 `{items,nextCursor,complete,degraded?}`）。
 * - v2/v3 路径 degraded 恒 undefined（零语义改动）；
 * - v4 nextCursor 为**真实 keyset 游标**（与 v3 sessions「无前向翻页恒 null」不同）；
 * - degraded 仅在降级页出现、语义上恒真值（§4.1 发布态「degraded?: true」；
 *   §13.1 修订后 envelope degraded 为 required 布尔——类型放宽 `?: boolean`
 *   兼容两种发布形态，消费判据不变 degraded!==true）；
 *   冻结判据（工单 §2.2 B5b-1 ③）：精确 count/空组判定仅 complete===true &&
 *   degraded!==true 后成立。
 */
export interface SessionsPage extends Page<SessionSkeleton> {
  /** v4 降级页标记（200+degraded:true+complete 为 best-effort，禁精确判定；
   *  §13.1 修订后为 required 布尔，合法 false 显式出现——类型 `?: boolean`）。 */
  degraded?: boolean
}

/**
 * §18 批量会话详情响应（POST /slimapi/sessions/details，v4-only）：
 * `{sessions, missing}`——**无 degraded 字段**：端点整体 fail-closed（任一 sid
 * 不可表示 → 整响应 503，服务端显式排除部分降级/partial 混装，客户端无降级分支）。
 * - 请求体 `{"sids": string[]}`，去重后上限 50（服务端 _MAX_BATCH_SIDS），
 *   超限 400 code=too_many_sids；
 * - sessions：SessionSkeletonV4 条目（assertSessionSkeletons 同规校验）；
 * - missing：上游 404 或 dbaux 投影不存在的 sid 集合——「当前不可得」，
 *   不完全等价「已删」（消费端不得仅凭 missing 直接移除会话）。
 */
export interface BatchDetailsResponse {
  sessions: SessionSkeletonV4[]
  missing: string[]
}

/** skeleton_session 投影（SESSION_KEYS + time/summary/revert 白名单，skeleton.py:548-563）。 */
/** T1 tokens 列运行时解析（B3 前置，v4-adoption-plan 已清理，见 git history）：
 *  v4 sessions 条目五平铺列 tokens_{input,output,reasoning,cache_read,cache_write}
 *  的客户端投影。协议语义（v4-contract §4.1）：
 *  - `null` = 显式归零（「已统计、未使用」→ 0，与缺失语义不同）；
 *  - 缺失（undefined）/ 非有限 / 负数 = 该列不可信 → 解析为**列缺失**（不注入该键）
 *    并将条目标记 partial:true（视图层披露数据不完整）。 */
export interface SessionTokenColumns {
  input?: number
  output?: number
  reasoning?: number
  cache_read?: number
  cache_write?: number
}

export interface SessionSkeleton {
  id: string
  /** 工作目录（必填非空——v3 契约 SESSION_KEYS 投影每条目必带 directory；docs/archive/mvp-plan.md §6.1
   *  资源目录绑定不变量的锚点字段，缺失/空 = 畸形响应 fail-closed）。 */
  directory: string
  parentID?: string
  title?: string
  agent?: string
  model?: string
  /**
   * 时间戳子对象：wire v4（GET /slimapi/sessions?v=4 实测）为 epoch 毫秒**数字**
   * （`{"created":1787209705651,"updated":1787233344774,"archived":null}`；
   * 成熟客户端 ocdroid Session.kt:126 `val timeUpdated: Long? = null` 同证）。
   * string（ISO/纯数字串）为上游旧形状的容忍——消费端统一经 utils/time toTs
   * 归一为 ms；非法/缺失由 toTs → null（沉底）处理。
   */
  time?: { created?: string | number; updated?: string | number; archived?: string | number }
  summary?: { additions?: number; deletions?: number; files?: number }
  /** T1：v4 tokens 五列运行时解析投影（无 tokens_* 平铺列时不注入）。 */
  tokenColumns?: SessionTokenColumns
  /** T1：条目级数据不完整（tokens 非法值解析缺失 / wire 条目 partial 透传）。 */
  partial?: boolean
  /** T1：条目级数据源降级（wire 条目 degraded 透传）。 */
  degraded?: boolean
  [key: string]: unknown
}

/**
 * B5b-1 v4 sessions 条目（v4-contract §4.1）：v3 投影**超集**——directory 已含于
 * v3 投影（v4 全局列表按 item.directory 客户端分组的依据）；`project` 对象
 * （`{id,name,worktree}`，join 缺行 → null）为 v4-only 显式字段；其余 v4-only
 * 字段经 SessionSkeleton 的 `[key: string]: unknown` 宽松透传（仓库开放对象风格，
 * 条目级最小校验仍为 id/directory 非空，assertSessionSkeletons 同规）。
 */
export interface SessionSkeletonV4 extends SessionSkeleton {
  /** 所属 project 投影（v4 sessions DB join；缺行/无 project → null）。 */
  project?: { id?: string; name?: string; worktree?: string; [key: string]: unknown } | null
}

/** skeleton_message 投影（{info: 原样, parts: 投影后}；无 renderable part 时 parts 含 thin_placeholder_{mid}）。 */
export interface MessageSkeleton {
  info: { id?: string; role?: string; expandRefs?: ExpandRef[]; [key: string]: unknown }
  parts: MessagePartSkeleton[]
  [key: string]: unknown
}

/**
 * slimapi 4.11.0：getMessages 页（since 差分协议）。全量响应条件携带差分续接键，
 * **形状即语义**（消费端 useMessages 状态机按纯形状判定）：
 * - `removed` 键在（哪怕空数组）= 增量形状（since 请求的差分响应）；
 *   该形状下 `nextCursor` 缺席合法（增量无翻页语义，解析层归一为 null）；
 * - `nextSince` 全量响应恒有（下次差分续接 token）；**差分响应缺席 =
 *   竞争降级信号**——token 已不被服务端认可（如全量快照被并发请求越过），
 *   消费方应弃 token 走全量自愈；
 * - 差分响应返回全量形状（无 removed 键但有 nextSince）= 服务端 reset 的
 *   正常路径（token 跨界，服务端要求全量重建）。
 */
export interface MessagesPage extends Page<MessageSkeleton> {
  removed?: string[]
  nextSince?: string
}

/**
 * slimapi 4.9.0：skeleton files 条目形状（{path, additions?, deletions?, status?}）。
 * patch part 顶层 `files` 与 tool `state.metadata.files` 投影同形，均 cap 10；
 * 超限时附 `filesTotal`（源计数，含畸形条目，≥ 条目数）。wire 版本不变（4,4），
 * EDITS expand 通道（part_state_metadata_full）返回无 cap 完整 files。
 */
export interface PartSkeletonFilesItem {
  path: string
  additions?: number
  deletions?: number
  status?: string
}

/**
 * Projected message part; expandRefs is present only when a field was thinned.
 * slimapi 4.9.0 加性投影：顶层 `files`（对象条目，cap 10）+ 超限 `filesTotal`；
 * tool state 侧 `outputBytes`（output 省略时的 JSON wire 字节数）与
 * `metadata.files`/`metadata.filesTotal` 无显式接口——经索引签名宽松透传，
 * 消费端（PartCards）以 asNumber/asRecord 防御读取。
 */
export interface MessagePartSkeleton {
  id?: string
  expandRefs?: ExpandRef[]
  /** slimapi 4.9.0：patch part 顶层 files 投影（cap 10；4.9.0 前旧形状为 string[]，消费端防御兼容）。 */
  files?: PartSkeletonFilesItem[]
  /** slimapi 4.9.0：files 截断时的源计数（含畸形条目，≥ files.length；未截断缺省）。 */
  filesTotal?: number
  [key: string]: unknown
}

/**
 * 4.12.0 修订六（β 终态收口）：part 级 time 投影的运行时窄化。time 是
 * 仅 /full 携带的键——skeleton 投影结构性不含 part time（缺席不得推断未完成）；
 * 携带终态判据的对账面 = GET /slimapi/messages/{sid}/full/{mid}（verbatim
 * 吸收仅剥 LSP diagnostics，time.end 原样到达）。MessagePartSkeleton 为宽松
 * 索引签名透传，窄化统一收敛于本组函数——调用方不得散落形状判断。
 */

/** /full part 是否携带**非空** time.end（持久化终态判据）。形状防御：time
 * 缺失/非纯对象 → false；end 缺失/null/空串/非 string|number/非有限数 → false。 */
export function partHasFinalEnd(part: MessagePartSkeleton): boolean {
  const time: unknown = part.time
  if (typeof time !== 'object' || time === null || Array.isArray(time)) return false
  const end: unknown = (time as { end?: unknown }).end
  if (typeof end === 'string') return end !== ''
  return typeof end === 'number' && Number.isFinite(end)
}

/** /full（或对账响应）终态 part：partID + REST 终稿文本。text 非字符串
 * （折叠/非文本 part）→ null——消费方保留本地流式文本，仅解除流所有权。 */
export interface FinalizedPart {
  partID: string
  text: string | null
}

/** 消息中带非空 time.end 的终态 part 集（终态收口五步步骤 4 的判据面）。
 * part.id 畸形缺席的条目跳过（不参与流所有权匹配）。 */
export function finalizedPartsOf(message: MessageSkeleton): FinalizedPart[] {
  const finals: FinalizedPart[] = []
  if (!Array.isArray(message.parts)) return finals
  for (const part of message.parts) {
    const id: unknown = part.id
    if (typeof id !== 'string' || id === '') continue
    if (!partHasFinalEnd(part)) continue
    const text: unknown = part.text
    finals.push({ partID: id, text: typeof text === 'string' ? text : null })
  }
  return finals
}

/** GET /slimapi/directories envelope item（v3 契约 V3-004；v4 §5 未退役，帧形不变）。 */
export interface DirectoryEntry {
  directory: string
  title?: string
  /** 目录最近活动时间——epoch ms number（§13.1/INTERFACE_MAP，live-probe
   *  实测同源数字系；F-018 收紧，缺失容忍）。 */
  lastUpdated?: number
  rootSessionCount?: number
  activeRootSessionCount?: number
  archivedRootSessionCount?: number
  archivedOnly?: boolean
}

/** GET /slimapi/file 的闭合目录项投影（LegacyEntry 白名单）。 */
export interface LegacyEntry {
  name: string
  path: string
  absolute: string
  type: 'file' | 'directory'
  ignored: boolean
}

/** GET /slimapi/config/providers 的闭合模型投影；敏感/opaque 字段不得穿透。 */
export interface ProviderModelEntry {
  id: string
  name: string
  /**
   * 上下文/输入/输出 token 上限（providers-projection-v2，sidecar 4.4.0）：
   * 三子键逐子键可选——非负有限整数在场才投影；缺省 = 未知（消费端降级为
   * 只显 token 数）。
   */
  limit?: {
    context?: number
    input?: number
    output?: number
  }
}

/** GET /slimapi/config/providers 的闭合 provider 投影。 */
export interface ProviderEntry {
  id: string
  name: string
  models: ProviderModelEntry[]
}

/** POST /slimapi/session 最小成功响应；其余会话字段保持兼容。 */
export interface CreatedSession {
  id: string
  [key: string]: unknown
}

/** GET /slimapi/agent catalog skeleton（catalog 字段除 name 外保持宽松透传）。 */
export interface AgentEntry {
  name: string
  description?: unknown
  mode?: unknown
  hidden?: unknown
  native?: unknown
  [key: string]: unknown
}

/** GET /slimapi/command catalog skeleton（hints 为 opaque 值，客户端不深校验）。 */
export interface CommandEntry {
  name: string
  description?: unknown
  agent?: unknown
  hints?: unknown
  [key: string]: unknown
}

/** GET /slimapi/sessions/status 条目（上游 busy/idle/retry + sidecar merge turn 字段）。 */
export interface SessionStatusEntry {
  type: 'busy' | 'idle' | 'retry'
  turnIncarnation?: number
  turn?: number
  /** digest 内嵌的 lastError（仅 busy 帧有意义；显式 null = 清除 sticky）。 */
  lastError?: ProviderErrorShape | string
}

/** slimapi v4 §7.6 的安全投影；string 兼容由 lastError 字段联合类型承担。 */
export interface ProviderErrorShape {
  code: string
  provider?: string
  model?: string
  retryAfter?: number
  quotaResetAt?: number | string
  at?: number | string
  message?: string
}

/** session.digest 帧 payload（v4 契约 §7.4 digest 帧载荷；帧形跨版本不变）。 */
export interface DigestPayload {
  sessionID: string
  directory?: string
  messageID?: string
  updatedAt?: number
  turnIncarnation?: number
  turn?: number
  /** sidecar 3.3.0（B1a）加性字段：本帧涉及的 sid 集合，最小语义 = [本帧 sid]
   *  （帧本 sid）。缺省 = 旧 sidecar，消费端走现状兜底（字段可忽略性保障兼容）。 */
  changed?: string[]
  /** v3 权威状态（sidecar 冻结裁决，2026-08-19）：精确 'busy'/'idle' 字符串；
   *  未知字符串 / 缺失 → 旧 sidecar 路径（非权威，走补偿）。 */
  status?: string
  /** 仅当 status 为 'busy' 且 Object.hasOwn(payload,'lastError') 为 true 时
   *  有意义；显式 null → 清除 sticky 错误。缺省 / status!=='busy' → 无语义。 */
  lastError?: ProviderErrorShape | string | null
  /** 本会话归档时间——epoch ms number（§13.1/INTERFACE_MAP；live-probe 实测
   *  time.archived 为 NUMBER|null 同源数字系。F-018 收紧；缺失/未归档容忍）。 */
  archived?: number
  /** 本会话是否已被删除。 */
  deleted?: boolean
  /** slimapi 4.11.0 加性字段：消息列表修订号——进程级单调递增，不跨重启
   *  比较；session-only digest 无此键（缺失 → 消费端走旧语义路径）。 */
  messagesRevision?: number
}

/* ---------------------------------------------------------------------------
 * 写路径类型（M2，契约事实对照 opencode-src v1.18.16 源码）：
 * ------------------------------------------------------------------------- */

/**
 * prompt 请求体（client 侧 PromptPayload = 上游 PromptInput omit sessionID，
 * opencode session/prompt.ts:1499-1521）。**text-only 子集**（非上游完整
 * discriminated union——上游 parts 支持更多 type；MVP UI 只发 text part，
 * 见 rev-3 F3），可选字段照上游名透传。
 */
export interface TextPromptInput {
  /** 必填：消息 parts（MVP 仅 text part；type 字段开放未来 part 类型）。 */
  parts: Array<{ type: 'text'; text: string; [key: string]: unknown }>
  messageID?: string
  model?: { providerID: string; modelID: string; [key: string]: unknown }
  agent?: string
  noReply?: boolean
  format?: string
  system?: string
  variant?: string
  /** 上游 schema 的可选字段全集之外的键按原样透传（防御性开放）。 */
  [key: string]: unknown
}

/** @deprecated 别名已删除（F-013 死代码）：上游完整类型名让位 text-only 子集
 *  （rev-3 F3），一律使用 TextPromptInput。 */

/** prompt_async ack（catch-all/收编路由逐字透传上游动态字段，如 messageID/sequence）。 */
export type PromptAck = Record<string, unknown>

/**
 * /command 请求体（POST /slimapi/session/{sid}/command；对照 ocdroid
 * OpenCodeApi.kt:110-122）：`arguments` 为用户输入的**原始参数文本字符串**
 * （JSON string，非对象/数组——opencode 1.17.11 server 收对象会 400
 * "Expected string, got {}"；空串合法 = 无参数命令），`command` 不带前导
 * '/'；`agent` 可选透传（与 sendPrompt 的 agent 语义一致）。
 */
export interface CommandRequest {
  command: string
  /** 用户输入的原始参数文本（首个空白之后原样保留，不拆分重组）。 */
  arguments: string
  agent?: string
  [key: string]: unknown
}

/**
 * permission 应答值（opencode schema/src/v1/permission.ts:38
 * `Reply = Schema.Literals(["once","always","reject"])` —— 封闭枚举，union 精确等宽）。
 */
export type PermissionReplyValue = 'once' | 'always' | 'reject'

/* ---------------------------------------------------------------------------
 * T6（UX Batch D）actions 全局通道类型（GET/POST /slimapi/actions?v=4——全局路由，
 * 无 directory）。catalog wire 键 camelCase（requireConfirm）；invoke wire 键
 * snake_case（exit_code/duration_ms），解析时宽松映射为 camelCase 投影。
 * ------------------------------------------------------------------------- */

/** GET /slimapi/actions catalog 条目（闭合投影：kind 为消费端无目录上下文的显式 wire 字段）。 */
export interface ActionInfo {
  name: string
  kind: 'exec' | 'query'
  description: string
  requireConfirm: boolean
}

/** GET /slimapi/actions 响应投影：{enabled, actions[]}。 */
export interface ActionCatalog {
  enabled: boolean
  actions: ActionInfo[]
}

/**
 * POST /slimapi/actions/{name} 成功响应投影。wire 响应**不回显 kind**——
 * 由响应形状判别：exec 携带布尔 ok；query 携带 markdown（endpoints 层
 * readActionInvokeResult fail-closed 解析，未知形状抛 ApiError）。
 */
export type ActionInvokeResult =
  | { kind: 'exec'; ok: boolean; exitCode?: number; durationMs?: number }
  | { kind: 'query'; markdown?: string; truncated?: boolean }

/* ---------------------------------------------------------------------------
 * q/p 待办卡片类型（M2 Wave2-Q；对照 opencode v1.18.16 源码复核）：
 * ------------------------------------------------------------------------- */

/** question 选项（schema/src/v1/question.ts:18-21 Option：label 展示文本 + description 说明）。 */
export interface QuestionOption {
  label: string
  description?: string
  [key: string]: unknown
}

/** question 子问题（question.ts:23-33 Info：完整问题 + 短标题 + 选项 + multiple 多选语义）。 */
export interface QuestionInfo {
  question: string
  header?: string
  options: QuestionOption[]
  /** 允许多选（Info 级——每个子问题各自单/多选，非 entry 级）。 */
  multiple?: boolean
  custom?: boolean
  [key: string]: unknown
}

/**
 * `GET /slimapi/questions` envelope item = 上游 QuestionV1.Request 原样 + directory
 * stamp（routes/questions.py:112；Request 见 schema/src/v1/question.ts:35-41：
 * `{id, sessionID, questions: Info[], tool?}`；v2 asked 帧 Request 形状相同
 * schema/src/question.ts:52-57）。questions 必填数组（entry 校验面）。
 */
export interface QuestionEntry {
  id: string
  sessionID: string
  directory: string
  questions: QuestionInfo[]
  tool?: { messageID?: string; callID?: string; [key: string]: unknown }
  [key: string]: unknown
}

/**
 * `GET /slimapi/permissions` envelope item = 上游 PermissionV1.Request 白名单 7 字段
 * （id/sessionID/permission/patterns/metadata/always/tool?，schema/src/v1/permission.ts:29-36）
 * + directory stamp（routes/permissions.py:76-108）。
 */
export interface PermissionEntry {
  id: string
  sessionID: string
  directory: string
  /** 权限类型（如 bash/webfetch）。 */
  permission: string
  patterns: string[]
  metadata: Record<string, unknown>
  always: string[]
  tool?: { messageID?: string; callID?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** q asked 帧 properties：保持可选/宽松，最终仍由消费方做最小集校验。 */
export interface QuestionAskedProperties {
  id?: string
  sessionID?: string
  questions?: Array<{
    question?: string
    header?: string
    options?: Array<{ label?: string; description?: string; [key: string]: unknown }>
    multiple?: boolean
    custom?: boolean
    [key: string]: unknown
  }>
  tool?: { messageID?: string; callID?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** p asked 帧 properties：v2 字段；映射到 PermissionEntry 时 action/resources/save 等归一为 v1 名称。 */
export interface PermissionAskedProperties {
  id?: string
  sessionID?: string
  action?: string
  resources?: string[]
  save?: string[]
  metadata?: Record<string, unknown>
  source?: { type?: string; messageID?: string; callID?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** per-directory isolated 失败条目（questions.py:110-115 / permissions.py:123-127 errors）。 */
export interface QpDirectoryError {
  directory: string
  code: string
  [key: string]: unknown
}

/** q/p 聚合端点共享 envelope（questions.py:110-115 / permissions.py:123-127）。 */
export interface QpEnvelope<T> {
  items: T[]
  /** per-directory 失败（isolated，不中断整体）。 */
  errors: QpDirectoryError[]
  /** null = 全成功（client 可 replace-all）；数组 = partial（仅覆盖所列目录）。 */
  authoritativeDirectories: string[] | null
  discoveryComplete: boolean
  [key: string]: unknown
}

/** `/slimapi/events` 控制流 q/p 帧（IMMEDIATE 直推，hub_types.py:71-76 +
 *  global_hub.py:522-532）：`{directory, type, properties}`，无 SSE event: 字段。 */
export interface QpControlFrame {
  directory?: unknown
  type?: unknown
  properties?: unknown
}

/** B5a-2/B5b-2 单一引用点：q/p 帧与 digest 帧的消费方统一经 protocol 层引用
 *  SSE 帧类型（sse/parse.ts SseFrame——event 缺省 'message'，data 为完整未截断载荷）。 */
export type { SseFrame } from '../sse/parse'

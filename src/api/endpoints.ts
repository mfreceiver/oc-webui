/**
 * 只读端点层（v4-only）——真实现。
 *
 * 模式判定 detectApiMode()（启动一次，模块级缓存；失败不缓存，可重试）：
 * 裸 GET /slimapi/versions，**无任何头**（契约 §2/§3：该端点无条件豁免选择器
 * 与版本门禁——否则鸡生蛋）：
 * - 200 + 形状严格校验（rev4 §3：current 整数、available 唯一升序 number 整数数组；
 *   '4' 字符串/4.5/null/重复/乱序一律 reject）后 available 含 4 **且**
 *   capabilities["4"].globalSessions===true → wire=4（ModeInfo 携带完整 versions 体）
 * - 门闩不满足（无 4 / 缺 globalSessions 能力键）→ unsupported_version
 *   fail-closed ApiError（旧 sidecar 放弃，不降级 v2/v3）
 * - 404 / 400 / 其余（网络错/5xx/其它 4xx/畸形 200）→ reject fail-closed
 *
 * v4 请求形态（契约 §1/§5）：query ?v=4 + ?directory=（消费集端点），头仅
 * X-Client-Name/X-Client-Version——走内部裸 fetch 拼装（client.ts 的
 * apiRequest/apiGet 请求面已随 F-017 死代码删除，归因头语义由本层承担）。
 *
 * envelope 形状按契约 rev4 §4 [冻结]：
 * - messages：{items, nextCursor}——nextCursor 须显式 string|null（缺失/空串/其它
 *   类型 → reject）；complete 仅类型检查（出现须为布尔），值不采用，
 *   complete ≡ nextCursor===null（推导为准）
 * - sessions（v4 全局）：{items, nextCursor, complete, degraded?}——nextCursor 须
 *   显式 string|null（真实 keyset 游标）、complete 显式布尔、degraded 出现须为布尔
 *   （false=正常未降级，true 才标记降级页——sidecar 4.2.0 实测语义）
 * - sessions/status：**不 envelope 化**（裸 Record）；逐条目
 *   type ∈ {busy,idle,retry} 强校验（F3）
 * - directories：{items, discoveryComplete}（冻结契约，非 envelope 端点）
 *
 * ETag 条件请求：getSessions / getSessionStatus / getMessages 经 modeGet 条件通道带
 * If-None-Match；缓存的是「版本归一 + envelope 校验之后」的规范化结果（见
 * etagCache.ts）。不手工设置 Accept-Encoding（浏览器/运行时自管）。
 */
import type {
  ActionCatalog,
  ActionInfo,
  ActionInvokeResult,
  AgentEntry,
  BatchDetailsResponse,
  CommandEntry,
  CreatedSession,
  DirectoryEntry,
  LegacyEntry,
  CommandRequest,
  MessageSkeleton,
  MessagesPage,
  PermissionEntry,
  PermissionReplyValue,
  PromptAck,
  ProviderEntry,
  ProviderModelEntry,
  QpEnvelope,
  QuestionEntry,
  SessionSkeleton,
  SessionStatusEntry,
  SessionTokenColumns,
  SessionsPage,
  FileDiff,
  TextPromptInput,
  VersionsResponse,
  VersionCapabilities,
  V4CapabilityKey,
  ExpandCategory,
  ExpandFragmentResponse,
} from './protocol'
import {
  API_PATHS,
  PAGE_ENVELOPE_KEYS,
  WIRE_QUERY_KEYS,
  V4_ERROR_CODES,
  V4_QUERY,
  CLIENT_SUPPORTED_WIRE,
  WIRE_VERSION,
  VERSIONS_FIELDS,
  messageFullPath,
  messagesPath,
  sessionChildrenPath,
  sessionDiffPath,
  sessionPath,
  wireVersionParam,
} from './protocol'
import {
  ApiError,
  NETWORK_ERROR_CODE,
  apiErrorFromResponse,
  isRecord,
} from './client'
import { clientIdentityHeaders } from './clientIdentity'
import {
  cacheKey,
  invalidate,
  lookup,
  peekGeneration,
  peekGlobalGeneration,
  store,
  type EtagSnapshot,
} from './etagCache'
import { optInFeature } from './readiness'

/** 客户端侧 fail-closed 错误码：2xx 但响应体不符合契约形状。 */
const MALFORMED_RESPONSE_CODE = 'malformed_response'

/** 启动协商结果（v4-only）。裸 GET /slimapi/versions，无任何头/query。 */
export interface ModeInfo {
  /** 请求级统一 wire 版本；所有 HTTP/SSE 端点必须跟随此值（v4-only 恒 4）。 */
  selectedWireVersion: number
  /** 携带完整 versions 响应（capabilities 供 feature-detection）。 */
  versions?: VersionsResponse
}

/** 选择客户端与 sidecar 可用 wire 版本的最高交集；无交集时返回 null。 */
export function selectWireVersion(
  clientSupported: readonly number[],
  available: readonly number[],
): number | null {
  const availableSet = new Set(available)
  let selected: number | null = null
  for (const version of clientSupported) {
    if (availableSet.has(version) && (selected === null || version > selected)) {
      selected = version
    }
  }
  return selected
}

/** v4 capability 只在请求已统一选中 v4 时生效；缺键/非 true 均 fail-closed。 */
export function v4FeatureEnabled(
  selectedWireVersion: number,
  capabilities: Record<string, VersionCapabilities> | undefined,
  key: V4CapabilityKey,
): boolean {
  if (selectedWireVersion !== 4) return false
  return capabilities?.['4']?.[key] === true
}

/** 模块级缓存：一次页面加载只判一次；失败不缓存（下次调用可重试）。 */
let modePromise: Promise<ModeInfo> | undefined

/** 已成功落地的协商快照（detectApiMode 成功后可同步读取；B5b-1 consumer 只跟随）。 */
let cachedMode: ModeInfo | null = null

export function detectApiMode(): Promise<ModeInfo> {
  if (!modePromise) {
    modePromise = probeApiMode().then(
      (info) => {
        cachedMode = info
        return info
      },
      (error: unknown) => {
        modePromise = undefined
        throw error
      },
    )
  }
  return modePromise
}

// F-029 死代码删除（2026-08 审计整改）：导出 getCachedMode() 已移除（零外部
// 消费）；其唯一用途——sessionPostActionsEnabled 默认参数——改直读模块级
// cachedMode（调用时求值，语义不变）。

/**
 * F-007/F-008：协商快照只读访问（getCachedMode 死导出的合法继任者——供
 * readiness.ts 分类器与 expand 消费点取 mode；不暴露写面）。
 */
export function snapshotMode(): ModeInfo | null {
  return cachedMode
}

/**
 * F-021：sseReplay 静态能力键的协商层记录（capabilities["4"].sseReplay===true
 * 且已选 wire=4；三静态键容忍缺失——4.0.0 无键场景 false）。false = 服务端
 * 不支持 token 流重放：断线重连期间增量不可续传（Last-Event-ID 无效），恢复
 * 只能靠权威重拉。消费方（ChatView → ChatMessageList）据此出用户可见降级
 * 提示。无主观关闭分支：唯一关闭途径是能力探测结果本身（前提失效反证——
 * 服务端补齐 sseReplay 键即自动恢复）。
 */
export function sseReplayEnabled(): boolean {
  const mode = cachedMode
  return mode !== null && v4FeatureEnabled(mode.selectedWireVersion, mode.versions?.capabilities, 'sseReplay')
}

/** sidecar v4.3.0 契约 §16 readiness 能力串：session 写操作 POST 等效路由族。 */
const SESSION_POST_ACTIONS_V4 = 'session.post-actions.v4'

/**
 * session 写操作 POST 等效路由门控（sidecar v4.3.0 契约 §16 POST 族）：
 * C-032 opt-in（F-007）——localV4RevisionEnabled && (4 in available) &&
 * 'session.post-actions.v4' ∈ capabilities["4"].readiness.satisfied，经
 * classifyReadiness 七矛盾分类（C-033）：命中任一 → warn 上报 + 恒 false
 * （修订面 fail-close，调用方回原 PATCH/DELETE modeWrite 4.0.0 通道）。
 * fail-closed：旧 sidecar 4.2 / 无 readiness / satisfied 缺该项 / 未协商
 * （cachedMode=null）一律 false。
 */
export function sessionPostActionsEnabled(mode: ModeInfo | null = cachedMode): boolean {
  if (mode?.selectedWireVersion !== 4) return false
  return optInFeature(mode, SESSION_POST_ACTIONS_V4).enabled
}

async function probeApiMode(): Promise<ModeInfo> {
  const response = await bareFetch(API_PATHS.versions)
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const body = await readJsonBody(response, 'versions')
  if (!isRecord(body)) {
    throw malformed('versions 响应非对象')
  }
  // rev4 §3 严格校验（rev-gpt F1）：current 整数；available 为唯一升序 number
  // 整数数组——'4' 字符串 / 4.5 / null / 重复 / 乱序一律畸形，禁止 Number()
  // 宽容转换（畸形 200 不得误判可用）。
  const current = body[VERSIONS_FIELDS.current]
  if (typeof current !== 'number' || !Number.isInteger(current)) {
    throw malformed('versions.current 缺失或非整数')
  }
  const available = body[VERSIONS_FIELDS.available]
  if (
    !Array.isArray(available) ||
    !available.every((v) => typeof v === 'number' && Number.isInteger(v))
  ) {
    throw malformed('versions.available 缺失或非整数数组')
  }
  for (let i = 1; i < available.length; i += 1) {
    if (!(available[i - 1] < available[i])) {
      throw malformed('versions.available 非唯一升序')
    }
  }
  // rev4 §3 不变量（rev-sgpt F3）：current ∈ available——空 available 或
  // {current:3,available:[4]} 一律畸形。
  if (!available.includes(current)) {
    throw malformed('versions.current 不在 available 中（违反 current ∈ available 不变量）')
  }
  // v4-only 协商门闩：available 含 4 且 capabilities["4"].globalSessions===true →
  // wire=4；否则 fail-closed（旧 sidecar 放弃，无 v2/v3 降级线）。
  const capabilities = isRecord(body[VERSIONS_FIELDS.capabilities])
    ? (body[VERSIONS_FIELDS.capabilities] as Record<string, VersionCapabilities>)
    : undefined
  const selectedWireVersion = selectWireVersion(CLIENT_SUPPORTED_WIRE, available)
  if (selectedWireVersion === null || !v4FeatureEnabled(4, capabilities, 'globalSessions')) {
    throw new ApiError({
      code: 'unsupported_version',
      message: 'sidecar 不支持 wire=4（需 ≥4.0 且 globalSessions 就绪），无法连接',
      httpStatus: response.status,
      fields: { available, clientSupported: [...CLIENT_SUPPORTED_WIRE] },
    })
  }
  return {
    selectedWireVersion,
    versions: body as unknown as VersionsResponse,
  }
}

/* ---------------------------------------------------------------------------
 * v4 GET 通道（业务 query 参数 + ?v=4 + ?directory=，头仅 X-Client-*）
 * ------------------------------------------------------------------------- */

interface ModeGetRequest {
  path: string
  /** 业务 query（模式无关的参数名，如 parent/cursor/search/limit/before）。 */
  query?: Array<[string, string]>
  /** 工作目录：?directory= query（契约 §5 消费集端点）。 */
  directory?: string
}

/** 条件 GET 结果（Task 1）：response + 该次 lookup 捕获的 matched 快照 + CAS 基准代次。 */
interface ModeGetResult {
  response: Response
  matched: EtagSnapshot<unknown> | null
  /** lookup 时捕获的代次：200 落盘 store 时用作 CAS 守卫，拒绝乱序迟到写。 */
  capturedGeneration: number
  /** lookup 时捕获的全局代次（epoch）：store 双 CAS 第二锁——epoch 切换前的在途请求不能回填。 */
  capturedGlobalGeneration: number
}

/** 发 GET（可选 If-None-Match 标准头）：?v=4 + ?directory= + X-Client-* 归因头。
 *  键序按 §14 canonical：v 第一、directory 第二、业务参数其后（F-022 对齐，
 *  无功能影响——服务端查询参数解析与顺序无关）。 */
async function issueModeGet(req: ModeGetRequest, inm?: string): Promise<Response> {
  const params: Array<[string, string]> = [wireVersionParam(WIRE_VERSION)]
  if (req.directory) {
    params.push([WIRE_QUERY_KEYS.directory, req.directory])
  }
  params.push(...(req.query ?? []))
  const headers: Record<string, string> = {
    ...clientIdentityHeaders(),
  }
  if (inm !== undefined) {
    headers['If-None-Match'] = inm
  }
  return await bareFetch(req.path + toQueryString(params), headers)
}

/**
 * 发 GET。不带 etagKey → 原有语义（非 2xx 一律 ApiError），返回裸 Response。
 * 带 etagKey → 条件通道（Task 1）：lookup 命中注入 If-None-Match；304 不抛错，
 * 返回该次 lookup 捕获的 matched 快照（不得二次按 key 查——防淘汰竞态配错 body）；
 * 304 且无 matched（缓存被淘汰/失效的竞态）→ 无 INM 防御重发一次，仍 304 走
 * 通用 !ok 语义抛 ApiError。
 */
async function modeGet(req: ModeGetRequest): Promise<Response>
async function modeGet(req: ModeGetRequest & { etagKey: string }): Promise<ModeGetResult>
async function modeGet(
  req: ModeGetRequest & { etagKey?: string },
): Promise<Response | ModeGetResult> {
  if (req.etagKey === undefined) {
    const response = await issueModeGet(req)
    if (!response.ok) {
      throw await apiErrorFromResponse(response)
    }
    return response
  }
  const key = req.etagKey
  const matched = lookup<unknown>(key)
  const capturedGeneration = matched !== null ? matched.generation : peekGeneration(key)
  const capturedGlobalGeneration = matched !== null ? matched.globalGeneration : peekGlobalGeneration()
  let response = await issueModeGet(req, matched !== null ? matched.etag : undefined)
  if (response.status === 304) {
    if (matched !== null) {
      return { response, matched, capturedGeneration, capturedGlobalGeneration }
    }
    response = await issueModeGet(req)
    if (!response.ok) {
      throw await apiErrorFromResponse(response)
    }
    // 防御重发成功：重新捕获双 CAS 基准（重发期间可能发生写入/epoch 切换）。
    return {
      response,
      matched: null,
      capturedGeneration: peekGeneration(key),
      capturedGlobalGeneration: peekGlobalGeneration(),
    }
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return { response, matched, capturedGeneration, capturedGlobalGeneration }
}

/* ---------------------------------------------------------------------------
 * Task 1：ETag 条件请求辅助（缓存语义见 etagCache.ts）
 * ------------------------------------------------------------------------- */

/** 计算缓存 key 时的 wire 隔离维度：恒追加 ?v=4（与请求 URL 同源）。 */
function withWireParam(query: ReadonlyArray<[string, string]>): Array<[string, string]> {
  return [...query, wireVersionParam(WIRE_VERSION)]
}

/** 304 分支读取快照 body；matched 缺失（modeGet 契约外的不可达态）→ fail-closed。 */
function etagSnapshotBody<T>(matched: EtagSnapshot<unknown> | null, what: string): T {
  if (matched === null) {
    throw malformed(`${what} 304 无缓存快照（modeGet 契约破坏，不可达防御）`)
  }
  return matched.body as T
}

/**
 * 归一化结果的落盘时机（版本归一 + envelope 校验之后）：
 * 200 且 ETag 头非空 → store（CAS 守卫，乱序旧写被 etagCache 丢弃）；
 * 200 无 ETag → invalidate（必须清旧 entry，防旧 etag 继续 304）。
 */
function cacheEtagResult(
  etagKey: string,
  response: Response,
  normalized: unknown,
  capturedGeneration: number,
  capturedGlobalGeneration: number,
): void {
  const etag = response.headers.get('ETag')
  if (etag !== null && etag !== '') {
    store(etagKey, etag, normalized, capturedGeneration, capturedGlobalGeneration)
  } else {
    invalidate(etagKey)
  }
}

/** 裸 fetch：可选头，网络错误映射为 ApiError network_error（与 client.ts 同款语义）。 */
async function bareFetch(url: string, headers?: Record<string, string>): Promise<Response> {
  try {
    return await fetch(url, { method: 'GET', headers })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause
    }
    const detail = cause instanceof Error ? `：${cause.message}` : ''
    throw new ApiError({
      code: NETWORK_ERROR_CODE,
      message: `网络请求失败 ${url}${detail}`,
      httpStatus: 0,
    })
  }
}

function toQueryString(params: Array<[string, string]>): string {
  if (params.length === 0) return ''
  const search = new URLSearchParams()
  for (const [name, value] of params) {
    search.append(name, value)
  }
  return `?${search.toString()}`
}

/* ---------------------------------------------------------------------------
 * 端点实现
 * ------------------------------------------------------------------------- */

/** 目录切换器数据（envelope {items, discoveryComplete}，非分页端点）。 */
export async function getDirectories(): Promise<DirectoryEntry[]> {
  const response = await modeGet({ path: API_PATHS.directories })
  const body = await readJsonBody(response, 'directories')
  // items 为冻结字段（非 envelope 端点），字面量不借 PAGE_ENVELOPE_KEYS。
  if (!isRecord(body) || !Array.isArray(body['items'])) {
    throw malformed('directories 响应缺 items 数组')
  }
  const items = body['items'] as unknown[]
  assertDirectoryEntries(items)
  return items as DirectoryEntry[]
}

/** catalog 数组端点：agent/command 均返回裸 JSON 数组。 */
export async function getAgents(directory?: string): Promise<AgentEntry[]> {
  const response = await modeGet({ path: API_PATHS.agent, directory })
  const body = await readJsonBody(response, 'agent')
  assertCatalogEntries(body, 'agent')
  return body as AgentEntry[]
}

export async function getCommands(directory?: string): Promise<CommandEntry[]> {
  const response = await modeGet({ path: API_PATHS.command, directory })
  const body = await readJsonBody(response, 'command')
  assertCatalogEntries(body, 'command')
  return body as CommandEntry[]
}

/** 目录浏览：/slimapi/file（§5 消费集端点）；返回闭合 LegacyEntry 投影。 */
export async function listDir(path: string, directory: string): Promise<LegacyEntry[]> {
  if (path === '') throw new TypeError('listDir: path 不得为空')
  if (directory === '') throw new TypeError('listDir: directory 不得为空')
  const response = await modeGet({
    path: API_PATHS.file,
    query: [['path', path]],
    directory,
  })
  return projectLegacyEntries(await readJsonBody(response, 'file list'))
}

/** Provider catalog 安全边界：只构造 UI 所需闭合 DTO，原始响应不离开本函数。 */
export async function getProviders(directory: string): Promise<ProviderEntry[]> {
  if (directory === '') throw new TypeError('getProviders: directory 不得为空')
  let response: Response
  try {
    response = await modeGet({ path: API_PATHS.providers, directory })
  } catch (error) {
    // Provider 错误体也可能带 key/env/options；不允许其 message/fields 穿透到 UI 或日志。
    if (error instanceof ApiError && error.httpStatus > 0) {
      throw new ApiError({
        code: error.code,
        message: `${error.code} (HTTP ${error.httpStatus})`,
        httpStatus: error.httpStatus,
        retryAfterSeconds: error.retryAfterSeconds,
      })
    }
    throw error
  }
  return projectProviders(await readJsonBody(response, 'providers'))
}

/** 子会话列表：thin 路径 /slimapi/sessions/{sid}/children。
 *  P2 thin ETag：接入 modeGet 条件通道——If-None-Match → 304 → 回放缓存
 *  （与 getSessions/getSessionStatus 同型）；key = path + ?v=4 + directory
 *  （cacheKey 第三参，目录作用域隔离：不同 directory 的缓存互不命中）。 */
export async function getChildren(sid: string, directory: string): Promise<SessionSkeleton[]> {
  if (sid === '') throw new TypeError('getChildren: sid 不得为空')
  if (directory === '') throw new TypeError('getChildren: directory 不得为空')
  const path = sessionChildrenPath(sid)
  const etagKey = cacheKey(path, withWireParam([]), directory)
  const got = await modeGet({ path, directory, etagKey })
  if (got.response.status === 304) {
    return etagSnapshotBody<SessionSkeleton[]>(got.matched, 'session children')
  }
  const body = await readJsonBody(got.response, 'session children')
  if (!Array.isArray(body)) throw malformed('session children 响应非裸数组')
  assertSessionSkeletons(body, 'session children')
  const skeletons = body as SessionSkeleton[]
  cacheEtagResult(etagKey, got.response, skeletons, got.capturedGeneration, got.capturedGlobalGeneration)
  return skeletons
}

/** 逐文件 diff（P6 thin 路由，slimapi 4.11.0）：GET /slimapi/sessions/{sid}/diff。
 *  裸 JSON 数组（FileDiff 近恒等投影：file/patch/additions/deletions/status——
 *  大 patch 串保留，gzip 是节流杠杆）。messageID 可选、verbatim 转发上游：
 *  缺省/未知/非 user 角色 → 200 []（空结果是正常体，非错误）——调用方
 *  （DiffTab）恒传扫描到的 mid 以对齐原 info_summary_diffs expand 语义。
 *  ETag 接入同 getChildren（thin 三路由之一）：If-None-Match → 304 回放缓存；
 *  key 含 directory + messageID（消息作用域——同会话不同消息的 diff 互不串）。
 *  消费频率依据（批次⑥ C）：DiffTab 以 :key=sessionId 挂载 + tab 切换即卸载
 *  重挂 → 每次打开 diff 视图/切会话都重拉（expand 通道不进 expandCache），
 *  而 diff 内容不可变 → 304 收益实存。 */
export async function getDiff(
  sid: string,
  messageID: string,
  directory: string,
): Promise<FileDiff[]> {
  if (sid === '') throw new TypeError('getDiff: sid 不得为空')
  if (messageID === '') throw new TypeError('getDiff: messageID 不得为空')
  if (directory === '') throw new TypeError('getDiff: directory 不得为空')
  const path = sessionDiffPath(sid)
  const query: [string, string][] = [['messageID', messageID]]
  const etagKey = cacheKey(path, withWireParam(query), directory)
  const got = await modeGet({ path, query, directory, etagKey })
  if (got.response.status === 304) {
    return etagSnapshotBody<FileDiff[]>(got.matched, 'session diff')
  }
  const body = await readJsonBody(got.response, 'session diff')
  if (!Array.isArray(body)) throw malformed('session diff 响应非裸数组')
  for (const item of body) {
    if (!isRecord(item) || Array.isArray(item)) throw malformed('session diff 含非对象元素')
  }
  const diffs = body as FileDiff[]
  cacheEtagResult(etagKey, got.response, diffs, got.capturedGeneration, got.capturedGlobalGeneration)
  return diffs
}

/** 会话列表查询（v4 §4.1 全局列表参数矩阵）。 */
export interface SessionsQuery {
  search?: string
  /** B5b-1 v4（§4.1）：parent 过滤——'none' = 仅根会话（承接 v3 roots=true 语义）。 */
  parent?: 'all' | 'none' | 'only'
  /** B5b-1 v4（§4.1）：keyset 翻页游标（上一页 nextCursor；真实前向游标）。 */
  cursor?: string
  /** B5b-1 v4（§4.1）：archived 三态（缺省 omit）。 */
  archived?: 'omit' | 'only' | 'all'
  limit?: number
}

/** v4 全局列表 limit 域（§4.1：1..500；缺省取 500——工单 B5b-1 ①）。 */
const V4_SESSIONS_LIMIT_MAX = 500

export async function getSessions(q: SessionsQuery): Promise<SessionsPage> {
  // v4 全局列表唯一形态：**绝不携带 directory**（v4 收 directory → 400
  // directory_retired_in_v4），也不发 roots/start——query 白名单从零构造。
  // globalSessions 门闩由 detectApiMode 协商层保证（不满足即 fail-closed；
  // 此处触发协商即第二道防线——启动链之外的直接调用同样被拦）。
  await detectApiMode()
  const query: Array<[string, string]> = []
  if (q.parent !== undefined) {
    query.push([V4_QUERY.parent, q.parent])
  }
  if (typeof q.cursor === 'string' && q.cursor !== '') {
    query.push([V4_QUERY.cursor, q.cursor])
  }
  if (typeof q.search === 'string' && q.search !== '') {
    query.push(['search', q.search])
  }
  if (q.archived !== undefined) {
    query.push([V4_QUERY.archived, q.archived])
  }
  const rawLimit =
    typeof q.limit === 'number' && Number.isFinite(q.limit) ? Math.trunc(q.limit) : V4_SESSIONS_LIMIT_MAX
  const limit = Math.min(Math.max(rawLimit, 1), V4_SESSIONS_LIMIT_MAX)
  query.push(['limit', String(limit)])
  const etagKey = cacheKey(API_PATHS.sessions, withWireParam(query))
  const got = await modeGet({ path: API_PATHS.sessions, query, etagKey })
  if (got.response.status === 304) {
    return etagSnapshotBody<SessionsPage>(got.matched, 'sessions（v4）')
  }
  const body = await readJsonBody(got.response, 'sessions（v4）')
  // fail-closed 校验（§4.1，仓库同款风格）：items 数组（assertSessionSkeletons
  // 同规）+ nextCursor 显式 string|null（真实 keyset 游标）+ complete 显式
  // boolean + degraded 出现须为布尔。400 invalid_cursor / 503
  // auxiliary_unavailable 经 modeGet 内 apiErrorFromResponse 抛 ApiError。
  if (!isRecord(body) || !Array.isArray(body[PAGE_ENVELOPE_KEYS.items])) {
    throw malformed('sessions（v4）响应缺 items 数组')
  }
  const items = body[PAGE_ENVELOPE_KEYS.items] as unknown[]
  assertSessionSkeletons(items, 'sessions（v4）')
  const skeletons = items as SessionSkeleton[]
  for (const item of skeletons) applyV4TokenColumns(item)
  const nextCursor = requireV3Cursor(body[PAGE_ENVELOPE_KEYS.nextCursor], 'sessions（v4）nextCursor')
  const complete = body[PAGE_ENVELOPE_KEYS.complete]
  if (typeof complete !== 'boolean') {
    throw malformed('sessions（v4）complete 缺失或非布尔')
  }
  const degraded = body['degraded']
  // sidecar 4.2.0 实测：global 查询（parent=none）显式返回 degraded:false
  // （未降级=字段存在且为 false）。校验收敛为类型检查——出现须为布尔，
  // false 即正常未降级；仅 true 时进 SessionsPage.degraded 标记。
  if (degraded !== undefined && typeof degraded !== 'boolean') {
    throw malformed('sessions（v4）degraded 非布尔')
  }
  const page: SessionsPage = {
    items: skeletons,
    nextCursor,
    complete,
  }
  if (degraded === true) page.degraded = true
  cacheEtagResult(etagKey, got.response, page, got.capturedGeneration, got.capturedGlobalGeneration)
  return page
}

/**
 * 单会话 skeleton 精拉（B5a-5 digest changed 定向发现消费）：
 * `GET /slimapi/session/{sid}?v=4&directory=`（F10 read_groups session_single，
 * skeleton_session 投影）。200 逐条校验 id/directory 非空（directory 供 B5a-5
 * 移组判定——assertSessionSkeletons 同规 fail-closed）；tokens_* 五平铺列经
 * applyV4TokenColumns 归一化为 tokenColumns（与 getSessions 列表投影同形——
 * changed 定向刷新替换列表条目时 token 列不缺失）；404/4xx/5xx 由
 * apiErrorFromResponse 抛 ApiError（调用方按 404→remove / 其余→隔离失败语义处理）。
 */
export async function getSessionSkeleton(
  sid: string,
  opts: { directory?: string } = {},
): Promise<SessionSkeleton> {
  const response = await modeGet({ path: sessionPath(sid), directory: opts.directory })
  const body = await readJsonBody(response, 'session single')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('session single 响应非对象')
  }
  assertSessionSkeletons([body], 'session single')
  const skeleton = body as SessionSkeleton
  applyV4TokenColumns(skeleton)
  return skeleton
}

/* ---------------------------------------------------------------------------
 * §18 批量会话详情（POST /slimapi/sessions/details，v4-only 全局路由）。
 * -------------------------------------------------------------------------
 */

/** §18 单批 sids 去重后上限（服务端 _MAX_BATCH_SIDS 同值；超限本地拒绝不打网）。 */
const MAX_BATCH_SIDS = 50

/** transform_busy 缺省退避秒数（服务端 Retry-After: 2；错误未携带时的兜底）。 */
const TRANSFORM_BUSY_DEFAULT_RETRY_SECONDS = 2

/**
 * §18 共享重试辅助：ApiError code=transform_busy（503 瞬态转换池满载）时按
 * retryAfterSeconds（缺省 2s）+ 指数退避（2s→4s，setTimeout 异步——fake timers
 * 可测）重试，重试耗尽抛最后一个错误；其他错误（含 503 auxiliary_unavailable
 * ——dbaux 不可用非瞬态，Retry-After: 30）直接抛。
 */
export async function withTransformBusyRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn()
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.code !== V4_ERROR_CODES.transformBusy ||
        attempt >= maxRetries
      ) {
        throw error
      }
      const base = error.retryAfterSeconds ?? TRANSFORM_BUSY_DEFAULT_RETRY_SECONDS
      await new Promise<void>((resolve) => setTimeout(resolve, base * 2 ** attempt * 1000))
    }
  }
}

/**
 * §18 批量会话详情：POST /slimapi/sessions/details?v=4，body `{"sids": string[]}`。
 * 全局路由无 directory——禁止复用 modePost（§6.1 空目录守卫不适用），对照
 * invokeAction 走 writeFetch 直连 + 显式 !response.ok 检查。单批语义：sids
 * 去重后 >50（MAX_BATCH_SIDS）本地抛 ApiError too_many_sids（不打网，与
 * 服务端 400 同 code）。响应整体 fail-closed 解析（无 degraded——任一 sid
 * 不可表示时服务端整响应 503，无部分降级混装）：sessions 数组过
 * assertSessionSkeletons 同规校验 + applyV4TokenColumns（与列表投影同形），
 * missing 必须为 string[]（上游 404 / dbaux 投影不存在——「当前不可得」，
 * 不完全等价「已删」），畸形 200 抛 malformed_response。解析后执行严格分区
 * 校验（fail-closed）：sessions/missing 须恰好分割请求集合——成员 ∈ 请求集、
 * 互斥、各自唯一、并集全覆盖；顶层 truthy degraded 拒绝（§18 无此字段，
 * 条目级 skeleton.degraded 是合法 per-item 语义，只拒顶层）。503 transform_busy
 * 内置 withTransformBusyRetry 自动重试（auxiliary_unavailable 不重试）。
 */
export async function postSessionDetails(
  sids: string[],
  opts: { signal?: AbortSignal } = {},
): Promise<BatchDetailsResponse> {
  const unique = [...new Set(sids)]
  if (unique.length > MAX_BATCH_SIDS) {
    throw new ApiError({
      code: 'too_many_sids',
      message: `批量会话详情 sids 去重后 ${unique.length} 个，超单批上限 ${MAX_BATCH_SIDS}`,
      httpStatus: 0,
    })
  }
  return await withTransformBusyRetry(async () => {
    const params = new URLSearchParams()
    params.set(...wireVersionParam(WIRE_VERSION))
    const response = await writeFetch(
      `${API_PATHS.sessionsDetails}?${params.toString()}`,
      'POST',
      {
        ...clientIdentityHeaders(),
        'Content-Type': 'application/json',
      },
      { sids: unique },
      opts.signal,
    )
    // writeFetch 不查 response.ok——此处必须显式检查（invokeAction 同款流程）。
    if (!response.ok) {
      throw await apiErrorFromResponse(response)
    }
    const body = await readJsonBody(response, 'sessions/details')
    if (!isRecord(body) || Array.isArray(body)) {
      throw malformed('sessions/details 响应非对象')
    }
    // §18 响应无 degraded 字段（整批 fail-closed，无部分降级混装）——顶层出现
    // truthy degraded 即契约外形状，拒绝。区分：sessions 条目内 skeleton 自身的
    // degraded 是合法 per-item 语义，不在此列，只拒顶层。
    if (body['degraded']) {
      throw malformed('sessions/details 顶层出现契约外 degraded 字段（§18 无部分降级混装）')
    }
    if (!Array.isArray(body['sessions'])) {
      throw malformed('sessions/details 响应缺 sessions 数组')
    }
    const sessions = body['sessions'] as unknown[]
    assertSessionSkeletons(sessions, 'sessions/details')
    const skeletons = sessions as BatchDetailsResponse['sessions']
    const missing = body['missing']
    if (!Array.isArray(missing) || !missing.every((sid) => typeof sid === 'string')) {
      throw malformed('sessions/details missing 缺失或非 string[]')
    }
    // 严格分区校验：sessions/missing 必须恰好分割去重后的请求集合——遗漏会让
    // 消费方停止兜底刷新（旧缓存无限保留），越界会凭空插入会话，同 sid 双现
    // 会被先 upsert 后 remove 乱序消费，一律 malformed_response。
    const requested = new Set(unique)
    const sessionSids = new Set<string>()
    for (const item of skeletons) {
      if (!requested.has(item.id)) {
        throw malformed(`sessions/details sessions 含未请求的 sid（越界插入）: ${item.id}`)
      }
      if (sessionSids.has(item.id)) {
        throw malformed(`sessions/details sessions 含重复 sid: ${item.id}`)
      }
      sessionSids.add(item.id)
    }
    const missingSids = new Set<string>()
    for (const sid of missing) {
      if (!requested.has(sid)) {
        throw malformed(`sessions/details missing 含未请求的 sid（越界）: ${sid}`)
      }
      if (sessionSids.has(sid)) {
        throw malformed(`sessions/details sid 同时出现于 sessions 与 missing: ${sid}`)
      }
      if (missingSids.has(sid)) {
        throw malformed(`sessions/details missing 含重复 sid: ${sid}`)
      }
      missingSids.add(sid)
    }
    if (sessionSids.size + missingSids.size !== requested.size) {
      throw malformed('sessions/details 响应遗漏请求的 sid（sessions/missing 分区不完整）')
    }
    for (const item of skeletons) applyV4TokenColumns(item)
    return { sessions: skeletons, missing }
  })
}

/**
 * 会话 busy/idle/retry 状态表（rev4 §4.3: **不 envelope 化**，裸 Record）——
 * 逐条目 type 强校验（F3：∈ {busy,idle,retry}，非法/缺失 reject）。
 */
export async function getSessionStatus(): Promise<Record<string, SessionStatusEntry>> {
  const etagKey = cacheKey(API_PATHS.sessionsStatus, withWireParam([]))
  const got = await modeGet({ path: API_PATHS.sessionsStatus, etagKey })
  if (got.response.status === 304) {
    return etagSnapshotBody<Record<string, SessionStatusEntry>>(got.matched, 'sessions/status')
  }
  const body = await readJsonBody(got.response, 'sessions/status')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('sessions/status 响应非裸 Record（rev4 §4.3 不 envelope 化）')
  }
  const normalized = body as Record<string, SessionStatusEntry>
  assertStatusEntries(normalized)
  cacheEtagResult(etagKey, got.response, normalized, got.capturedGeneration, got.capturedGlobalGeneration)
  return normalized
}

/** 骨架消息页（升序）：envelope {items, nextCursor}（rev4 §4.1）。 */
export interface MessagesQuery {
  /** 向旧方向翻页游标（来自上一页 nextCursor）。 */
  before?: string
  limit?: number
  mode?: 'merged'
  directory?: string
  /** slimapi 4.11.0 差分续接 token（来自上一页 nextSince）。**与 before 互斥**
   * （调用方契约——差分只描述「token 之后的变化」，无翻页语义）。 */
  since?: string
}

export async function getMessages(sid: string, q?: MessagesQuery): Promise<MessagesPage> {
  const hasSince = typeof q?.since === 'string' && q.since !== ''
  // 开发期断言（调用方契约）：since 与 before 不同现——violate 即客户端 bug，
  // fail-fast 抛错（服务端终会以 400 invalid_params 拒绝，客户端更早暴露）。
  if (hasSince && typeof q?.before === 'string' && q.before !== '') {
    throw new Error('getMessages: since 与 before 不可同现（调用方契约违反）')
  }
  const query: Array<[string, string]> = []
  if (typeof q?.before === 'string' && q.before !== '') {
    query.push(['before', q.before])
  }
  if (hasSince) {
    query.push(['since', q!.since!])
  }
  if (typeof q?.limit === 'number' && Number.isFinite(q.limit)) {
    query.push(['limit', String(q.limit)])
  }
  if (q?.mode === 'merged') {
    query.push(['mode', 'merged'])
  }
  // since 请求省略 etagKey：增量响应不可缓存（每个 token 只对应一次差分语义，
  // 304 化会把陈旧差分重放成「无变更」）——不发 If-None-Match、不写缓存。
  // 非 since 请求维持 ETag 条件通道（304 → 回放该次 lookup 捕获的快照）。
  let response: Response
  let cached304: MessagesPage | null = null
  let cacheWrite: (() => void) | null = null
  if (hasSince) {
    response = await modeGet({ path: messagesPath(sid), query, directory: q?.directory })
  } else {
    const etagKey = cacheKey(messagesPath(sid), withWireParam(query), q?.directory)
    const got = await modeGet({ path: messagesPath(sid), query, directory: q?.directory, etagKey })
    response = got.response
    if (got.response.status === 304) {
      cached304 = etagSnapshotBody<MessagesPage>(got.matched, 'messages')
    } else {
      // 200 落缓存放行至解析后（page 含条件键再写）。
      cacheWrite = () =>
        cacheEtagResult(etagKey, response, page as MessagesPage, got.capturedGeneration, got.capturedGlobalGeneration)
    }
  }
  if (cached304 !== null) {
    return cached304
  }
  const body = await readJsonBody(response, 'messages')
  // rev4 §4.1：{items, nextCursor}——nextCursor 须显式 string|null（rev-gpt F2：
  // 缺失/空串/其它类型 → reject）；complete 仅类型检查（出现须为布尔），值不采用，
  // complete ≡ nextCursor===null（推导为准，与显式 complete 矛盾不报错）。
  // since 差分响应例外：nextCursor 缺席合法（增量无翻页语义）→ 归一 null。
  if (!isRecord(body) || !Array.isArray(body[PAGE_ENVELOPE_KEYS.items])) {
    throw malformed('messages（v4）响应缺 items 数组')
  }
  const items = body[PAGE_ENVELOPE_KEYS.items] as unknown[]
  assertMessageSkeletons(items, 'messages（v4）')
  const rawCursor = body[PAGE_ENVELOPE_KEYS.nextCursor]
  const nextCursor =
    hasSince && rawCursor === undefined
      ? null
      : requireV3Cursor(rawCursor, 'messages（v4）nextCursor')
  const rawComplete = body[PAGE_ENVELOPE_KEYS.complete]
  if (rawComplete !== undefined && typeof rawComplete !== 'boolean') {
    throw malformed('messages（v4）complete 非布尔')
  }
  const page: MessagesPage = {
    items: items as MessageSkeleton[],
    nextCursor,
    complete: nextCursor === null,
  }
  // 条件键原样透传（形状即语义，分支判定归 useMessages 状态机）；出现即强校验。
  const rawRemoved = body.removed
  if (rawRemoved !== undefined) {
    if (!Array.isArray(rawRemoved) || !rawRemoved.every((v) => typeof v === 'string')) {
      throw malformed('messages（v4）removed 非字符串数组')
    }
    page.removed = rawRemoved
  }
  const rawNextSince = body.nextSince
  if (rawNextSince !== undefined) {
    if (typeof rawNextSince !== 'string' || rawNextSince === '') {
      throw malformed('messages（v4）nextSince 非非空字符串')
    }
    page.nextSince = rawNextSince
  }
  cacheWrite?.()
  return page
}

/**
 * placeholder 展开为 full 投影（message-level 整体替换 parts；剥 LSP diagnostics 由服务端完成）。
 * directory 取该会话自身 directory（§6.1 资源目录绑定不变量）。
 */
export async function getMessageFull(
  sid: string,
  mid: string,
  directory?: string,
): Promise<MessageSkeleton> {
  const response = await modeGet({ path: messageFullPath(sid, mid), directory })
  const body = await readJsonBody(response, 'message full')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('message full 响应非对象')
  }
  assertMessageSkeleton(body, 'message full')
  return body as MessageSkeleton
}

/**
 * Fetch one slimapi expand fragment（§7 expand 组）。
 */
export async function getExpand<C extends ExpandCategory>(
  sessionId: string,
  category: C,
  messageId: string,
  partId?: string,
  opts: { directory?: string } = {},
): Promise<ExpandFragmentResponse<C>> {
  const path = `${messagesPath(sessionId)}/expand/${encodeURIComponent(category)}/${encodeURIComponent(messageId)}${
    partId === undefined ? '' : `/${encodeURIComponent(partId)}`
  }`
  const response = await modeGet({ path, directory: opts.directory })
  const body = await readJsonBody(response, 'expand fragment')
  assertExpandFragment(body, category, messageId, partId)
  return body as ExpandFragmentResponse<C>
}

/* ---------------------------------------------------------------------------
 * 归一 helpers
 * ------------------------------------------------------------------------- */

/** v4 envelope cursor 严格解析（rev-gpt F2）：显式非空 string 或显式 null；
 *  缺失/空串/其它类型 → reject fail-closed（空串游标会导致 before= 空翻页死循环）。 */
function requireV3Cursor(raw: unknown, what: string): string | null {
  if (raw === null) return null
  if (typeof raw === 'string' && raw !== '') return raw
  throw malformed(`${what} 缺失或类型非法（须 string|null）`)
}

/** status entry 合法 type 集（rev-gpt F3）。 */
const STATUS_ENTRY_TYPES: ReadonlySet<string> = new Set(['busy', 'idle', 'retry'])

/* ---------------------------------------------------------------------------
 * items 元素级最小结构校验（rev-sgpt F4）：v2/v3 双形态同规，整体 fail-closed，
 * 防止 {items:[null]} 之类穿透到渲染层。骨架其余字段保持宽容（契约开放对象）。
 * ------------------------------------------------------------------------- */

/** session skeleton：对象 + id 非空字符串 + directory 非空字符串（SESSION_KEYS
 *  投影必含 id；v3 契约投影每条目必带 directory——缺失/空 → fail-closed，
 *  防止畸形 200 退回 sidecar 默认目录、破坏 §6.1 资源目录绑定不变量）。 */
function assertSessionSkeletons(items: unknown[], what: string): void {
  for (const item of items) {
    if (!isRecord(item) || Array.isArray(item)) {
      throw malformed(`${what} items[] 含非对象元素`)
    }
    if (typeof item['id'] !== 'string' || item['id'] === '') {
      throw malformed(`${what} items[] 元素缺非空 id`)
    }
    if (typeof item['directory'] !== 'string' || item['directory'] === '') {
      throw malformed(`${what} items[] 元素缺非空 directory`)
    }
  }
}

/** T1 tokens 五平铺列 → tokenColumns 投影的列映射（wire 键 → 投影键）。 */
const TOKEN_COLUMN_SOURCES: ReadonlyArray<readonly [keyof SessionTokenColumns, string]> = [
  ['input', 'tokens_input'],
  ['output', 'tokens_output'],
  ['reasoning', 'tokens_reasoning'],
  ['cache_read', 'tokens_cache_read'],
  ['cache_write', 'tokens_cache_write'],
]

/**
 * T1 tokens 列运行时解析（v4-adoption Task 1，就地修改 skeleton）：
 * - 任一 tokens_* 平铺列出现 → 注入 tokenColumns；
 * - null → 显式归零（协议语义：已统计未使用）；
 * - undefined（该列缺失）/ 非有限 / 负数 → 该列不注入 + 条目标记 partial:true；
 * - wire 条目自身 partial/degraded 经 SessionSkeleton 声明透传（无需改写）。
 */
function applyV4TokenColumns(item: SessionSkeleton): void {
  const columns: SessionTokenColumns = {}
  let anyColumnPresent = false
  let invalid = false
  for (const [column, wireKey] of TOKEN_COLUMN_SOURCES) {
    if (!(wireKey in item)) continue
    anyColumnPresent = true
    const raw = item[wireKey]
    if (raw === null) {
      columns[column] = 0
    } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      columns[column] = raw
    } else {
      invalid = true
    }
  }
  if (!anyColumnPresent) return
  item.tokenColumns = columns
  if (invalid) item.partial = true
}

/** directory entry：对象 + directory 非空字符串。 */
function assertDirectoryEntries(items: unknown[]): void {
  for (const item of items) {
    if (!isRecord(item) || Array.isArray(item)) {
      throw malformed('directories items[] 含非对象元素')
    }
    if (typeof item['directory'] !== 'string' || item['directory'] === '') {
      throw malformed('directories items[] 元素缺非空 directory')
    }
  }
}

/** catalog skeleton：顶层必须数组，每项必须为对象且含非空 name；其它字段宽松透传。 */
function assertCatalogEntries(body: unknown, what: string): asserts body is Record<string, unknown>[] {
  if (!Array.isArray(body)) {
    throw malformed(`${what} 响应非裸数组`)
  }
  for (const item of body) {
    if (!isRecord(item) || Array.isArray(item)) {
      throw malformed(`${what} items[] 含非对象元素`)
    }
    if (typeof item['name'] !== 'string' || item['name'] === '') {
      throw malformed(`${what} items[] 元素缺非空 name`)
    }
  }
}

/** LegacyEntry 白名单投影：校验所有消费字段并丢弃未知字段。 */
function projectLegacyEntries(body: unknown): LegacyEntry[] {
  if (!Array.isArray(body)) throw malformed('file list 响应非裸数组')
  return body.map((item) => {
    if (!isRecord(item) || Array.isArray(item)) {
      throw malformed('file list items[] 含非对象元素')
    }
    const { name, path, absolute, type, ignored } = item
    if (typeof name !== 'string' || name === '') {
      throw malformed('file list items[] 元素缺非空 name')
    }
    if (typeof path !== 'string') throw malformed('file list items[] 元素 path 非字符串')
    if (typeof absolute !== 'string') throw malformed('file list items[] 元素 absolute 非字符串')
    if (type !== 'file' && type !== 'directory') {
      throw malformed('file list items[] 元素 type 非法')
    }
    if (typeof ignored !== 'boolean') throw malformed('file list items[] 元素 ignored 非布尔')
    return { name, path, absolute, type, ignored }
  })
}

/**
 * Provider raw response → 闭合 DTO；错误消息不拼接 raw 值，避免敏感字段进入 ApiError。
 * v4 投影形状（sidecar 4.4.0 providers-projection-v2）：顶层 {default, providers[]}；
 * providers[] 元素 {id, name, source?, models: [...]}；models 为**数组**；模型
 * limit 三子键 {context,input,output} 逐子键投影——非负有限整数 → 收，其余
 * （缺失/非数值/非整数）→ 省略；三键全缺省 → 条目无 limit 键。闭合投影只收
 * id/name/limit，其余（default/source/status/variants/options/env/key 等）
 * 一律丢弃。
 */
function projectProviders(body: unknown): ProviderEntry[] {
  if (!isRecord(body) || !Array.isArray(body['providers'])) {
    throw malformed('providers 响应缺 providers 数组')
  }
  return body['providers'].map((provider) => {
    if (!isRecord(provider) || Array.isArray(provider)) {
      throw malformed('providers[] 含非对象元素')
    }
    const id = provider['id']
    const name = provider['name']
    const rawModels = provider['models']
    if (typeof id !== 'string' || id === '') throw malformed('providers[] 元素缺非空 id')
    if (typeof name !== 'string' || name === '') throw malformed('providers[] 元素缺非空 name')
    if (!Array.isArray(rawModels)) throw malformed('providers[] 元素 models 非数组')
    const models = rawModels.map((model) => {
      if (!isRecord(model) || Array.isArray(model)) {
        throw malformed('providers[].models 含非对象元素')
      }
      const modelId = model['id']
      const modelName = model['name']
      if (typeof modelId !== 'string' || modelId === '') {
        throw malformed('providers[].models 元素缺非空 id')
      }
      if (typeof modelName !== 'string' || modelName === '') {
        throw malformed('providers[].models 元素缺非空 name')
      }
      // F-015：limit 三子键逐子键投影（providers-projection-v2）——非负有限整数
      // → 收，其余省略；三键全缺省 → 条目不带 limit 键（消费端降级只显 token 数）。
      const limit = model['limit']
      let limitOut: { context?: number; input?: number; output?: number } | undefined
      if (isRecord(limit)) {
        for (const key of ['context', 'input', 'output'] as const) {
          const value = limit[key]
          if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
            limitOut = limitOut ?? {}
            limitOut[key] = value
          }
        }
      }
      const entry: ProviderModelEntry = { id: modelId, name: modelName }
      if (limitOut) entry.limit = limitOut
      return entry
    })
    return { id, name, models }
  })
}

/** message skeleton：对象 + info 为对象 + parts 为数组（{info, parts} 投影形状）。 */
function assertMessageSkeleton(item: unknown, what: string): void {
  if (!isRecord(item) || Array.isArray(item)) {
    throw malformed(`${what} 含非对象元素`)
  }
  if (!isRecord(item['info']) || Array.isArray(item['info'])) {
    throw malformed(`${what} 元素缺对象 info`)
  }
  if (!Array.isArray(item['parts'])) {
    throw malformed(`${what} 元素缺数组 parts`)
  }
}

function assertMessageSkeletons(items: unknown[], what: string): void {
  for (const item of items) {
    assertMessageSkeleton(item, what)
  }
}

/** F3：逐条目校验 type ∈ {busy,idle,retry}（SessionStatusEntry.type 合法值域；
 *  输入恒为裸 Record，rev4 §4.3——旧草案 envelope/数组折叠分支已随死代码删除）。 */
function assertStatusEntries(map: Record<string, SessionStatusEntry>): void {
  for (const [sid, entry] of Object.entries(map)) {
    if (
      !isRecord(entry) ||
      typeof entry['type'] !== 'string' ||
      !STATUS_ENTRY_TYPES.has(entry['type'])
    ) {
      throw malformed(`sessions/status 条目 ${sid} 的 type 缺失或非法`)
    }
  }
}

async function readJsonBody(response: Response, what: string): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw malformed(`${what} 响应不是合法 JSON`)
  }
}

function malformed(what: string): ApiError {
  return new ApiError({
    code: MALFORMED_RESPONSE_CODE,
    message: `${what}（fail-closed）`,
    httpStatus: 200,
  })
}

/** Strict envelope/data validation for the v3.1.0 fragment endpoint. */
function assertExpandFragment(
  body: unknown,
  requestedCategory: ExpandCategory,
  requestedMessageId: string,
  requestedPartId: string | undefined,
): asserts body is ExpandFragmentResponse {
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('expand fragment 响应非对象')
  }
  if (body['category'] !== requestedCategory) {
    throw malformed('expand fragment category 不匹配')
  }
  if (body['messageID'] !== requestedMessageId) {
    throw malformed('expand fragment messageID 不匹配')
  }
  const isMessageLevel = requestedCategory === 'info_summary_diffs'
  if (isMessageLevel) {
    if ('partID' in body) throw malformed('expand fragment 消息级响应含 partID')
  } else if (typeof body['partID'] !== 'string' || body['partID'] === '') {
    throw malformed('expand fragment partID 缺失或非法')
  } else if (requestedPartId !== undefined && body['partID'] !== requestedPartId) {
    throw malformed('expand fragment partID 不匹配')
  }
  if (!isRecord(body['data']) || Array.isArray(body['data'])) {
    throw malformed('expand fragment data 非对象')
  }
  const data = body['data']
  const nullableString = (key: string): boolean =>
    data[key] === null || typeof data[key] === 'string'
  const nullableObject = (key: string): boolean =>
    data[key] === null || (isRecord(data[key]) && !Array.isArray(data[key]))
  const nullableObjectArray = (key: string): boolean =>
    data[key] === null ||
    (Array.isArray(data[key]) && data[key].every((item) => isRecord(item) && !Array.isArray(item)))

  switch (requestedCategory) {
    case 'info_summary_diffs':
      if (
        !('diffs' in data) ||
        !(data['diffs'] === null ||
          (Array.isArray(data['diffs']) &&
            data['diffs'].every((item) => isRecord(item) && !Array.isArray(item))))
      ) {
        throw malformed('expand fragment diffs 形态非法')
      }
      break
    case 'part_text':
    case 'part_reasoning':
    case 'part_snapshot':
      if (!('text' in data || 'snapshot' in data) ||
          !nullableString(requestedCategory === 'part_snapshot' ? 'snapshot' : 'text')) {
        throw malformed('expand fragment 字符串 data 形态非法')
      }
      break
    case 'part_state_output':
      if (!('output' in data) || !nullableString('output')) throw malformed('expand fragment output 形态非法')
      break
    case 'part_state_error':
      if (!('error' in data) || !nullableString('error')) throw malformed('expand fragment error 形态非法')
      break
    case 'part_url':
      if (!('url' in data) || !nullableString('url')) throw malformed('expand fragment url 形态非法')
      break
    case 'part_state_input_full':
      if (!('input' in data) || !nullableObject('input')) throw malformed('expand fragment input 形态非法')
      break
    case 'part_state_metadata_full':
      if (!('metadata' in data) || !nullableObject('metadata')) throw malformed('expand fragment metadata 形态非法')
      break
    case 'part_source':
      if (!('source' in data) || !nullableObject('source')) throw malformed('expand fragment source 形态非法')
      break
    case 'part_state_attachments':
      if (!('attachments' in data) || !nullableObjectArray('attachments')) {
        throw malformed('expand fragment attachments 形态非法')
      }
      break
    case 'compaction_full':
      // The complete compaction part is intentionally opaque, but its data
      // envelope is still required to be an object.
      break
  }
}
/* ---------------------------------------------------------------------------
 * M2 写路径（v4 §10.b 收编路由）。
 *
 * 契约事实（v3-contract.md rev11 §2/§8/§10.b [冻结] + opencode-src v1.18.16
 * + proxy.py:107-165 + versioning.py:32-57）：
 * - 写路径 = §10.b 收编路由（legacy 路径 + `/slimapi` 前缀），`?v=4` +
 *   `?directory=` query（12 写端点 directory 全消费），零 X-Slimapi-Version /
 *   X-Opencode-Directory 头（X-Client-* 照发）。「不存在 catch-all 形态」。
 * - **q/p 应答同带 directory query**：上游 /question、/permission 均
 *   per-Location 路由——directory 取卡片条目携带值（mvp-plan §6.1 红线），
 *   不带会打到 sidecar 默认目录实例 → 404。
 * - 错误两级制（§10）：2xx/4xx 状态码+body 逐字透传（ApiError 正常解析平坦
 *   code）；上游 5xx/网络 → 503 upstream_unavailable；413 response_too_large；
 *   写路径不占 transform 池（无 transform_busy）。Retry-After 头透传集合内。
 * - permissionReply 路径含 sid：`/slimapi/session/{sid}/permissions/{pid}`
 *   （§10.b #9 respondPermission；上游 session.ts:101/:395）。
 * -------------------------------------------------------------------------
 */

interface ModePostRequest {
  /** §10.b 收编路由的 legacy 相对路径（sid/qid/pid 已编码）；自动加 /slimapi 前缀。 */
  path: string
  /** 工作目录（§6.1：session 写取会话 directory；q/p 写取卡片 directory）。 */
  directory: string
  /** JSON body（undefined = 无 body，如 questionReject）。 */
  body?: unknown
}

type WriteMethod = 'POST' | 'PATCH' | 'DELETE'

interface ModeWriteRequest extends ModePostRequest {
  method: WriteMethod
}

/** v4 = §10.b 收编路由（legacy 相对路径 + /slimapi 前缀）。 */
function writePath(path: string): string {
  return `/slimapi${path}`
}

async function modeWrite(req: ModeWriteRequest): Promise<Response> {
  // rev-3 F2：空目录 fail-closed——§6.1 写路径必带资源目录。
  if (typeof req.directory !== 'string' || req.directory === '') {
    throw new TypeError(
      `write path requires a non-empty directory (§6.1 resource directory binding), got: ${JSON.stringify(req.directory)}`,
    )
  }
  const params = new URLSearchParams()
  params.set(...wireVersionParam(WIRE_VERSION))
  params.set(WIRE_QUERY_KEYS.directory, req.directory)
  const headers: Record<string, string> = {
    ...clientIdentityHeaders(),
  }
  if (req.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const response = await writeFetch(
    `${writePath(req.path)}?${params.toString()}`,
    req.method,
    headers,
    req.body,
  )
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return response
}

async function modePost(req: ModePostRequest): Promise<Response> {
  return modeWrite({ ...req, method: 'POST' })
}

/** method-aware 写 fetch：网络错误映射 ApiError network_error（与 client.ts 同款语义）；
 *  可选 signal 透传 fetch（§18 postSessionDetails 消费）。 */
async function writeFetch(
  url: string,
  method: WriteMethod,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause
    }
    const detail = cause instanceof Error ? `：${cause.message}` : ''
    throw new ApiError({
      code: NETWORK_ERROR_CODE,
      message: `网络请求失败 ${url}${detail}`,
      httpStatus: 0,
    })
  }
}

/** 2xx 宽松 JSON：空 body → {}；非空非 JSON → malformed_response（fail-closed）；
 *  JSON 值形态不限（q/p 上游 success=boolean，prompt ack=对象——均原样返回）。 */
async function readLooseJson(response: Response, what: string): Promise<unknown> {
  const text = await response.text()
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw malformed(`${what} 响应 2xx 但 body 非 JSON`)
  }
}

function readCreatedSession(body: unknown, what: string): CreatedSession {
  if (
    !isRecord(body) ||
    Array.isArray(body) ||
    typeof body['id'] !== 'string' ||
    body['id'] === ''
  ) {
    throw malformed(`${what} 响应缺非空 id`)
  }
  return body as CreatedSession
}

/** 会话归档/取消归档；archived 缺省为当前 epoch-ms，null 表示取消归档。 */
export async function archiveSession(
  sid: string,
  directory: string,
  archived: number | null = Date.now(),
): Promise<CreatedSession> {
  if (sid === '') throw new TypeError('archiveSession: sid 不得为空')
  if (archived !== null && !Number.isFinite(archived)) {
    throw new TypeError('archiveSession: archived 须为有限数值或 null')
  }
  // sidecar v4.3.0 契约 §16 POST 族：POST /session/{sid} ≡ PATCH（同函数同参逐字节
  // 等效，body 透传）——显式 body 覆盖归档与 null 取消归档两语义（不用 /archive
  // 合成时间戳路由，时间戳须由客户端显式控制）；门控未过走原 PATCH。
  const response = sessionPostActionsEnabled()
    ? await modePost({
        path: `/session/${encodeURIComponent(sid)}`,
        directory,
        body: { time: { archived } },
      })
    : await modeWrite({
        method: 'PATCH',
        path: `/session/${encodeURIComponent(sid)}`,
        directory,
        body: { time: { archived } },
      })
  return readCreatedSession(await readLooseJson(response, 'archive session'), 'archive session')
}

/** 删除会话；成功响应体无消费语义（兼容 200 boolean 与 204）。 */
export async function deleteSession(sid: string, directory: string): Promise<void> {
  if (sid === '') throw new TypeError('deleteSession: sid 不得为空')
  // sidecar v4.3.0 契约 §16 POST 族：POST /session/{sid}/delete ≡ DELETE（原样转发）；
  // 门控未过走原 DELETE。
  if (sessionPostActionsEnabled()) {
    await modePost({ path: `/session/${encodeURIComponent(sid)}/delete`, directory })
    return
  }
  await modeWrite({
    method: 'DELETE',
    path: `/session/${encodeURIComponent(sid)}`,
    directory,
  })
}

/**
 * 重命名会话：PATCH /slimapi/session/{sid}?v=4，body {title}。
 * 镜像 archiveSession 的 modeWrite 模式；入参校验：sid 非空，title trim 后非空。
 */
export async function renameSession(
  sid: string,
  title: string,
  opts?: { directory?: string | null },
): Promise<SessionSkeleton> {
  if (sid === '') throw new TypeError('renameSession: sid 不得为空')
  const trimmed = title.trim()
  if (trimmed === '') throw new TypeError('renameSession: title 不得为空或纯空白')
  const response = await modeWrite({
    method: 'PATCH',
    path: `/session/${encodeURIComponent(sid)}`,
    directory: opts?.directory ?? '',
    body: { title: trimmed },
  })
  return (await readLooseJson(response, 'rename session')) as SessionSkeleton
}

/** 创建会话；按 Wave 2 最小输入发送 directory。 */
export async function createSession(directory: string): Promise<CreatedSession> {
  const response = await modeWrite({
    method: 'POST',
    path: '/session',
    directory,
    body: { directory },
  })
  return readCreatedSession(await readLooseJson(response, 'create session'), 'create session')
}

/**
 * 发消息（新工作回合）：POST /slimapi/session/{sid}/prompt_async?v=4&directory=
 * （§10.b #4）。body = PromptPayload（PromptInput omit sessionID，上游
 * prompt.ts:1499）。ack 逐字透传（动态字段），解析为宽松 Record。
 */
export async function sendPrompt(
  sid: string,
  input: TextPromptInput,
  directory: string,
): Promise<PromptAck> {
  const response = await modePost({
    path: `/session/${encodeURIComponent(sid)}/prompt_async`,
    directory,
    body: input,
  })
  return (await readLooseJson(response, 'prompt_async')) as PromptAck
}

/**
 * 执行 /command：POST /slimapi/session/{sid}/command?v=4&directory=
 * （sidecar oc-slimapi write_groups.py:481 透传；完全仿照 sendPrompt 的
 * modeWrite 模式）。body = CommandRequest（对照 ocdroid OpenCodeApi.kt:110-122：
 * `arguments` 为用户输入的原始参数文本**字符串**，非对象）。响应按 sendPrompt
 * 同规宽松解析（2xx 空 body → {}）。
 */
export async function executeCommand(
  sid: string,
  body: CommandRequest,
  directory?: string,
): Promise<unknown> {
  const response = await modePost({
    path: `/session/${encodeURIComponent(sid)}/command`,
    directory: directory ?? '',
    body,
  })
  return readLooseJson(response, 'execute command')
}

/** 取消当前回合：POST /slimapi/session/{sid}/abort?v=4&directory=（§10.b #5）。 */
export async function abortSession(sid: string, directory: string): Promise<unknown> {
  const response = await modePost({
    path: `/session/${encodeURIComponent(sid)}/abort`,
    directory,
  })
  return readLooseJson(response, 'abort')
}

/**
 * 应答 pending question（answers 按 question 顺序，每项 = 选中 label 数组——
 * 上游 question.ts:12-16 `{answers: Array(Question.Answer)}`，Answer=Array(String)）：
 * POST /slimapi/question/{qid}/reply?v=4&directory=（§10.b #10）。
 */
export async function questionReply(
  qid: string,
  answers: string[][],
  directory: string,
): Promise<unknown> {
  const response = await modePost({
    path: `/question/${encodeURIComponent(qid)}/reply`,
    directory,
    body: { answers },
  })
  return readLooseJson(response, 'question reply')
}

/** 拒绝 pending question（无 body）：POST /slimapi/question/{qid}/reject?v=4&directory=（§10.b #11）。 */
export async function questionReject(qid: string, directory: string): Promise<unknown> {
  const response = await modePost({
    path: `/question/${encodeURIComponent(qid)}/reject`,
    directory,
  })
  return readLooseJson(response, 'question reject')
}

/**
 * 应答 pending permission（上游 permission-v1.ts:38 Reply ∈ {once,always,reject}；
 * body `{reply, message?}`，permission.ts:11-14）。
 * **路径含 sid**：POST /slimapi/session/{sid}/permissions/{pid}?v=4&directory=
 * （§10.b #9 respondPermission，上游 session.ts:101/:395）——签名因此比任务
 * 简报多 sid 参数。
 */
export async function permissionReply(
  sid: string,
  pid: string,
  reply: PermissionReplyValue,
  directory: string,
  message?: string,
): Promise<unknown> {
  const body: Record<string, unknown> = { reply }
  // rev-3 F1：上游 schema message 为可选 string，合法空串 "" 不得静默丢弃
  if (message !== undefined) {
    body['message'] = message
  }
  const path = `/session/${encodeURIComponent(sid)}/permissions/${encodeURIComponent(pid)}`
  const response = await modePost({ path, directory, body })
  return readLooseJson(response, 'permission reply')
}

/* ---------------------------------------------------------------------------
 * T6（UX Batch D Lane A3）：actions 全局通道 + fork/revert 写端点。
 * actions 是**全局通道**（无 directory——modeWrite 的 §6.1 空目录守卫不适用，
 * 禁止复用 modePost/modeWrite）；invokeAction 走 writeFetch 直连 + 显式
 * !response.ok 检查（writeFetch 只做 fetch + 网络错误映射，不查 ok）。
 * fork/revert 为会话写（§6.1 directory 必带），按 modePost 模式
 * （对照 abortSession）。
 * -------------------------------------------------------------------------
 */

/** actions catalog（GET /slimapi/actions?v=4，modeGet 自带 ?v=4 且内建非 2xx 抛错）。 */
export async function getActions(): Promise<ActionCatalog> {
  const response = await modeGet({ path: API_PATHS.actions })
  const body = await readLooseJson(response, 'action catalog')
  return readActionCatalog(body)
}

/**
 * 触发全局 action：POST /slimapi/actions/{name}?v=4（无 directory），
 * body {confirm}。非 2xx（409 action_confirm_required / 429 action_throttled /
 * 503 action_unavailable 等）逐字透传为 ApiError（code 原样），绝不进入
 * result parser。
 */
export async function invokeAction(name: string, confirm: boolean): Promise<ActionInvokeResult> {
  const params = new URLSearchParams()
  params.set(...wireVersionParam(WIRE_VERSION))
  const response = await writeFetch(
    `${writePath(`/actions/${encodeURIComponent(name)}`)}?${params.toString()}`,
    'POST',
    {
      ...clientIdentityHeaders(),
      'Content-Type': 'application/json',
    },
    { confirm },
  )
  // writeFetch 不查 response.ok——此处必须显式检查（计划 Step 2 固定流程）。
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  const body = await readLooseJson(response, 'invoke action')
  return readActionInvokeResult(body)
}

/**
 * fork 会话：POST /slimapi/session/{sid}/fork?v=4&directory= body {messageID}
 * （modePost 模式，对照 abortSession）。响应过既有 session skeleton parser
 * （fail-closed）；副本 skeleton 无 parentID 字段（服务端契约）。
 */
export async function forkSession(
  sid: string,
  messageID: string,
  directory: string,
): Promise<SessionSkeleton> {
  const response = await modePost({
    path: `/session/${encodeURIComponent(sid)}/fork`,
    directory,
    body: { messageID },
  })
  const body = await readLooseJson(response, 'fork session')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('fork session 响应非对象')
  }
  assertSessionSkeletons([body], 'fork session')
  return body as SessionSkeleton
}

/** revert 会话：POST /slimapi/session/{sid}/revert?v=4&directory= body {messageID}；响应宽松透传。 */
export async function revertSession(
  sid: string,
  messageID: string,
  directory: string,
): Promise<unknown> {
  const response = await modePost({
    path: `/session/${encodeURIComponent(sid)}/revert`,
    directory,
    body: { messageID },
  })
  return readLooseJson(response, 'revert session')
}

/**
 * catalog 专用 fail-closed parser（wire 键 camelCase——requireConfirm）：
 * 对象 + enabled 布尔 + actions 数组；条目 name 非空字符串、kind ∈ {exec,query}、
 * requireConfirm 布尔（必填）、description 出现须字符串（缺失容忍投影 ''）。
 * 未知形状抛 ApiError（malformed_response），禁止 as 直转。
 */
function readActionCatalog(body: unknown): ActionCatalog {
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('actions catalog 响应非对象')
  }
  if (typeof body['enabled'] !== 'boolean') {
    throw malformed('actions catalog enabled 缺失或非布尔')
  }
  if (!Array.isArray(body['actions'])) {
    throw malformed('actions catalog actions 缺失或非数组')
  }
  const actions: ActionInfo[] = body['actions'].map((raw) => {
    if (!isRecord(raw) || Array.isArray(raw)) {
      throw malformed('actions catalog actions[] 含非对象元素')
    }
    if (typeof raw['name'] !== 'string' || raw['name'] === '') {
      throw malformed('actions catalog actions[] 元素缺非空 name')
    }
    if (raw['kind'] !== 'exec' && raw['kind'] !== 'query') {
      throw malformed('actions catalog actions[] 元素 kind 非法（须 exec|query）')
    }
    const description = raw['description']
    if (description !== undefined && typeof description !== 'string') {
      throw malformed('actions catalog actions[] 元素 description 非字符串')
    }
    if (typeof raw['requireConfirm'] !== 'boolean') {
      throw malformed('actions catalog actions[] 元素 requireConfirm 缺失或非布尔')
    }
    return {
      name: raw['name'],
      kind: raw['kind'],
      description: description ?? '',
      requireConfirm: raw['requireConfirm'],
    }
  })
  return { enabled: body['enabled'], actions }
}

/**
 * invoke 结果专用 fail-closed parser（wire 键 snake_case：exit_code/duration_ms）。
 * 服务端（actions.py ActionResult）显式回传 kind 字段——kind 存在时优先采信：
 * query 响应同时携带 ok/exit_code/duration_ms 与 markdown，形状判别会把 query
 * 误判为 exec（弹窗挂死「查询中…」）。kind 缺失时回退形状判别（exec 携带布尔 ok；
 * query 携带 markdown）；均无（未知形状）→ ApiError。可选列出现即须类型合法
 * （exit_code 整数 / duration_ms 非负有限数 / markdown 字符串 / truncated 布尔），
 * 畸形一律 fail-closed。
 */
function readActionInvokeResult(body: unknown): ActionInvokeResult {
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('invoke action 响应非对象')
  }
  const kind = body['kind']
  if (kind === 'exec') return parseExecInvokeResult(body)
  if (kind === 'query') return parseQueryInvokeResult(body)
  if (kind !== undefined) {
    throw malformed('invoke action 响应 kind 非法（须为 "exec" | "query"）')
  }
  if (typeof body['ok'] === 'boolean') return parseExecInvokeResult(body)
  if (typeof body['markdown'] === 'string') return parseQueryInvokeResult(body)
  throw malformed('invoke action 响应未知形状（无 exec ok / query markdown 判别键）')
}

function parseExecInvokeResult(body: Record<string, unknown>): Extract<ActionInvokeResult, { kind: 'exec' }> {
  if (typeof body['ok'] !== 'boolean') {
    throw malformed('invoke action exec ok 非布尔')
  }
  const result: Extract<ActionInvokeResult, { kind: 'exec' }> = { kind: 'exec', ok: body['ok'] }
  const exitCode = body['exit_code']
  if (exitCode !== undefined) {
    if (typeof exitCode !== 'number' || !Number.isInteger(exitCode)) {
      throw malformed('invoke action exec exit_code 非整数')
    }
    result.exitCode = exitCode
  }
  const durationMs = body['duration_ms']
  if (durationMs !== undefined) {
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
      throw malformed('invoke action exec duration_ms 非非负有限数')
    }
    result.durationMs = durationMs
  }
  return result
}

function parseQueryInvokeResult(body: Record<string, unknown>): Extract<ActionInvokeResult, { kind: 'query' }> {
  if (typeof body['markdown'] !== 'string') {
    throw malformed('invoke action query markdown 非字符串')
  }
  const result: Extract<ActionInvokeResult, { kind: 'query' }> = {
    kind: 'query',
    markdown: body['markdown'],
  }
  const truncated = body['truncated']
  if (truncated !== undefined) {
    if (typeof truncated !== 'boolean') {
      throw malformed('invoke action query truncated 非布尔')
    }
    result.truncated = truncated
  }
  return result
}
/* ---------------------------------------------------------------------------
 * M2 Wave2-Q：q/p 跨目录聚合读端点（契约 :60/:62）。
 * 无业务参数（sidecar 自发现目录）；`?v=4` 零版本头（bareFetch + X-Client-*）。
 * 聚合端点不在 directory 消费集——不传 directory。
 * envelope：{items, errors, authoritativeDirectories, discoveryComplete}
 * （routes/questions.py:110-115 / permissions.py:123-127）；errors 为 per-dir
 * 失败（isolated，非整体 fail）——envelope 级不因 errors 非空 reject。
 * -------------------------------------------------------------------------
 */

/** GET（无 directory）：?v=4 裸头。 */
async function qpGet(path: string): Promise<Response> {
  const params = new URLSearchParams()
  params.set(...wireVersionParam(WIRE_VERSION))
  const response = await bareFetch(`${path}?${params.toString()}`, {
    ...clientIdentityHeaders(),
  })
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return response
}

/**
 * q/p 聚合 envelope 字段级校验（rev-3 F4，fail-closed）：
 * - items 数组（元素校验由调用方注入）；
 * - errors 数组，元素 {directory, code} 非空字符串（per-dir isolated 失败）；
 * - authoritativeDirectories 显式 string[]|null（null=全量权威；数组=partial，
 *   仅所列目录权威——F1 partial 语义的依赖锚点，缺失/畸形不得静默当全量）；
 * - discoveryComplete 显式布尔。
 */
function readQpEnvelope<T>(
  body: unknown,
  what: string,
  assertItem: (item: unknown) => void,
): QpEnvelope<T> {
  if (!isRecord(body) || !Array.isArray(body['items'])) {
    throw malformed(`${what} 响应缺 items 数组`)
  }
  for (const item of body['items']) {
    assertItem(item)
  }
  const errors = body['errors']
  if (!Array.isArray(errors)) {
    throw malformed(`${what} envelope.errors 缺失或非数组`)
  }
  for (const err of errors) {
    if (
      !isRecord(err) ||
      typeof err['directory'] !== 'string' ||
      err['directory'] === '' ||
      typeof err['code'] !== 'string' ||
      err['code'] === ''
    ) {
      throw malformed(`${what} envelope.errors[] 元素缺非空 directory/code 字符串`)
    }
  }
  const authDirs = body['authoritativeDirectories']
  if (authDirs === null) {
    // 全量权威（F1 全量替换语义）
  } else if (
    !Array.isArray(authDirs) ||
    !authDirs.every((d) => typeof d === 'string' && d !== '')
  ) {
    throw malformed(`${what} envelope.authoritativeDirectories 非 string[]|null`)
  }
  if (typeof body['discoveryComplete'] !== 'boolean') {
    throw malformed(`${what} envelope.discoveryComplete 缺失或非布尔`)
  }
  return body as unknown as QpEnvelope<T>
}

/** 非空字符串校验（条目必填字段）。 */
function requireNonEmptyString(item: Record<string, unknown>, field: string, what: string): void {
  if (typeof item[field] !== 'string' || item[field] === '') {
    throw malformed(`${what} 缺非空 ${field}`)
  }
}

/**
 * question 条目（rev-3 F4 字段级）：对象 + id/sessionID/directory 非空 +
 * questions 数组且逐 Info{question 非空字符串, header? 字符串, options 数组且逐
 * Option{label 非空字符串, description? 字符串}, multiple?/custom? 布尔}；
 * tool? 宽松（shape 不校验——上游动态字段）。
 * （对照 schema/src/v1/question.ts:15-40 Option/Info/Request。）
 */
function assertQuestionEntry(item: unknown): void {
  if (!isRecord(item) || Array.isArray(item)) {
    throw malformed('questions items[] 含非对象元素')
  }
  requireNonEmptyString(item, 'id', 'questions items[] 元素')
  requireNonEmptyString(item, 'sessionID', 'questions items[] 元素')
  requireNonEmptyString(item, 'directory', 'questions items[] 元素')
  if (!Array.isArray(item['questions'])) {
    throw malformed('questions items[] 元素缺 questions 数组')
  }
  const infos = item['questions'] as unknown[]
  for (const rawInfo of infos) {
    if (!isRecord(rawInfo) || Array.isArray(rawInfo)) {
      throw malformed('questions items[] 的 questions[] 含非对象元素')
    }
    if (typeof rawInfo['question'] !== 'string' || rawInfo['question'] === '') {
      throw malformed('questions items[] 的 questions[] 元素缺非空 question')
    }
    if (rawInfo['header'] !== undefined && typeof rawInfo['header'] !== 'string') {
      throw malformed('questions items[] 的 questions[] 元素 header 非字符串')
    }
    for (const flag of ['multiple', 'custom'] as const) {
      if (rawInfo[flag] !== undefined && typeof rawInfo[flag] !== 'boolean') {
        throw malformed(`questions items[] 的 questions[] 元素 ${flag} 非布尔`)
      }
    }
    if (!Array.isArray(rawInfo['options'])) {
      throw malformed('questions items[] 的 questions[] 元素缺 options 数组')
    }
    for (const rawOpt of rawInfo['options'] as unknown[]) {
      if (!isRecord(rawOpt) || Array.isArray(rawOpt)) {
        throw malformed('questions items[] 的 options[] 含非对象元素')
      }
      if (typeof rawOpt['label'] !== 'string' || rawOpt['label'] === '') {
        throw malformed('questions items[] 的 options[] 元素缺非空 label')
      }
      if (rawOpt['description'] !== undefined && typeof rawOpt['description'] !== 'string') {
        throw malformed('questions items[] 的 options[] 元素 description 非字符串')
      }
    }
  }
}

/**
 * permission 条目（rev-3 F4 字段级）：对象 + id/sessionID/directory/permission
 * 非空 + patterns/always 字符串数组 + metadata 对象（tool? 宽松）。
 * （对照 schema/src/v1/permission.ts:29-36 Request。）
 */
function assertPermissionEntry(item: unknown): void {
  if (!isRecord(item) || Array.isArray(item)) {
    throw malformed('permissions items[] 含非对象元素')
  }
  requireNonEmptyString(item, 'id', 'permissions items[] 元素')
  requireNonEmptyString(item, 'sessionID', 'permissions items[] 元素')
  requireNonEmptyString(item, 'directory', 'permissions items[] 元素')
  requireNonEmptyString(item, 'permission', 'permissions items[] 元素')
  for (const listField of ['patterns', 'always'] as const) {
    const list = item[listField]
    if (!Array.isArray(list) || !list.every((v) => typeof v === 'string')) {
      throw malformed(`permissions items[] 元素 ${listField} 非字符串数组`)
    }
  }
  if (!isRecord(item['metadata']) || Array.isArray(item['metadata'])) {
    throw malformed('permissions items[] 元素 metadata 非对象')
  }
}

/** 跨目录 pending question 聚合（GET /slimapi/questions，无参数）。 */
export async function getQuestions(): Promise<QpEnvelope<QuestionEntry>> {
  const response = await qpGet(API_PATHS.questions)
  return readQpEnvelope(await readJsonBody(response, 'questions'), 'questions', assertQuestionEntry)
}

/** 跨目录 pending permission 聚合（GET /slimapi/permissions，无参数）。 */
export async function getPermissions(): Promise<QpEnvelope<PermissionEntry>> {
  const response = await qpGet(API_PATHS.permissions)
  return readQpEnvelope(await readJsonBody(response, 'permissions'), 'permissions', assertPermissionEntry)
}

/* ---------------------------------------------------------------------------
 * B5b-3（PHASE-5 L7）：/file 通路
 * v3-contract §10.a file 组：GET /slimapi/file/raw 是 directory 消费集路由
 * （FileQuery 族——directory 以 query 承载；P5 起取代 legacy /file/content
 * JSON 信封通道）。
 * -------------------------------------------------------------------------
 */

/** P5（slimapi 4.11.0）：/file/raw 裸字节直读路由——省 base64 4/3 膨胀（约 -25% 传输）。
 *  markdown 链接 href 的唯一放行形态（renderer 白名单同源）；legacy
 *  /file/content JSON 信封通道已随批次⑥ FileBrowseDialog 迁移整链拆除。 */
export const FILE_RAW_PATH = '/slimapi/file/raw'

/**
 * 文件裸字节链接 href（批次⑥自 /file/content 迁移）：产出 query 形态
 * `/slimapi/file/raw?path=<enc>&v=4&directory=<enc>`（与 getFileRaw 实际 wire
 * 同形——path/v=4/directory；v=4 使直开导航（新标签页/中键）命中服务端，
 * 点击拦截路径 parseFileContentHref 同规反解）。raw 响应 Content-Type 保真，
 * 浏览器原生渲染/下载。显式双 encodeURIComponent（不用 toQueryString/
 * URLSearchParams——其保留字符编码集不同，`&`/`=`/空格 会被编成 + 形态；
 * 此处要求 href 与 renderer 白名单、fileUrl 自身可逆解析严格同源）。
 */
export function fileUrl(directory: string, path: string): string {
  return `${FILE_RAW_PATH}?path=${encodeURIComponent(path)}&v=4&directory=${encodeURIComponent(directory)}`
}

/** path 参数安全前置校验（与 renderer.ts isAllowedFileContentLink 同规，防御纵深）：
 *  dot-segment（含拆段后 `.`/`..`）、反斜杠段分隔、前导 `/` 绝对路径逃逸一律拒绝。
 *  op = 调用方端点名（错误消息归属，批次⑤ C.1 参数化）。 */
function assertSafeFilePath(path: string, op: string): void {
  if (path === '') {
    throw new TypeError(`${op}: path 不得为空`)
  }
  if (path.includes('\\') || path.startsWith('/')) {
    throw new ApiError({
      code: 'invalid_file_path',
      message: `文件路径包含非法形态（绝对路径/反斜杠）：${path}`,
      httpStatus: 0,
    })
  }
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new ApiError({
      code: 'invalid_file_path',
      message: `文件路径包含 dot-segment（不允许 ../ 逃逸）：${path}`,
      httpStatus: 0,
    })
  }
}

/**
 * 拉取文件裸字节（GET /slimapi/file/raw?v=4&directory=&path=，P5 slimapi 4.11.0）。
 * 响应为裸 bytes（非 JSON 信封）：**返回裸 Response**，由调用方自行 .blob()/.text()
 * 消费；Content-Type 由服务端按文件真实 MIME 保真下发（非法/未知回退
 * application/octet-stream，type=text 按 text/plain）。错误面与既有 GET 端点
 * 完全一致（modeGet 无 etagKey 通道：非 2xx 经 apiErrorFromResponse 统一抛
 * ApiError——上游 4xx verbatim 透传（413 response_too_large / 403），502
 * raw_decode_failed / 503 upstream_unavailable 按错误体解析）。
 * 下载为一次性消费：不带 etagKey（不发 If-None-Match，304 无意义）；413 就地
 * 报错，不回退 /file/content（无兼容包袱决策）。
 */
export async function getFileRaw(directory: string, path: string): Promise<Response> {
  if (directory === '') {
    throw new TypeError('getFileRaw: directory 不得为空')
  }
  assertSafeFilePath(path, 'getFileRaw')
  return await modeGet({
    path: FILE_RAW_PATH,
    query: [['path', path]],
    directory,
  })
}

/**
 * fileUrl 域反解（终审 F2：MessageView 点击拦截用）——href → 业务参数。
 * 严格规范：同源 + pathname 归一化（decode + 去空白/控制符 + dot-segment）后严格
 * 等于 /slimapi/file/raw（大小写敏感，与 renderer 白名单同规）+ query 携带
 * v=4 与非空 directory/path 且 path 无 dot-segment/反斜杠/前导斜杠。
 * 非 DOM 环境或任一不中 → null（调用方不拦截，放行默认行为）。
 */
export function parseFileContentHref(href: string): { directory: string; path: string } | null {
  if (typeof document === 'undefined' || !document.location) return null
  let parsed: URL
  try {
    parsed = new URL(href, document.location.href)
  } catch {
    return null
  }
  if (parsed.origin !== document.location.origin) return null // 跨 origin 一律不认
  let pathname = parsed.pathname
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // 畸形 % 序列按原样判定 → 与规范路径必然不等 → 不拦截
  }
  const normalized = pathname
    .replace(/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\ufeff]/g, '')
    .replace(/^\/+/, '')
  // dot-segment 归一化（renderer 同款语义：`\` 视作段分隔符，超根 `..` 忽略）
  const segs: string[] = []
  for (const seg of normalized.replace(/\\/g, '/').split('/')) {
    if (seg === '.') continue
    if (seg === '..') {
      if (segs.length > 1) segs.pop()
      continue
    }
    segs.push(seg)
  }
  const joined = segs.join('/')
  if (`/${joined}` !== FILE_RAW_PATH) return null
  const directory = parsed.searchParams.get('directory')
  const path = parsed.searchParams.get('path')
  if (parsed.searchParams.get('v') !== '4') return null // 与 renderer gate 同规（直开导航需 v=4）
  if (directory === null || directory === '' || path === null || path === '') return null
  if (path.includes('\\') || path.startsWith('/')) return null
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  return { directory, path }
}

/**
 * M1 只读端点层（mvp-plan §6.2 v3-first 双模）——真实现。
 *
 * 模式判定 detectApiMode()（启动一次，模块级缓存；失败不缓存，可重试）：
 * 裸 GET /slimapi/versions，**无任何头**（契约 §2/§3：该端点无条件豁免选择器
 * 与版本头门禁——否则鸡生蛋）：
 * - 200 + 形状严格校验（rev4 §3：current 整数、available 唯一升序 number 整数数组；
 *   '3' 字符串/3.5/null/重复/乱序一律 reject，畸形 200 不得误判 v3）后 available 含 3
 *   → 计算 selectedWireVersion 最高交集并进入 v3（ModeInfo 携带完整 versions 体）
 * - 200 + 无交集且 available 全部 ≤3 → v2，selectedWireVersion=2（legacy 降级）
 * - 200 + 仅有 >3 版本 → unsupported_version fail-closed，不静默降级 v2
 * - 404（thin_route_not_found 或 FastAPI 默认体）→ v2
 * - 400 code=version_required → v2（生产实测：v1.6.0 门禁中间件先于路由拒裸请求）
 * - 其余（网络错/5xx/其它 4xx/畸形 200）→ reject fail-closed
 *
 * v3 请求形态（契约 rev3 §1/§2/§5 [冻结]）：query ?v=<selectedWireVersion> + ?directory=（消费集端点），
 * 头仅 X-Client-Name/X-Client-Version——**不发 X-Slimapi-Version**（v3 语义下该头被
 * 忽略，但避免矛盾头的前向风险；client.ts 的 apiRequest/buildApiHeaders 会强注版本
 * 头，故 v3 请求走内部裸 fetch + 导入常量自组头）。
 * v2 请求形态：复用 client.ts apiRequest（X-Slimapi-Version: 2 + X-Opencode-Directory）。
 *
 * envelope 形状按契约 rev4 §4 [冻结]（与任务简报所引旧草案不同，防御性兼容两者）：
 * - messages v3：{items, nextCursor}——nextCursor 须显式 string|null（缺失/空串/其它
 *   类型 → reject）；complete 仅类型检查（出现须为布尔），值不采用，
 *   complete ≡ nextCursor===null（推导为准）
 * - sessions v3：{items, complete}——complete 须显式布尔（缺失/非布尔 → reject）；
 *   旧草案 nextCursor 字段宽容（仅类型检查 string|null，值不采用）
 * - sessions/status v3：**不 envelope 化**（裸 Record）；兼容旧草案 envelope 及
 *   items 歧义形态（Record / [{sid,…}] / [{sessionID,…}]）防御性归一；归一后逐条目
 *   type ∈ {busy,idle,retry} 强校验（F3）
 * - directories：两模式同形 {items, discoveryComplete}（v2 冻结契约，非 v3 草案端点）
 *
 * ETag 条件请求（v3-traffic-plan Task 1）：getSessions / getSessionStatus /
 * getMessages 经 modeGet 条件通道带 If-None-Match；缓存的是「版本归一 +
 * envelope 校验之后」的规范化结果（见 etagCache.ts）。不手工设置
 * Accept-Encoding（浏览器/运行时自管）。
 */
import type {
  ApiMode,
  AgentEntry,
  CommandEntry,
  CreatedSession,
  DirectoryEntry,
  LegacyEntry,
  LegacyContent,
  MessageSkeleton,
  Page,
  PermissionEntry,
  PermissionReplyValue,
  PromptAck,
  ProviderEntry,
  QpEnvelope,
  QuestionEntry,
  SessionSkeleton,
  SessionStatusEntry,
  SessionTokenColumns,
  SessionsPage,
  TextPromptInput,
  VersionsResponse,
  VersionCapabilities,
  V4CapabilityKey,
  ExpandCategory,
  ExpandFragmentResponse,
} from './protocol'
import {
  API_PATHS,
  V2_HEADERS,
  V3_ENVELOPE,
  V3_QUERY,
  V3_WIRE_VERSION,
  V4_QUERY,
  CLIENT_SUPPORTED_WIRE,
  VERSIONS_FIELDS,
  messageFullPath,
  messagesPath,
  sessionChildrenPath,
  sessionPath,
  wireVersionParam,
} from './protocol'
import {
  ApiError,
  buildApiHeaders,
  CLIENT_NAME,
  CLIENT_VERSION,
  NETWORK_ERROR_CODE,
  apiErrorFromResponse,
  apiRequest,
  isRecord,
} from './client'
import {
  cacheKey,
  invalidate,
  lookup,
  peekGeneration,
  peekGlobalGeneration,
  store,
  type EtagSnapshot,
} from './etagCache'

/** 客户端侧 fail-closed 错误码：2xx 但响应体不符合契约形状。 */
const MALFORMED_RESPONSE_CODE = 'malformed_response'

/** 启动模式判定（mvp-plan §6 冷启动步骤 0）。裸 GET /slimapi/versions，无任何头/query。 */
export interface ModeInfo {
  mode: ApiMode
  /** 请求级统一 wire 版本；所有 HTTP/SSE 端点必须跟随此值。 */
  selectedWireVersion: number
  /** v3 模式下携带完整 versions 响应（capabilities 供 feature-detection）；v2 模式为 undefined。 */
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

/**
 * 读取已完成协商的缓存模式（同步、无探测副作用）。consumer（composable）
 * 只跟随启动协商结果，不自行触发探测——未协商（null）时调用方走 legacy 语义。
 */
export function getCachedMode(): ModeInfo | null {
  return cachedMode
}

/** v4-adoption T1：global sessions 是否激活——selectedWireVersion=4 且协商时
 *  capabilities["4"].globalSessions===true（双保险：协商层已保证，此处兜底
 *  cachedMode 竞态下的行为一致性）。 */
export function isGlobalSessionsMode(): boolean {
  const mode = cachedMode
  if (mode === null || mode.mode !== 'v3') {
    return false
  }
  return v4FeatureEnabled(mode.selectedWireVersion, mode.versions?.[VERSIONS_FIELDS.capabilities], 'globalSessions')
}

async function probeApiMode(): Promise<ModeInfo> {
  const response = await bareFetch(API_PATHS.versions)
  if (response.status === 404) {
    return { mode: 'v2', selectedWireVersion: 2 }
  }
  if (response.ok) {
    const body = await readJsonBody(response, 'versions')
    if (!isRecord(body)) {
      throw malformed('versions 响应非对象')
    }
    // rev4 §3 严格校验（rev-gpt F1）：current 整数；available 为唯一升序 number
    // 整数数组——'3' 字符串 / 3.5 / null / 重复 / 乱序一律畸形，禁止 Number()
    // 宽容转换（畸形 200 不得误判 v3）。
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
    // {current:2,available:[3]} 一律畸形，不得判 v3/v2。
    if (!available.includes(current)) {
      throw malformed('versions.current 不在 available 中（违反 current ∈ available 不变量）')
    }
    // T1 协商门闩（v4-adoption-plan）：选 4 需 available 含 4 且
    // capabilities["4"].globalSessions===true；门闩不满足时若可用 3 则降回 3
    // （杜绝 UI 半激活），无 3 可降 → 沿用既有 fail-closed 路径。
    const capabilities = isRecord(body[VERSIONS_FIELDS.capabilities])
      ? (body[VERSIONS_FIELDS.capabilities] as Record<string, VersionCapabilities>)
      : undefined
    let selectedWireVersion = selectWireVersion(CLIENT_SUPPORTED_WIRE, available)
    if (selectedWireVersion === 4 && !v4FeatureEnabled(4, capabilities, 'globalSessions')) {
      selectedWireVersion = available.includes(V3_WIRE_VERSION) ? V3_WIRE_VERSION : null
    }
    if (selectedWireVersion !== null) {
      return {
        mode: 'v3',
        selectedWireVersion,
        versions: body as unknown as VersionsResponse,
      }
    }
    if (available.every((version) => version <= 3)) {
      return { mode: 'v2', selectedWireVersion: 2 }
    }
    throw new ApiError({
      code: 'unsupported_version',
      message: `sidecar wire 版本无交集 available=${JSON.stringify(available)} 客户端支持 ${JSON.stringify(CLIENT_SUPPORTED_WIRE)}`,
      httpStatus: response.status,
    })
  }
  if (response.status === 400) {
    const error = await apiErrorFromResponse(response)
    if (error.code === 'version_required') {
      return { mode: 'v2', selectedWireVersion: 2 }
    }
    throw error
  }
  throw await apiErrorFromResponse(response)
}

/* ---------------------------------------------------------------------------
 * 按模式发 GET（业务 query 参数两模式同名同形；版本标识与 directory 的承载形式分叉）
 * ------------------------------------------------------------------------- */

interface ModeGetRequest {
  path: string
  /** 业务 query（模式无关的参数名，如 search/roots/limit/start/before）。 */
  query?: Array<[string, string]>
  /** 工作目录：v2 → X-Opencode-Directory 头；v3 → ?directory= query（契约 §5）。 */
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

/** 按模式发 GET（可选 If-None-Match——标准头，v2 经 apiRequest 透传、v3 走 bareFetch）。 */
async function issueModeGet(mode: ModeInfo, req: ModeGetRequest, inm?: string): Promise<Response> {
  const business = req.query ?? []
  if (mode.mode === 'v2') {
    return await apiRequest(req.path + toQueryString(business), {
      directory: req.directory,
      ...(inm === undefined ? {} : { headers: { 'If-None-Match': inm } }),
    })
  }
  // micro-PR URL 收敛：?v= 统一经 wireVersionParam（B5a-1 起传 selectedWireVersion）。
  const params: Array<[string, string]> = [
    ...business,
    wireVersionParam(mode.selectedWireVersion),
  ]
  if (req.directory) {
    params.push([V3_QUERY.directory, req.directory])
  }
  const headers: Record<string, string> = {
    'X-Client-Name': CLIENT_NAME,
    'X-Client-Version': CLIENT_VERSION,
  }
  if (inm !== undefined) {
    headers['If-None-Match'] = inm
  }
  return await bareFetch(req.path + toQueryString(params), headers)
}

/**
 * 按模式发 GET。不带 etagKey → 原有语义（非 2xx 一律 ApiError），返回裸 Response。
 * 带 etagKey → 条件通道（Task 1）：lookup 命中注入 If-None-Match；304 不抛错，
 * 返回该次 lookup 捕获的 matched 快照（不得二次按 key 查——防淘汰竞态配错 body）；
 * 304 且无 matched（缓存被淘汰/失效的竞态）→ 无 INM 防御重发一次，仍 304 走
 * 通用 !ok 语义抛 ApiError。
 */
async function modeGet(mode: ModeInfo, req: ModeGetRequest): Promise<Response>
async function modeGet(mode: ModeInfo, req: ModeGetRequest & { etagKey: string }): Promise<ModeGetResult>
async function modeGet(
  mode: ModeInfo,
  req: ModeGetRequest & { etagKey?: string },
): Promise<Response | ModeGetResult> {
  if (req.etagKey === undefined) {
    const response = await issueModeGet(mode, req)
    if (!response.ok) {
      throw await apiErrorFromResponse(response)
    }
    return response
  }
  const key = req.etagKey
  const matched = lookup<unknown>(key)
  const capturedGeneration = matched !== null ? matched.generation : peekGeneration(key)
  const capturedGlobalGeneration = matched !== null ? matched.globalGeneration : peekGlobalGeneration()
  let response = await issueModeGet(mode, req, matched !== null ? matched.etag : undefined)
  if (response.status === 304) {
    if (matched !== null) {
      return { response, matched, capturedGeneration, capturedGlobalGeneration }
    }
    response = await issueModeGet(mode, req)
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

/** 计算缓存 key 时的 wire 隔离维度：v3 追加 ?v=N（v2 无 wire query，directory 走独立维度）。 */
function withWireParam(
  mode: ModeInfo,
  query: ReadonlyArray<[string, string]>,
): Array<[string, string]> {
  return mode.mode === 'v3' ? [...query, wireVersionParam(mode.selectedWireVersion)] : [...query]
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

/** 目录切换器数据（两模式均 envelope {items, discoveryComplete}，非分页端点）。 */
export async function getDirectories(): Promise<DirectoryEntry[]> {
  const mode = await detectApiMode()
  const response = await modeGet(mode, { path: API_PATHS.directories })
  const body = await readJsonBody(response, 'directories')
  // items 为 v2 冻结字段（非 v3 草案），字面量不借 V3_ENVELOPE。
  if (!isRecord(body) || !Array.isArray(body['items'])) {
    throw malformed('directories 响应缺 items 数组')
  }
  const items = body['items'] as unknown[]
  assertDirectoryEntries(items)
  return items as DirectoryEntry[]
}

/** catalog 数组端点：agent/command 两模式均返回裸 JSON 数组。 */
export async function getAgents(
  directory?: string,
  mode?: ModeInfo,
): Promise<AgentEntry[]> {
  const selectedMode = mode ?? (await detectApiMode())
  const response = await modeGet(selectedMode, { path: API_PATHS.agent, directory })
  const body = await readJsonBody(response, 'agent')
  assertCatalogEntries(body, 'agent')
  return body as AgentEntry[]
}

export async function getCommands(
  directory?: string,
  mode?: ModeInfo,
): Promise<CommandEntry[]> {
  const selectedMode = mode ?? (await detectApiMode())
  const response = await modeGet(selectedMode, { path: API_PATHS.command, directory })
  const body = await readJsonBody(response, 'command')
  assertCatalogEntries(body, 'command')
  return body as CommandEntry[]
}

/** 目录浏览：v3 走 /slimapi/file，v2 走 legacy /file；返回闭合 LegacyEntry 投影。 */
export async function listDir(
  path: string,
  directory: string,
  mode?: ModeInfo,
): Promise<LegacyEntry[]> {
  if (path === '') throw new TypeError('listDir: path 不得为空')
  if (directory === '') throw new TypeError('listDir: directory 不得为空')
  const selectedMode = mode ?? (await detectApiMode())
  const response = await modeGet(selectedMode, {
    path: selectedMode.mode === 'v3' ? API_PATHS.file : '/file',
    query: [['path', path]],
    directory,
  })
  return projectLegacyEntries(await readJsonBody(response, 'file list'))
}

/** Provider catalog 安全边界：只构造 UI 所需闭合 DTO，原始响应不离开本函数。 */
export async function getProviders(
  directory: string,
  mode?: ModeInfo,
): Promise<ProviderEntry[]> {
  if (directory === '') throw new TypeError('getProviders: directory 不得为空')
  const selectedMode = mode ?? (await detectApiMode())
  let response: Response
  try {
    response = await modeGet(selectedMode, {
      path: selectedMode.mode === 'v3' ? API_PATHS.providers : '/config/providers',
      directory,
    })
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

/** 子会话列表：实际 thin 路径为 /slimapi/sessions/{sid}/children。 */
export async function getChildren(
  sid: string,
  directory: string,
  mode?: ModeInfo,
): Promise<SessionSkeleton[]> {
  if (sid === '') throw new TypeError('getChildren: sid 不得为空')
  if (directory === '') throw new TypeError('getChildren: directory 不得为空')
  const selectedMode = mode ?? (await detectApiMode())
  const response = await modeGet(selectedMode, {
    path:
      selectedMode.mode === 'v3'
        ? sessionChildrenPath(sid)
        : `/session/${encodeURIComponent(sid)}/children`,
    directory,
  })
  const body = await readJsonBody(response, 'session children')
  if (!Array.isArray(body)) throw malformed('session children 响应非裸数组')
  assertSessionSkeletons(body, 'session children')
  return body as SessionSkeleton[]
}

/** 会话列表查询。v2: bare array + X-Complete 头（无前向 cursor → nextCursor 恒 null）；v3: envelope。 */
export interface SessionsQuery {
  directory?: string
  search?: string
  /** 客户端应显式传 true 排除 subagent/task（v2 契约 §2）。 */
  roots?: boolean
  limit?: number
  /** epoch-ms 时间戳水位 time_updated >= start（非 offset）。 */
  start?: number
  /** B5b-1 v4（§4.1）：parent 过滤——'none' = 仅根会话（承接 v3 roots=true 语义）。 */
  parent?: 'all' | 'none' | 'only'
  /** B5b-1 v4（§4.1）：keyset 翻页游标（上一页 nextCursor；真实前向游标）。 */
  cursor?: string
  /** B5b-1 v4（§4.1）：archived 三态（缺省 omit）。 */
  archived?: 'omit' | 'only' | 'all'
}

/** v4 全局列表 limit 域（§4.1：1..500；缺省取 500——工单 B5b-1 ①）。 */
const V4_SESSIONS_LIMIT_MAX = 500

export async function getSessions(q: SessionsQuery): Promise<SessionsPage> {
  const mode = await detectApiMode()
  // B5b-1：协商选 v4 且 globalSessions 能力键 true → v4 全局列表形态。
  // **绝不携带 directory**（v4 收 directory → 400 directory_retired_in_v4），
  // 也不发 roots/start（v4 收 → 422）——query 白名单从零构造。
  // 缺键 = 该功能 fail-closed（F4：禁用 + UI 提示，不发请求——[4] 无 v3 通道；
  // available 含 3 时经整体版本重协商降回 v3，非 per-feature 混发）。
  if (mode.mode === 'v3' && mode.selectedWireVersion === 4) {
    if (
      !v4FeatureEnabled(
        mode.selectedWireVersion,
        mode.versions?.capabilities,
        'globalSessions',
      )
    ) {
      throw new ApiError({
        code: 'v4_feature_disabled',
        message: 'v4 全局会话列表能力未开放（globalSessions 缺失或非 true，F4 fail-closed）',
        httpStatus: 503,
        fields: { feature: 'globalSessions' },
      })
    }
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
    const etagKey = cacheKey(API_PATHS.sessions, withWireParam(mode, query))
    const got = await modeGet(mode, { path: API_PATHS.sessions, query, etagKey })
    if (got.response.status === 304) {
      return etagSnapshotBody<SessionsPage>(got.matched, 'sessions（v4）')
    }
    const body = await readJsonBody(got.response, 'sessions（v4）')
    // fail-closed 校验（§4.1，仓库同款风格）：items 数组（assertSessionSkeletons
    // 同规）+ nextCursor 显式 string|null（真实 keyset 游标）+ complete 显式
    // boolean + degraded 出现须为 true。400 invalid_cursor / 503
    // auxiliary_unavailable 经 modeGet 内 apiErrorFromResponse 抛 ApiError。
    if (!isRecord(body) || !Array.isArray(body[V3_ENVELOPE.items])) {
      throw malformed('sessions（v4）响应缺 items 数组')
    }
    const items = body[V3_ENVELOPE.items] as unknown[]
    assertSessionSkeletons(items, 'sessions（v4）')
    const skeletons = items as SessionSkeleton[]
    for (const item of skeletons) applyV4TokenColumns(item)
    const nextCursor = requireV3Cursor(body[V3_ENVELOPE.nextCursor], 'sessions（v4）nextCursor')
    const complete = body[V3_ENVELOPE.complete]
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
  const query: Array<[string, string]> = []
  if (typeof q.search === 'string' && q.search !== '') {
    query.push(['search', q.search])
  }
  if (q.roots === true) {
    query.push(['roots', 'true'])
  }
  if (typeof q.limit === 'number' && Number.isFinite(q.limit)) {
    query.push(['limit', String(q.limit)])
  }
  if (typeof q.start === 'number' && Number.isFinite(q.start)) {
    query.push(['start', String(q.start)])
  }
  const etagKey = cacheKey(API_PATHS.sessions, withWireParam(mode, query), q.directory)
  const got = await modeGet(mode, {
    path: API_PATHS.sessions,
    query,
    directory: q.directory,
    etagKey,
  })
  if (got.response.status === 304) {
    return etagSnapshotBody<SessionsPage>(got.matched, 'sessions')
  }
  const response = got.response
  const body = await readJsonBody(response, 'sessions')
  if (mode.mode === 'v2') {
    if (!Array.isArray(body)) {
      throw malformed('sessions（v2）响应非裸数组')
    }
    assertSessionSkeletons(body, 'sessions（v2）')
    const page: SessionsPage = {
      items: body as SessionSkeleton[],
      nextCursor: null,
      complete: response.headers.get(V2_HEADERS.complete) === 'true',
    }
    cacheEtagResult(etagKey, response, page, got.capturedGeneration, got.capturedGlobalGeneration)
    return page
  }
  // v3（rev4 §4.2）：{items, complete}——complete 须显式布尔（rev-gpt F2：缺失/非
  // 布尔 → reject，不再静默 false）；旧草案 nextCursor 字段宽容（仅类型检查，值不采用）。
  if (!isRecord(body) || !Array.isArray(body[V3_ENVELOPE.items])) {
    throw malformed('sessions（v3）响应缺 items 数组')
  }
  const items = body[V3_ENVELOPE.items] as unknown[]
  assertSessionSkeletons(items, 'sessions（v3）')
  const complete = body[V3_ENVELOPE.complete]
  if (typeof complete !== 'boolean') {
    throw malformed('sessions（v3）complete 缺失或非布尔')
  }
  const draftCursor = body[V3_ENVELOPE.nextCursor]
  if (
    draftCursor !== undefined &&
    !(draftCursor === null || (typeof draftCursor === 'string' && draftCursor !== ''))
  ) {
    throw malformed('sessions（v3）nextCursor 类型非法')
  }
  const page: SessionsPage = {
    items: items as SessionSkeleton[],
    nextCursor: null,
    complete,
  }
  cacheEtagResult(etagKey, response, page, got.capturedGeneration, got.capturedGlobalGeneration)
  return page
}

/**
 * 单会话 skeleton 精拉（micro-PR 预置，B5a-5 digest changed 定向发现消费）：
 * v3 = `GET /slimapi/session/{sid}?v=3&directory=`（F10 read_groups session_single，
 * skeleton_session 投影）；v2 = catch-all legacy `GET /session/{sid}` + directory 头。
 * 200 逐条校验 id/directory 非空（directory 供 B5a-5 移组判定——assertSessionSkeletons
 * 同规 fail-closed）；404/4xx/5xx 由 apiErrorFromResponse 抛 ApiError（调用方按
 * 404→remove / 其余→隔离失败语义处理）。
 */
export async function getSessionSkeleton(
  sid: string,
  opts: { directory?: string } = {},
): Promise<SessionSkeleton> {
  const mode = await detectApiMode()
  // v2 catch-all legacy 无 /slimapi 前缀（与写路径 writePath 同款分叉）。
  const path =
    mode.mode === 'v3'
      ? sessionPath(sid)
      : `/session/${encodeURIComponent(sid)}`
  const response = await modeGet(mode, { path, directory: opts.directory })
  const body = await readJsonBody(response, 'session single')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('session single 响应非对象')
  }
  assertSessionSkeletons([body], 'session single')
  return body as SessionSkeleton
}

/**
 * 会话 busy/idle/retry 状态表。
 * v2: 裸 Record<SessionID, {type, turnIncarnation?, turn?}>；
 * v3（rev4 §4.3）: **不 envelope 化**，同为裸 Record——防御性归一兼容旧草案
 * envelope 及 items 歧义形态（Record / [{sid,…}] / [{sessionID,…}]）；
 * 归一后逐条目 type 强校验（F3：∈ {busy,idle,retry}，非法/缺失 reject）。
 */
export async function getSessionStatus(): Promise<Record<string, SessionStatusEntry>> {
  const mode = await detectApiMode()
  const etagKey = cacheKey(API_PATHS.sessionsStatus, withWireParam(mode, []))
  const got = await modeGet(mode, { path: API_PATHS.sessionsStatus, etagKey })
  if (got.response.status === 304) {
    return etagSnapshotBody<Record<string, SessionStatusEntry>>(got.matched, 'sessions/status')
  }
  const body = await readJsonBody(got.response, 'sessions/status')
  const normalized = normalizeStatusMap(body)
  cacheEtagResult(etagKey, got.response, normalized, got.capturedGeneration, got.capturedGlobalGeneration)
  return normalized
}

/** 骨架消息页（升序）。v2: bare array + X-Next-Cursor；v3: envelope。 */
export interface MessagesQuery {
  /** 向旧方向翻页游标（来自上一页 nextCursor / X-Next-Cursor）。 */
  before?: string
  limit?: number
  mode?: 'merged'
  directory?: string
}

export async function getMessages(sid: string, q?: MessagesQuery): Promise<Page<MessageSkeleton>> {
  const query: Array<[string, string]> = []
  if (typeof q?.before === 'string' && q.before !== '') {
    query.push(['before', q.before])
  }
  if (typeof q?.limit === 'number' && Number.isFinite(q.limit)) {
    query.push(['limit', String(q.limit)])
  }
  if (q?.mode === 'merged') {
    query.push(['mode', 'merged'])
  }
  const mode = await detectApiMode()
  const etagKey = cacheKey(messagesPath(sid), withWireParam(mode, query), q?.directory)
  const got = await modeGet(mode, {
    path: messagesPath(sid),
    query,
    directory: q?.directory,
    etagKey,
  })
  if (got.response.status === 304) {
    return etagSnapshotBody<Page<MessageSkeleton>>(got.matched, 'messages')
  }
  const response = got.response
  const body = await readJsonBody(response, 'messages')
  if (mode.mode === 'v2') {
    if (!Array.isArray(body)) {
      throw malformed('messages（v2）响应非裸数组')
    }
    assertMessageSkeletons(body, 'messages（v2）')
    const nextCursor = readCursor(response.headers.get(V2_HEADERS.nextCursor))
    const page: Page<MessageSkeleton> = {
      items: body as MessageSkeleton[],
      nextCursor,
      complete: nextCursor === null,
    }
    cacheEtagResult(etagKey, response, page, got.capturedGeneration, got.capturedGlobalGeneration)
    return page
  }
  // v3（rev4 §4.1）：{items, nextCursor}——nextCursor 须显式 string|null（rev-gpt F2：
  // 缺失/空串/其它类型 → reject）；complete 仅类型检查（出现须为布尔），值不采用，
  // complete ≡ nextCursor===null（推导为准，与显式 complete 矛盾不报错）。
  if (!isRecord(body) || !Array.isArray(body[V3_ENVELOPE.items])) {
    throw malformed('messages（v3）响应缺 items 数组')
  }
  const items = body[V3_ENVELOPE.items] as unknown[]
  assertMessageSkeletons(items, 'messages（v3）')
  const nextCursor = requireV3Cursor(body[V3_ENVELOPE.nextCursor], 'messages（v3）nextCursor')
  const rawComplete = body[V3_ENVELOPE.complete]
  if (rawComplete !== undefined && typeof rawComplete !== 'boolean') {
    throw malformed('messages（v3）complete 非布尔')
  }
  const page: Page<MessageSkeleton> = {
    items: items as MessageSkeleton[],
    nextCursor,
    complete: nextCursor === null,
  }
  cacheEtagResult(etagKey, response, page, got.capturedGeneration, got.capturedGlobalGeneration)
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
  const mode = await detectApiMode()
  const response = await modeGet(mode, { path: messageFullPath(sid, mid), directory })
  const body = await readJsonBody(response, 'message full')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('message full 响应非对象')
  }
  assertMessageSkeleton(body, 'message full')
  return body as MessageSkeleton
}

/**
 * Fetch one slimapi 3.1.0 expand fragment. Expand is v3-only: an explicitly
 * selected v2 mode fails before issuing a request rather than silently using
 * the legacy /full path.
 */
export async function getExpand<C extends ExpandCategory>(
  sessionId: string,
  category: C,
  messageId: string,
  partId?: string,
  opts: { directory?: string; mode?: ApiMode; wireVersion?: number } = {},
): Promise<ExpandFragmentResponse<C>> {
  const selectedMode = opts.mode
    ? {
        mode: opts.mode,
        selectedWireVersion: opts.mode === 'v3' ? opts.wireVersion ?? V3_WIRE_VERSION : 2,
      }
    : await detectApiMode()
  if (selectedMode.mode === 'v2') {
    throw new ApiError({
      code: 'unsupported_version',
      message: 'expand 片段端点仅支持 v3（slimapi 3.1.0）',
      httpStatus: 400,
      fields: { supported: [3] },
    })
  }

  const path = `${messagesPath(sessionId)}/expand/${encodeURIComponent(category)}/${encodeURIComponent(messageId)}${
    partId === undefined ? '' : `/${encodeURIComponent(partId)}`
  }`
  const response = await modeGet(selectedMode, { path, directory: opts.directory })
  const body = await readJsonBody(response, 'expand fragment')
  assertExpandFragment(body, category, messageId, partId)
  return body as ExpandFragmentResponse<C>
}

/* ---------------------------------------------------------------------------
 * 归一 helpers
 * ------------------------------------------------------------------------- */

/** cursor 归一（v2 响应头）：非空字符串 → 值；否则 null（缺头/空串 = 无游标）。 */
function readCursor(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' ? raw : null
}

/** v3 envelope cursor 严格解析（rev-gpt F2）：显式非空 string 或显式 null；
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
 *  投影必含 id；v2-contract.md:55 每条目必带 directory——缺失/空 → fail-closed，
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

/** Provider raw response → 闭合 DTO；错误消息不拼接 raw 值，避免敏感字段进入 ApiError。 */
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
    if (!isRecord(rawModels) || Array.isArray(rawModels)) {
      throw malformed('providers[] 元素 models 非对象')
    }
    const models = Object.values(rawModels).map((model) => {
      if (!isRecord(model) || Array.isArray(model)) {
        throw malformed('providers[].models 含非对象元素')
      }
      const modelId = model['id']
      const modelName = model['name']
      const limit = model['limit']
      if (typeof modelId !== 'string' || modelId === '') {
        throw malformed('providers[].models 元素缺非空 id')
      }
      if (typeof modelName !== 'string' || modelName === '') {
        throw malformed('providers[].models 元素缺非空 name')
      }
      if (
        !isRecord(limit) ||
        typeof limit['context'] !== 'number' ||
        !Number.isFinite(limit['context'])
      ) {
        throw malformed('providers[].models 元素缺有限数值 limit.context')
      }
      return { id: modelId, name: modelName, limit: { context: limit['context'] } }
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

/**
 * sessions/status 形态归一：
 * 裸 Record（v2 / v3 rev4）→ 直通；顶层数组 / envelope.items 数组（旧草案歧义）
 * → 折叠为 Record；envelope.items 为 Record → 直通；其余 → reject fail-closed。
 * 归一后逐条目强校验（F3）：entry 须为对象且 type ∈ {busy,idle,retry}，
 * 缺失/非法 → reject fail-closed（裸 Record 与数组折叠同规）。
 */
function normalizeStatusMap(body: unknown): Record<string, SessionStatusEntry> {
  let map: Record<string, SessionStatusEntry>
  if (Array.isArray(body)) {
    map = foldStatusEntries(body)
  } else if (!isRecord(body)) {
    throw malformed('sessions/status 响应非对象')
  } else if (body[V3_ENVELOPE.items] !== undefined) {
    // 旧草案 envelope 形态防御（rev4 §4.3 已不 envelope 化）；JSON 无 undefined 值。
    const items = body[V3_ENVELOPE.items]
    if (Array.isArray(items)) {
      map = foldStatusEntries(items)
    } else if (isRecord(items)) {
      map = items as Record<string, SessionStatusEntry>
    } else {
      throw malformed('sessions/status envelope.items 形态不可识别')
    }
  } else {
    map = body as Record<string, SessionStatusEntry>
  }
  assertStatusEntries(map)
  return map
}

/** F3：逐条目校验 type ∈ {busy,idle,retry}（SessionStatusEntry.type 合法值域）。 */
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

/** [{sid,…}] / [{sessionID,…}] → Record<SessionID, entry>（剥离 id 键，保留其余字段）。 */
function foldStatusEntries(items: unknown[]): Record<string, SessionStatusEntry> {
  const out: Record<string, SessionStatusEntry> = {}
  for (const item of items) {
    if (!isRecord(item)) {
      throw malformed('sessions/status items[] 元素非对象')
    }
    const id =
      typeof item['sid'] === 'string' && item['sid'] !== ''
        ? item['sid']
        : typeof item['sessionID'] === 'string' && item['sessionID'] !== ''
          ? item['sessionID']
          : undefined
    if (id === undefined) {
      throw malformed('sessions/status items[] 元素缺 sid/sessionID')
    }
    const entry: Record<string, unknown> = { ...item }
    delete entry['sid']
    delete entry['sessionID']
    // 未知字段保留（type 由 assertStatusEntries 强校验），故经 unknown 转换
    out[id] = entry as unknown as SessionStatusEntry
  }
  return out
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
 * M2 写路径（v2 catch-all / v3 §10.b 收编路由，双模）。
 *
 * 契约事实（v3-contract.md rev11 §2/§8/§10.b [冻结] + v2-contract.md:60/:62
 * + opencode-src v1.18.16 + proxy.py:107-165 + versioning.py:32-57）：
 * - v3：写路径 = §10.b 收编路由（legacy 路径 + `/slimapi` 前缀），`?v=<selectedWireVersion>` +
 *   `?directory=` query（12 写端点 directory 全消费），零 X-Slimapi-Version /
 *   X-Opencode-Directory 头（X-Client-* 照发）。「不存在 v3 形态 catch-all」。
 * - v2：catch-all 盲转 legacy 路径（无 /slimapi 前缀）+ `X-Opencode-Directory`
 *   头；版本门禁仅作用 /slimapi/**（versioning.py），catch-all 不查——常量头
 *   照发（access log 归因一致）。**q/p 应答同带 directory 头**：上游 /question、
 *   /permission 均 per-Location 路由（WorkspaceRoutingMiddleware），v2-contract
 *   :60/:62「应答仍走 catch-all + X-Opencode-Directory」——directory 取卡片
 *   条目携带值（mvp-plan §6.1 红线），不带会打到 sidecar 默认目录实例 → 404。
 * - 错误两级制（§10）：2xx/4xx 状态码+body 逐字透传（ApiError 正常解析平坦
 *   code）；上游 5xx/网络 → 503 upstream_unavailable；413 response_too_large；
 *   写路径不占 transform 池（无 transform_busy）。Retry-After 头透传集合内。
 * - permissionReply v3 路径含 sid：`/slimapi/session/{sid}/permissions/{pid}`
 *   （§10.b #9 respondPermission；上游 session.ts:101/:395）；v2 走上游
 *   permission 组 legacy `POST /permission/{pid}/reply`（permission.ts:31）。
 * ------------------------------------------------------------------------- */

interface ModePostRequest {
  /** legacy 路径（v2 catch-all 形态，sid/qid/pid 已编码）；v3 自动加 /slimapi 前缀。 */
  legacyPath: string
  /** 工作目录（§6.1：session 写取会话 directory；q/p 写取卡片 directory）。 */
  directory: string
  /** JSON body（undefined = 无 body，如 questionReject）。 */
  body?: unknown
}

type WriteMethod = 'POST' | 'PATCH' | 'DELETE'

interface ModeWriteRequest extends ModePostRequest {
  method: WriteMethod
}

/** v3 = §10.b 收编路由（legacy + /slimapi 前缀）；v2 = catch-all legacy 路径。 */
function writePath(mode: ApiMode, legacyPath: string): string {
  return mode === 'v3' ? `/slimapi${legacyPath}` : legacyPath
}

/**
 * 写/聚合读端点保留历史 ApiMode 入参；启动已完成协商时跟随其选定版本，
 * 直接注入 v3 的旧调用点则沿用 B5a 默认 3，避免改变公开签名与 URL 形态。
 */
async function selectedWireVersionForMode(mode: ApiMode): Promise<number> {
  if (mode === 'v2') return 2
  if (modePromise) {
    const detected = await modePromise
    if (detected.mode === mode) return detected.selectedWireVersion
  }
  return V3_WIRE_VERSION
}

async function modeWrite(mode: ApiMode, req: ModeWriteRequest): Promise<Response> {
  // rev-3 F2：空目录 fail-closed——v2 会静默退回无目录头（buildApiHeaders 跳过 ''）、
  // v3 会显式发 directory=，同一参数双模路由语义不一致；§6.1 写路径必带资源目录。
  if (typeof req.directory !== 'string' || req.directory === '') {
    throw new TypeError(
      `write path requires a non-empty directory (§6.1 resource directory binding), got: ${JSON.stringify(req.directory)}`,
    )
  }
  let response: Response
  const path = writePath(mode, req.legacyPath)
  if (mode === 'v2') {
    const headers: Record<string, string> = buildApiHeaders({ directory: req.directory })
    if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    response = await writeFetch(path, req.method, headers, req.body)
  } else {
    const params = new URLSearchParams()
    params.set(...wireVersionParam(await selectedWireVersionForMode(mode)))
    params.set(V3_QUERY.directory, req.directory)
    const headers: Record<string, string> = {
      'X-Client-Name': CLIENT_NAME,
      'X-Client-Version': CLIENT_VERSION,
    }
    if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    response = await writeFetch(`${path}?${params.toString()}`, req.method, headers, req.body)
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return response
}

async function modePost(mode: ApiMode, req: ModePostRequest): Promise<Response> {
  return modeWrite(mode, { ...req, method: 'POST' })
}

/** method-aware 写 fetch：网络错误映射 ApiError network_error（与 client.ts 同款语义）。 */
async function writeFetch(
  url: string,
  method: WriteMethod,
  headers: Record<string, string>,
  body: unknown,
): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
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
  mode: ApiMode = 'v2',
  archived: number | null = Date.now(),
): Promise<CreatedSession> {
  if (sid === '') throw new TypeError('archiveSession: sid 不得为空')
  if (archived !== null && !Number.isFinite(archived)) {
    throw new TypeError('archiveSession: archived 须为有限数值或 null')
  }
  const response = await modeWrite(mode, {
    method: 'PATCH',
    legacyPath: `/session/${encodeURIComponent(sid)}`,
    directory,
    body: { time: { archived } },
  })
  return readCreatedSession(await readLooseJson(response, 'archive session'), 'archive session')
}

/** 删除会话；成功响应体无消费语义（兼容 200 boolean 与 204）。 */
export async function deleteSession(
  sid: string,
  directory: string,
  mode: ApiMode = 'v2',
): Promise<void> {
  if (sid === '') throw new TypeError('deleteSession: sid 不得为空')
  await modeWrite(mode, {
    method: 'DELETE',
    legacyPath: `/session/${encodeURIComponent(sid)}`,
    directory,
  })
}

/** 创建会话；按 Wave 2 最小输入发送 directory。 */
export async function createSession(
  directory: string,
  mode: ApiMode = 'v2',
): Promise<CreatedSession> {
  const response = await modeWrite(mode, {
    method: 'POST',
    legacyPath: '/session',
    directory,
    body: { directory },
  })
  return readCreatedSession(await readLooseJson(response, 'create session'), 'create session')
}

/**
 * 发消息（新工作回合）。v2: POST /session/{sid}/prompt_async + directory 头；
 * v3: POST /slimapi/session/{sid}/prompt_async?v=<selectedWireVersion>&directory=（§10.b #4）。
 * body = PromptPayload（PromptInput omit sessionID，上游 prompt.ts:1499）。
 * ack 逐字透传（动态字段），解析为宽松 Record。
 */
export async function sendPrompt(
  sid: string,
  input: TextPromptInput,
  directory: string,
  mode: ApiMode = 'v2',
): Promise<PromptAck> {
  const response = await modePost(mode, {
    legacyPath: `/session/${encodeURIComponent(sid)}/prompt_async`,
    directory,
    body: input,
  })
  return (await readLooseJson(response, 'prompt_async')) as PromptAck
}

/**
 * 取消当前回合。v2: POST /session/{sid}/abort + directory 头；
 * v3: POST /slimapi/session/{sid}/abort?v=<selectedWireVersion>&directory=（§10.b #5）。
 */
export async function abortSession(
  sid: string,
  directory: string,
  mode: ApiMode = 'v2',
): Promise<unknown> {
  const response = await modePost(mode, {
    legacyPath: `/session/${encodeURIComponent(sid)}/abort`,
    directory,
  })
  return readLooseJson(response, 'abort')
}

/**
 * 应答 pending question（answers 按 question 顺序，每项 = 选中 label 数组——
 * 上游 question.ts:12-16 `{answers: Array(Question.Answer)}`，Answer=Array(String)）。
 * v2: POST /question/{qid}/reply **带 directory 头**（v2-contract :60——上游
 * per-Location 路由，§6.1 取卡片 directory）；
 * v3: POST /slimapi/question/{qid}/reply?v=<selectedWireVersion>&directory=（§10.b #10）。
 */
export async function questionReply(
  qid: string,
  answers: string[][],
  directory: string,
  mode: ApiMode = 'v2',
): Promise<unknown> {
  const response = await modePost(mode, {
    legacyPath: `/question/${encodeURIComponent(qid)}/reply`,
    directory,
    body: { answers },
  })
  return readLooseJson(response, 'question reply')
}

/**
 * 拒绝 pending question（无 body）。v2: POST /question/{qid}/reject + directory 头；
 * v3: POST /slimapi/question/{qid}/reject?v=<selectedWireVersion>&directory=（§10.b #11）。
 */
export async function questionReject(
  qid: string,
  directory: string,
  mode: ApiMode = 'v2',
): Promise<unknown> {
  const response = await modePost(mode, {
    legacyPath: `/question/${encodeURIComponent(qid)}/reject`,
    directory,
  })
  return readLooseJson(response, 'question reject')
}

/**
 * 应答 pending permission（上游 permission-v1.ts:38 Reply ∈ {once,always,reject}；
 * body `{reply, message?}`，permission.ts:11-14）。
 * **v3 路径含 sid**：POST /slimapi/session/{sid}/permissions/{pid}?v=<selectedWireVersion>&directory=
 * （§10.b #9 respondPermission，上游 session.ts:101/:395）——签名因此比任务
 * 简报多 sid 参数；v2: POST /permission/{pid}/reply + directory 头（legacy
 * permission.ts:31，sid 不进路径但保留参数统一双模签名）。
 */
export async function permissionReply(
  sid: string,
  pid: string,
  reply: PermissionReplyValue,
  directory: string,
  message?: string,
  mode: ApiMode = 'v2',
): Promise<unknown> {
  const body: Record<string, unknown> = { reply }
  // rev-3 F1：上游 schema message 为可选 string，合法空串 "" 不得静默丢弃
  if (message !== undefined) {
    body['message'] = message
  }
  const legacyPath =
    mode === 'v3'
      ? `/session/${encodeURIComponent(sid)}/permissions/${encodeURIComponent(pid)}`
      : `/permission/${encodeURIComponent(pid)}/reply`
  const response = await modePost(mode, { legacyPath, directory, body })
  return readLooseJson(response, 'permission reply')
}

/* ---------------------------------------------------------------------------
 * M2 Wave2-Q：q/p 跨目录聚合读端点（v2-contract.md:60/:62）。
 * 显式 mode 参数（与写端点同款）；无业务参数（sidecar 自发现目录）；
 * v2 版本头（apiRequest）/ v3 ?v=<selectedWireVersion> 零版本头（bareFetch + X-Client-*）。
 * 聚合端点不在 directory 消费集——不传 directory。
 * envelope：{items, errors, authoritativeDirectories, discoveryComplete}
 * （routes/questions.py:110-115 / permissions.py:123-127）；errors 为 per-dir
 * 失败（isolated，非整体 fail）——envelope 级不因 errors 非空 reject。
 * ------------------------------------------------------------------------- */

/** 显式 mode 的 GET（无 directory）：v2 → apiRequest（版本头）；v3 → ?v=<selectedWireVersion> 裸头。 */
async function qpGet(path: string, mode: ApiMode): Promise<Response> {
  let response: Response
  if (mode === 'v2') {
    response = await apiRequest(path)
  } else {
    const params = new URLSearchParams()
    params.set(...wireVersionParam(await selectedWireVersionForMode(mode)))
    response = await bareFetch(`${path}?${params.toString()}`, {
      'X-Client-Name': CLIENT_NAME,
      'X-Client-Version': CLIENT_VERSION,
    })
  }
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
export async function getQuestions(mode: ApiMode = 'v2'): Promise<QpEnvelope<QuestionEntry>> {
  const response = await qpGet(API_PATHS.questions, mode)
  return readQpEnvelope(await readJsonBody(response, 'questions'), 'questions', assertQuestionEntry)
}

/** 跨目录 pending permission 聚合（GET /slimapi/permissions，无参数）。 */
export async function getPermissions(mode: ApiMode = 'v2'): Promise<QpEnvelope<PermissionEntry>> {
  const response = await qpGet(API_PATHS.permissions, mode)
  return readQpEnvelope(await readJsonBody(response, 'permissions'), 'permissions', assertPermissionEntry)
}

/* ---------------------------------------------------------------------------
 * B5b-3（PHASE-5 L7）：/file 通路
 * v3-contract §10.a file 组：GET /slimapi/file/content 是 directory 消费集路由
 * （FileQuery 族——directory 以 query 承载，v3/v4 同规）；v2 模式走 legacy
 * /file/content catch-all（directory 进 X-Opencode-Directory 头，modeGet 分叉）。
 * ------------------------------------------------------------------------- */

/** /file 通路 v3 路由（markdown 链接 href 的唯一放行形态，renderer 白名单同源）。 */
export const FILE_CONTENT_PATH = '/slimapi/file/content'
/** v2 catch-all legacy 路径（无 /slimapi 前缀，与 getSessionSkeleton 同款分叉）。 */
const FILE_CONTENT_PATH_V2 = '/file/content'

/**
 * 文件内容链接 href（B5b-3）：产出 query 形态
 * `/slimapi/file/content?directory=<enc>&path=<enc>`。
 * 显式双 encodeURIComponent（不用 toQueryString/URLSearchParams——其保留字符
 * 编码集不同，`&`/`=`/空格 会被编成 + 形态；此处要求 href 与 renderer 白名单、
 * fileUrl 自身可逆解析严格同源）。
 */
export function fileUrl(directory: string, path: string): string {
  return `${FILE_CONTENT_PATH}?directory=${encodeURIComponent(directory)}&path=${encodeURIComponent(path)}`
}

/** path 参数安全前置校验（与 renderer.ts isAllowedFileContentLink 同规，防御纵深）：
 *  dot-segment（含拆段后 `.`/`..`）、反斜杠段分隔、前导 `/` 绝对路径逃逸一律拒绝。 */
function assertSafeFilePath(path: string): void {
  if (path === '') {
    throw new TypeError('getFileContent: path 不得为空')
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
 * 拉取文件内容（GET /slimapi/file/content?v=&directory=&path=，v3；v2 走
 * /file/content + directory 头）。响应为 JSON LegacyContent {type, content}
 * （非原始字节），结构校验 fail-closed：type 仅 "text"|"binary"、content 必须
 * string；encoding/mimeType 出现即须 string（缺失合法——分类降级由 FileViewer 处理）。
 * 4xx 错误体逐字透传为 ApiError（413 response_too_large / 403 directory_not_allowed）。
 */
export async function getFileContent(
  directory: string,
  path: string,
): Promise<LegacyContent> {
  if (directory === '') {
    throw new TypeError('getFileContent: directory 不得为空')
  }
  assertSafeFilePath(path)
  const mode = await detectApiMode()
  const response = await modeGet(mode, {
    path: mode.mode === 'v3' ? FILE_CONTENT_PATH : FILE_CONTENT_PATH_V2,
    query: [['path', path]],
    directory,
  })
  const body = await readJsonBody(response, 'file content')
  if (!isRecord(body) || Array.isArray(body)) {
    throw malformed('file content 响应非对象')
  }
  if (body['type'] !== 'text' && body['type'] !== 'binary') {
    throw malformed('file content type 非 "text"|"binary"')
  }
  if (typeof body['content'] !== 'string') {
    throw malformed('file content 缺 content 字符串')
  }
  for (const optional of ['encoding', 'mimeType'] as const) {
    if (body[optional] !== undefined && typeof body[optional] !== 'string') {
      throw malformed(`file content ${optional} 非字符串`)
    }
  }
  return body as LegacyContent
}

/**
 * fileUrl 域反解（终审 F2：MessageView 点击拦截用）——href → 业务参数。
 * 严格规范：同源 + pathname 归一化（decode + 去空白/控制符 + dot-segment）后严格
 * 等于 /slimapi/file/content（大小写敏感，与 renderer 白名单同规）+ query 携带
 * 非空 directory/path 且 path 无 dot-segment/反斜杠/前导斜杠。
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
  if (`/${joined}` !== FILE_CONTENT_PATH) return null
  const directory = parsed.searchParams.get('directory')
  const path = parsed.searchParams.get('path')
  if (directory === null || directory === '' || path === null || path === '') return null
  if (path.includes('\\') || path.startsWith('/')) return null
  if (path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  return { directory, path }
}

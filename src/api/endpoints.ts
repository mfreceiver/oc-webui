/**
 * M1 只读端点层（mvp-plan §6.2 v3-first 双模）——真实现。
 *
 * 模式判定 detectApiMode()（启动一次，模块级缓存；失败不缓存，可重试）：
 * 裸 GET /slimapi/versions，**无任何头**（契约 §2/§3：该端点无条件豁免选择器
 * 与版本头门禁——否则鸡生蛋）：
 * - 200 + 形状严格校验（rev4 §3：current 整数、available 唯一升序 number 整数数组；
 *   '3' 字符串/3.5/null/重复/乱序一律 reject，畸形 200 不得误判 v3）后 available 含 3
 *   → v3（ModeInfo 携带完整 versions 体）
 * - 200 + 校验通过但 available 不含 3 → v2（v3-aware sidecar 明示未公告 v3，§0.3 原子上线）
 * - 404（thin_route_not_found 或 FastAPI 默认体）→ v2
 * - 400 code=version_required → v2（生产实测：v1.6.0 门禁中间件先于路由拒裸请求）
 * - 其余（网络错/5xx/其它 4xx/畸形 200）→ reject fail-closed
 *
 * v3 请求形态（契约 rev3 §1/§2/§5 [冻结]）：query ?v=3 + ?directory=（消费集端点），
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
 * 不做 ETag/If-None-Match/304（M1 范围外）。
 */
import type {
  ApiMode,
  DirectoryEntry,
  MessageSkeleton,
  Page,
  SessionSkeleton,
  SessionStatusEntry,
  VersionsResponse,
} from './protocol'
import {
  API_PATHS,
  V2_HEADERS,
  V3_ENVELOPE,
  V3_QUERY,
  VERSIONS_FIELDS,
  messageFullPath,
  messagesPath,
} from './protocol'
import {
  ApiError,
  CLIENT_NAME,
  CLIENT_VERSION,
  NETWORK_ERROR_CODE,
  apiErrorFromResponse,
  apiRequest,
  isRecord,
} from './client'

/** 客户端侧 fail-closed 错误码：2xx 但响应体不符合契约形状。 */
const MALFORMED_RESPONSE_CODE = 'malformed_response'

/** 启动模式判定（mvp-plan §6 冷启动步骤 0）。裸 GET /slimapi/versions，无任何头/query。 */
export interface ModeInfo {
  mode: ApiMode
  /** v3 模式下携带完整 versions 响应（capabilities 供 feature-detection）；v2 模式为 undefined。 */
  versions?: VersionsResponse
}

/** 模块级缓存：一次页面加载只判一次；失败不缓存（下次调用可重试）。 */
let modePromise: Promise<ModeInfo> | undefined

export function detectApiMode(): Promise<ModeInfo> {
  if (!modePromise) {
    modePromise = probeApiMode().catch((error: unknown) => {
      modePromise = undefined
      throw error
    })
  }
  return modePromise
}

async function probeApiMode(): Promise<ModeInfo> {
  const response = await bareFetch(API_PATHS.versions)
  if (response.status === 404) {
    return { mode: 'v2' }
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
    if (available.includes(3)) {
      return { mode: 'v3', versions: body as unknown as VersionsResponse }
    }
    return { mode: 'v2' }
  }
  if (response.status === 400) {
    const error = await apiErrorFromResponse(response)
    if (error.code === 'version_required') {
      return { mode: 'v2' }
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

async function modeGet(mode: ModeInfo, req: ModeGetRequest): Promise<Response> {
  const business = req.query ?? []
  let response: Response
  if (mode.mode === 'v2') {
    response = await apiRequest(req.path + toQueryString(business), { directory: req.directory })
  } else {
    const params: Array<[string, string]> = [
      ...business,
      [V3_QUERY.version, V3_QUERY.versionValue],
    ]
    if (req.directory) {
      params.push([V3_QUERY.directory, req.directory])
    }
    response = await bareFetch(req.path + toQueryString(params), {
      'X-Client-Name': CLIENT_NAME,
      'X-Client-Version': CLIENT_VERSION,
    })
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return response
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

/** 会话列表查询。v2: bare array + X-Complete 头（无前向 cursor → nextCursor 恒 null）；v3: envelope。 */
export interface SessionsQuery {
  directory?: string
  search?: string
  /** 客户端应显式传 true 排除 subagent/task（v2 契约 §2）。 */
  roots?: boolean
  limit?: number
  /** epoch-ms 时间戳水位 time_updated >= start（非 offset）。 */
  start?: number
}

export async function getSessions(q: SessionsQuery): Promise<Page<SessionSkeleton>> {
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
  const mode = await detectApiMode()
  const response = await modeGet(mode, {
    path: API_PATHS.sessions,
    query,
    directory: q.directory,
  })
  const body = await readJsonBody(response, 'sessions')
  if (mode.mode === 'v2') {
    if (!Array.isArray(body)) {
      throw malformed('sessions（v2）响应非裸数组')
    }
    assertSessionSkeletons(body, 'sessions（v2）')
    return {
      items: body as SessionSkeleton[],
      nextCursor: null,
      complete: response.headers.get(V2_HEADERS.complete) === 'true',
    }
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
  return {
    items: items as SessionSkeleton[],
    nextCursor: null,
    complete,
  }
}

/**
 * 会话 busy/idle/retry 状态表。
 * v2: 裸 Record<SessionID, {type, turnIncarnation?, turn?}>；
 * v3（rev4 §4.3）: **不 envelope 化**，同为裸 Record——防御性归一兼容旧草案
 * envelope 及 items 歧义形态（Record / [{sid,…}] / [{sessionID,…}]）；
 * 归一后逐条目 type 强校验（F3：∈ {busy,idle,retry}，非法/缺失 reject）。
 */
export async function getSessionStatus(
  directory?: string,
): Promise<Record<string, SessionStatusEntry>> {
  const mode = await detectApiMode()
  const response = await modeGet(mode, { path: API_PATHS.sessionsStatus, directory })
  const body = await readJsonBody(response, 'sessions/status')
  return normalizeStatusMap(body)
}

/** 骨架消息页（升序）。v2: bare array + X-Next-Cursor；v3: envelope。 */
export interface MessagesQuery {
  /** 向旧方向翻页游标（来自上一页 nextCursor / X-Next-Cursor）。 */
  before?: string
  limit?: number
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
  const mode = await detectApiMode()
  const response = await modeGet(mode, {
    path: messagesPath(sid),
    query,
    directory: q?.directory,
  })
  const body = await readJsonBody(response, 'messages')
  if (mode.mode === 'v2') {
    if (!Array.isArray(body)) {
      throw malformed('messages（v2）响应非裸数组')
    }
    assertMessageSkeletons(body, 'messages（v2）')
    const nextCursor = readCursor(response.headers.get(V2_HEADERS.nextCursor))
    return { items: body as MessageSkeleton[], nextCursor, complete: nextCursor === null }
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
  return {
    items: items as MessageSkeleton[],
    nextCursor,
    complete: nextCursor === null,
  }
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

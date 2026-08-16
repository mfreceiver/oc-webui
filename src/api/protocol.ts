/**
 * wire 常量层（mvp-plan §6.2）——v3 契约草案字段名全部隔离于此。
 * 服务端 design-v3 评审微调字段名/机制时，只改本文件。
 * 依据：oc-slimapi docs/specs/v3-contract.md @ 35d017c（DRAFT）+ v2-contract.md。
 */

/** 端点路径（v2/v3 共用同一路径族，无版本段）。 */
export const API_PATHS = {
  versions: '/slimapi/versions',
  health: '/slimapi/health',
  directories: '/slimapi/directories',
  sessions: '/slimapi/sessions',
  sessionsStatus: '/slimapi/sessions/status',
  events: '/slimapi/events',
} as const

/** messages 路由前缀 = `/slimapi/messages/{sid}`（router prefix + ""；full = 前缀 + `/full/{mid}`）。 */
export function messagesPath(sid: string): string {
  return `/slimapi/messages/${encodeURIComponent(sid)}`
}
export function messageFullPath(sid: string, mid: string): string {
  return `${messagesPath(sid)}/full/${encodeURIComponent(mid)}`
}

/** v3 请求级版本选取（契约 §1 [草案]：?v=3；§4 [稳定]：?directory=）。 */
export const V3_QUERY = {
  version: 'v',
  versionValue: '3',
  directory: 'directory',
} as const

/** v3 wire 整数版本（checkVersionGate 按模式传参用；SLIMAPI_PROTOCOL_VERSION=2 不动）。 */
export const V3_WIRE_VERSION = 3

/** v3 envelope 字段（契约 §3 [草案]，适用 messages/sessions/sessions/status 三端点）。 */
export const V3_ENVELOPE = {
  items: 'items',
  nextCursor: 'nextCursor',
  complete: 'complete',
} as const

/** v2 自定义头（v3 下退役；v2 兼容模式继续使用）。 */
export const V2_HEADERS = {
  version: 'X-Slimapi-Version',
  directory: 'X-Opencode-Directory',
  nextCursor: 'X-Next-Cursor',
  complete: 'X-Complete',
} as const

/** /slimapi/versions 响应字段（契约 §2 [草案]）。 */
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
} as const

/* ---------------------------------------------------------------------------
 * 共享 wire 类型（两 lane 单一事实源；字段名对照 skeleton.py 投影 + v3 契约）。
 * ------------------------------------------------------------------------- */

/** 运行时接入模式（启动单次判定，mvp-plan §6.2）。 */
export type ApiMode = 'v3' | 'v2'

/** GET /slimapi/versions 响应（契约 §2 [草案]）。 */
export interface VersionsResponse {
  current: number
  available: number[]
  capabilities?: Record<string, Record<string, unknown>>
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

/** skeleton_session 投影（SESSION_KEYS + time/summary/revert 白名单，skeleton.py:548-563）。 */
export interface SessionSkeleton {
  id: string
  /** 工作目录（必填非空——v2-contract.md:55 每条目必带 directory；mvp-plan §6.1
   *  资源目录绑定不变量的锚点字段，缺失/空 = 畸形响应 fail-closed）。 */
  directory: string
  parentID?: string
  title?: string
  agent?: string
  model?: string
  time?: { created?: string; updated?: string; archived?: string }
  summary?: { additions?: number; deletions?: number; files?: number }
  [key: string]: unknown
}

/** skeleton_message 投影（{info: 原样, parts: 投影后}；无 renderable part 时 parts 含 thin_placeholder_{mid}）。 */
export interface MessageSkeleton {
  info: { id?: string; role?: string; [key: string]: unknown }
  parts: Array<{ id?: string; [key: string]: unknown }>
  [key: string]: unknown
}

/** GET /slimapi/directories envelope item（v2 契约 §2）。 */
export interface DirectoryEntry {
  directory: string
  title?: string
  lastUpdated?: string
  rootSessionCount?: number
  activeRootSessionCount?: number
  archivedRootSessionCount?: number
  archivedOnly?: boolean
}

/** GET /slimapi/sessions/status 条目（上游 busy/idle/retry + sidecar merge turn 字段）。 */
export interface SessionStatusEntry {
  type: 'busy' | 'idle' | 'retry'
  turnIncarnation?: number
  turn?: number
}

/** session.digest 帧 payload（v2 契约 §3；v3 帧形不变）。 */
export interface DigestPayload {
  sessionID: string
  directory?: string
  messageID?: string
  updatedAt?: number
  turnIncarnation?: number
  turn?: number
}

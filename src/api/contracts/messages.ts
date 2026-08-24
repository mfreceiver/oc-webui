import type { ExpandCategory } from './discovery'
import type { JsonObject } from './common'

/** Sidecar-owned expansion reference (§10.2/§14). */
export interface ExpandRef {
  category: ExpandCategory
  messageID: string
  partID?: string
  href: string
}

/** Canonical normalized patch/tool file item after v4.9.0 (§10.2 revision four). */
export interface PartFile {
  path: string
  additions?: number
  deletions?: number
  status?: string
}

/** Current message info projection (§10.2). */
export interface MessageInfo {
  id: string
  sessionID: string
  role: 'user' | 'assistant'
  time: { created: number; completed?: number }
  expandRefs?: ExpandRef[]
  /** Wire 顶层请求元数据（R1-C 右栏数据链：最近请求 token/模型/提供商/agent）。 */
  tokens?: JsonObject
  modelID?: string
  providerID?: string
  agent?: string
}

/** Current-v4 message part projection (§10.2); historical patch string[] is excluded. */
export interface MessagePart {
  id: string
  sessionID: string
  messageID: string
  type: string
  text?: string | null
  files?: PartFile[]
  filesTotal?: number
  expandRefs?: ExpandRef[]
  state?: JsonObject
}

/** Current-v4 message skeleton projection (§10.2). */
export interface MessageSkeleton {
  info: MessageInfo
  parts: MessagePart[]
  contentFingerprint?: string
}

/** Initial/full page result, including optional forward-diff token (§10.3). */
export interface FullMessagesResult {
  kind: 'full'
  items: MessageSkeleton[]
  nextCursor: string | null
  nextSince?: string
}

/** Forward difference result; missing nextSince means CAS-loser degradation (§10.3). */
export interface DeltaMessagesResult {
  kind: 'delta'
  items: MessageSkeleton[]
  removed: string[]
  nextSince?: string
}

/** Safe full reset returned for a stale/foreign since token (§10.3). */
export interface ResetMessagesResult {
  kind: 'reset'
  items: MessageSkeleton[]
  nextCursor: string | null
  nextSince: string
}

/** Canonical client discrimination of the three current messages outcomes (§10.3). */
export type MessagesResult = FullMessagesResult | DeltaMessagesResult | ResetMessagesResult

/** Messages list request axes (§10.3). */
export interface MessagesQuery {
  before?: string
  since?: string
  limit?: number
  mode?: 'merged'
}

/** Text-only prompt input supported by this UI (§10.1 write #4). */
export interface PromptInput {
  parts: Array<{ type: 'text'; text: string }>
  messageID?: string
  model?: { providerID: string; modelID: string }
  agent?: string
  noReply?: boolean
  format?: string
  system?: string
  variant?: string
}

/** Expand fragment envelope; data is category-specific JSON (§14.1). */
export interface ExpandResult {
  category: ExpandCategory
  messageID: string
  partID?: string
  data: JsonObject
}

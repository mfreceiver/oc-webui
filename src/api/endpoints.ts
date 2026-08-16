/**
 * M1 只读端点层契约（mvp-plan §6.2 v3-first 双模）。
 * 本文件当前为**编排者落的签名桩**——Lane A 负责替换为真实现（导出名与签名不得变）；
 * Lane B（UI）按此签名编码 + vi.mock 测试。
 *
 * 双模语义（mvp-plan §6.2）：
 * - v3 模式：?v=3 + ?directory= query，分页从 body envelope {items,nextCursor,complete} 读。
 * - v2 模式：X-Slimapi-Version/X-Opencode-Directory 头，分页从 X-Next-Cursor/X-Complete 头读。
 * - 模式由 detectApiMode() 启动单次判定；本层所有函数按当前模式自动变形，上层无感知。
 * 统一归一为 Page<T>（protocol.ts）。
 */
import type {
  DirectoryEntry,
  MessageSkeleton,
  Page,
  SessionSkeleton,
  SessionStatusEntry,
  VersionsResponse,
  ApiMode,
} from './protocol'

/** 启动模式判定（mvp-plan §6 冷启动步骤 0）。裸 GET /slimapi/versions，无任何头/query。 */
export interface ModeInfo {
  mode: ApiMode
  /** v3 模式下携带完整 versions 响应（capabilities 供 feature-detection）；v2 模式为 undefined。 */
  versions?: VersionsResponse
}

export function detectApiMode(): Promise<ModeInfo> {
  return Promise.reject(new Error('stub: Lane A implements'))
}

/** 目录切换器数据（两模式均 envelope {items, discoveryComplete}，非分页端点）。 */
export function getDirectories(): Promise<DirectoryEntry[]> {
  return Promise.reject(new Error('stub: Lane A implements'))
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
export function getSessions(_q: SessionsQuery): Promise<Page<SessionSkeleton>> {
  return Promise.reject(new Error('stub: Lane A implements'))
}

/**
 * 会话 busy/idle/retry 状态表。
 * v2: 裸 Record<SessionID, {type, turnIncarnation?, turn?}>；
 * v3: envelope 化（[草案]歧义：items 可能仍是 Record 或 entries 数组）——实现须防御性归一为 Record。
 */
export function getSessionStatus(_directory?: string): Promise<Record<string, SessionStatusEntry>> {
  return Promise.reject(new Error('stub: Lane A implements'))
}

/** 骨架消息页（升序）。v2: bare array + X-Next-Cursor；v3: envelope。 */
export interface MessagesQuery {
  /** 向旧方向翻页游标（来自上一页 nextCursor / X-Next-Cursor）。 */
  before?: string
  limit?: number
  directory?: string
}
export function getMessages(_sid: string, _q?: MessagesQuery): Promise<Page<MessageSkeleton>> {
  return Promise.reject(new Error('stub: Lane A implements'))
}

/**
 * placeholder 展开为 full 投影（message-level 整体替换 parts；剥 LSP diagnostics 由服务端完成）。
 * directory 取该会话自身 directory（§6.1 资源目录绑定不变量）。
 */
export function getMessageFull(_sid: string, _mid: string, _directory?: string): Promise<MessageSkeleton> {
  return Promise.reject(new Error('stub: Lane A implements'))
}

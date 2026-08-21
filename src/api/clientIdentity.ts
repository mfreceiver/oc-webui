/**
 * Client instance identity for /slimapi/ access-log attribution.
 *
 * 语义基准 = ocdroid（Android 参考实现，SlimapiContract.kt:85）的浏览器平移：
 * - `X-Client-Id`：本浏览器实例的 UUIDv4，首次使用时 lazy 生成并同步持久化到
 *   localStorage（卸载 / 清站点数据 → 重置，与 ocdroid 卸载重置同语义）。
 * - 存量值非法（非 UUIDv4 / 超 128 字节）→ 静默丢弃重生成（自愈——观测性 ID
 *   允许换新，绝不因身份问题打断请求）。
 * - crypto / localStorage 不可用（旧浏览器、Safari 私密模式 setItem 抛异常等）
 *   → 仅降级：省略 `X-Client-Id` 头或退化为页面生命周期内稳定的内存 ID。
 * - JS 单线程保证并发首调不会重复生成；模块级缓存避免每请求重读 localStorage。
 */

import { CLIENT_NAME, CLIENT_VERSION } from './client'

/** localStorage key（`oc-webui:` 前缀，与 `oc-webui:project-favorites` 同风格）。 */
const STORAGE_KEY = 'oc-webui:client-id'

/** UUIDv4 形态（大小写不敏感；version nibble=4，variant nibble∈{8,9,a,b}）。 */
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** 存量值长度硬上限（防御；合法 UUIDv4 恰 36 字符）。 */
const MAX_STORED_BYTES = 128

/** 模块级缓存：undefined=未初始化，null=无身份（crypto 不可用），string=已有 ID。 */
let cachedClientId: string | null | undefined

function isValidClientId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_STORED_BYTES &&
    UUID_V4_RE.test(value)
  )
}

/** 生成 UUIDv4：优先 crypto.randomUUID（安全上下文才有），否则
 *  crypto.getRandomValues 手拼（version/variant nibble 按 RFC 4122 固定）；
 *  crypto 完全不可用 → null。生成结果同样过校验（stub/怪异实现防御）。 */
function generateUuidV4(): string | null {
  const c = globalThis.crypto
  if (c !== undefined && c !== null && typeof c.randomUUID === 'function') {
    try {
      return c.randomUUID()
    } catch {
      // 怪异实现/权限态主动抛异常 → 降级 getRandomValues。
    }
  }
  if (c !== undefined && c !== null && typeof c.getRandomValues === 'function') {
    try {
      const bytes = c.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4
      bytes[8] = (bytes[8] & 0x3f) | 0x80 // variant {8,9,a,b}
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20, 32),
      ].join('-')
    } catch {
      // 双路径均失败 → null（调用方省略头，ocdroid 容忍语义）。
    }
  }
  return null
}

/** 读取（或首次创建）本浏览器实例的 client id。
 *  - localStorage 读/写全程 try/catch（不可用/私密模式抛异常均不崩溃）。
 *  - crypto 完全不可用 → null（调用方省略头，ocdroid 容忍语义）。 */
export function getClientId(): string | null {
  if (cachedClientId !== undefined) return cachedClientId
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (isValidClientId(stored)) {
      cachedClientId = stored
      return stored
    }
    // 存量缺失/非法 → 落到下方重生成（自愈：新值随后覆盖写回）。
  } catch {
    // localStorage 不可用（隐私模式/禁用）→ 当作无存量，继续生成。
  }
  const generated = generateUuidV4()
  if (generated === null || !isValidClientId(generated)) {
    cachedClientId = null
    return null
  }
  try {
    // Safari 私密模式 setItem 抛异常 → 吞掉；内存 ID 在本页生命周期内稳定。
    globalThis.localStorage?.setItem(STORAGE_KEY, generated)
  } catch {
    // 同上：不持久化也要返回内存值。
  }
  cachedClientId = generated
  return generated
}

/** /slimapi/ 请求的归因三头：Name/Version 恒在；Id 仅在可得时携带
 *  （ocdroid 容忍语义——缺 Id 绝不阻断请求）。 */
export function clientIdentityHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Client-Name': CLIENT_NAME,
    'X-Client-Version': CLIENT_VERSION,
  }
  const clientId = getClientId()
  if (clientId !== null) {
    headers['X-Client-Id'] = clientId
  }
  return headers
}

/**
 * digest watermark（docs/archive/mvp-plan.md R5/§3.1）：幂等判定工具。
 * 规则：watermark = (updatedAt, messageID) 二元组字典序比较；
 *  - updatedAt 严格递增 → 前进；
 *  - updatedAt 相等 → messageID 字典序 tie-break（双方均存在且更新才前进）；
 *  - updatedAt 回退或相等且 messageID 不更新 → 不前进（幂等，返回 null）；
 *  - updatedAt 缺失/非有限数值 → 防御性忽略（null）。
 * 消费方：digest 帧到达 → advanceWatermark(current, payload) 非 null 才触发 refetch。
 */
import type { DigestPayload } from '../api/protocol'

export type Watermark = Pick<DigestPayload, 'updatedAt' | 'messageID'>

export function advanceWatermark(
  current: Watermark | null,
  next: Watermark,
): Watermark | null {
  const nu = next.updatedAt
  if (typeof nu !== 'number' || !Number.isFinite(nu)) return null
  const cu = current?.updatedAt
  if (typeof cu !== 'number' || !Number.isFinite(cu)) {
    return { updatedAt: nu, messageID: next.messageID }
  }
  if (nu > cu) return { updatedAt: nu, messageID: next.messageID }
  if (nu < cu) return null
  // updatedAt 相等：messageID tie-break
  const cm = current?.messageID
  const nm = next.messageID
  if (typeof nm === 'string' && nm.length > 0 && (typeof cm !== 'string' || nm > cm)) {
    return { updatedAt: nu, messageID: nm }
  }
  return null
}

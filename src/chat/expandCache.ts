import type { ExpandFragmentResponse, ExpandRef } from '../api/protocol'

/**
 * expand fragment 缓存纯函数（从 MessageView 抽出以便直接单测：
 * FIFO 上限/envelope 校验/键与签名语义——rev-1 终判 MINOR-1/MINOR-3）。
 */
export interface CachedExpand {
  signature: string
  response: ExpandFragmentResponse
}

export const EXPAND_CACHE_LIMIT = 50

export function expandRefKey(ref: ExpandRef): string {
  return `${ref.messageID}|${ref.partID ?? ''}|${ref.category}`
}

export function expandRefSignature(ref: ExpandRef): string {
  return `${ref.category}|${ref.href}`
}

/**
 * 响应 envelope 与发起 ref 一致才允许写缓存（迟到/串卡响应拒写）。
 * part 级 ref 恒带 partID（slimapi skeleton.py 仅保留 truthy part_id），
 * message 级 info_summary_diffs 无 partID——两侧 undefined 视为一致。
 */
export function expandEnvelopeMatches(ref: ExpandRef, response: ExpandFragmentResponse): boolean {
  const responsePartID = 'partID' in response ? response.partID : undefined
  return (
    response.category === ref.category &&
    response.messageID === ref.messageID &&
    responsePartID === ref.partID
  )
}

/**
 * 缓存写入（FIFO 上限）：
 * - 已有 key：先删再写（触达语义——不淘汰其它条目）；
 * - 新 key：达上限时按 Map 插入序从最旧开始淘汰，直到腾出空间。
 */
export function upsertExpandCache(
  cache: ReadonlyMap<string, CachedExpand>,
  ref: ExpandRef,
  response: ExpandFragmentResponse,
  limit: number = EXPAND_CACHE_LIMIT,
): Map<string, CachedExpand> {
  const next = new Map(cache)
  const key = expandRefKey(ref)
  if (next.has(key)) {
    next.delete(key)
  } else {
    while (next.size >= limit) {
      const oldest = next.keys().next().value as string | undefined
      if (oldest === undefined) break
      next.delete(oldest)
    }
  }
  next.set(key, { signature: expandRefSignature(ref), response })
  return next
}

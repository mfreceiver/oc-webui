import { describe, expect, it } from 'vitest'
import type { ExpandFragmentResponse, ExpandRef } from '../api/protocol'
import {
  EXPAND_CACHE_LIMIT,
  expandEnvelopeMatches,
  expandRefKey,
  expandRefSignature,
  upsertExpandCache,
  type CachedExpand,
} from './expandCache'

const ref = (over: Partial<ExpandRef> = {}): ExpandRef => ({
  category: 'part_text',
  messageID: 'm1',
  partID: 'p1',
  href: '/expand/m1/p1',
  ...over,
})

const response = (over: Record<string, unknown> = {}): ExpandFragmentResponse =>
  ({ category: 'part_text', messageID: 'm1', partID: 'p1', data: { text: '内容' }, ...over }) as ExpandFragmentResponse

describe('expandCache', () => {
  it('键与签名：messageID|partID|category 与 category|href', () => {
    expect(expandRefKey(ref())).toBe('m1|p1|part_text')
    expect(expandRefKey(ref({ partID: undefined }))).toBe('m1||part_text')
    expect(expandRefSignature(ref())).toBe('part_text|/expand/m1/p1')
  })

  it('envelope 一致才匹配：category/messageID/partID 任一不同即拒（MINOR-1）', () => {
    expect(expandEnvelopeMatches(ref(), response())).toBe(true)
    expect(expandEnvelopeMatches(ref(), response({ category: 'part_reasoning' }))).toBe(false)
    expect(expandEnvelopeMatches(ref(), response({ messageID: 'm2' }))).toBe(false)
    expect(expandEnvelopeMatches(ref(), response({ partID: 'p2' }))).toBe(false)
    // message 级（无 partID）两侧 undefined 一致
    expect(expandEnvelopeMatches(ref({ partID: undefined }), response({ partID: undefined }))).toBe(true)
  })

  it('FIFO：新 key 满上限淘汰最旧（MINOR-3）', () => {
    let cache = new Map<string, CachedExpand>()
    for (let i = 0; i < EXPAND_CACHE_LIMIT; i++) {
      cache = upsertExpandCache(cache, ref({ messageID: `m${i}`, href: `/e/${i}` }), response({ messageID: `m${i}` }))
    }
    expect(cache.size).toBe(EXPAND_CACHE_LIMIT)
    cache = upsertExpandCache(cache, ref({ messageID: 'mNew', href: '/e/new' }), response({ messageID: 'mNew' }))
    expect(cache.size).toBe(EXPAND_CACHE_LIMIT)
    expect(cache.has(expandRefKey(ref({ messageID: 'm0', href: '/e/0' })))).toBe(false) // 最旧被淘汰
    expect(cache.has(expandRefKey(ref({ messageID: 'm1', href: '/e/1' })))).toBe(true)
    expect(cache.has(expandRefKey(ref({ messageID: 'mNew', href: '/e/new' })))).toBe(true)
  })

  it('FIFO：满缓存重写已有 key 不淘汰其它条目（触达语义）', () => {
    let cache = new Map<string, CachedExpand>()
    for (let i = 0; i < EXPAND_CACHE_LIMIT; i++) {
      cache = upsertExpandCache(cache, ref({ messageID: `m${i}`, href: `/e/${i}` }), response({ messageID: `m${i}` }))
    }
    // 重写中间 key m10
    cache = upsertExpandCache(cache, ref({ messageID: 'm10', href: '/e/10' }), response({ messageID: 'm10', data: { text: '新值' } }))
    expect(cache.size).toBe(EXPAND_CACHE_LIMIT)
    expect(cache.has(expandRefKey(ref({ messageID: 'm0', href: '/e/0' })))).toBe(true) // 无辜条目全保留
    expect(cache.get(expandRefKey(ref({ messageID: 'm10', href: '/e/10' })))?.response).toEqual(
      response({ messageID: 'm10', data: { text: '新值' } }),
    )
  })
})

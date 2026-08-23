import { afterEach, describe, expect, it } from 'vitest'
import {
  cacheKey,
  clear,
  epochBump,
  invalidate,
  lookup,
  peekGeneration,
  peekGlobalGeneration,
  store,
  type EtagSnapshot,
} from './etagCache'

/* Task 1（v3-traffic-plan 已清理，见 git history T1-C1）：模块单例 ETag 缓存纯逻辑。
 * 语义要点：
 * - cacheKey = path + 规范化排序 query（含 wire selector ?v=）+ directory 维度；
 * - lookup 返回 structuredClone 快照，绝不交出内部可变引用；
 * - store 带 generation CAS 守卫：只有 capturedGeneration 与该 key 当前代次一致才落盘；
 * - MAX_ENTRIES=64，按插入序淘汰最旧；
 * - invalidate / 淘汰都会推进代次，防乱序旧 200 复活已失效条目。 */

afterEach(() => {
  clear()
})

describe('cacheKey 规范化', () => {
  it('相同 query 不同顺序 → 同一 key（排序归一）', () => {
    const a = cacheKey('/s', [
      ['limit', '20'],
      ['search', 'x'],
    ])
    const b = cacheKey('/s', [
      ['search', 'x'],
      ['limit', '20'],
    ])
    expect(a).toBe(b)
  })

  it('query 值不同 / path 不同 → 不同 key', () => {
    expect(cacheKey('/s', [['limit', '20']])).not.toBe(cacheKey('/s', [['limit', '25']]))
    expect(cacheKey('/s', [['limit', '20']])).not.toBe(cacheKey('/t', [['limit', '20']]))
  })

  it('directory 维度隔离：同 path+query 不同 directory → 不同 key', () => {
    expect(cacheKey('/s', [], '/a')).not.toBe(cacheKey('/s', [], '/b'))
    expect(cacheKey('/s', [], '/a')).not.toBe(cacheKey('/s', []))
    expect(cacheKey('/s', [])).toBe(cacheKey('/s', [], undefined))
  })

  it('wire selector 隔离：v=3 与 v=4 → 不同 key', () => {
    expect(cacheKey('/s', [['v', '3']])).not.toBe(cacheKey('/s', [['v', '4']]))
  })
})

describe('store / lookup / invalidate', () => {
  it('store 后 lookup 命中：etag + body 一致；未 store 的 key → null', () => {
    expect(lookup('/missing')).toBeNull()
    const ok = store('/s', 'W/"1"', { items: [1] }, peekGeneration('/s'))
    expect(ok).toBe(true)
    const snap = lookup<{ items: number[] }>('/s')
    expect(snap).not.toBeNull()
    expect(snap!.etag).toBe('W/"1"')
    expect(snap!.body).toEqual({ items: [1] })
  })

  it('lookup 返回 structuredClone：改副本不影响缓存内的后续读取', () => {
    store('/s', 'W/"1"', { items: [1], nested: { a: [1] } }, peekGeneration('/s'))
    const first = lookup<{ items: number[]; nested: { a: number[] } }>('/s')!
    first.body.items.push(2)
    first.body.nested.a.push(9)
    const second = lookup<{ items: number[]; nested: { a: number[] } }>('/s')!
    expect(second.body.items).toEqual([1])
    expect(second.body.nested.a).toEqual([1])
    // store 的源对象在落盘后也不能与内部条目共享引用
    const src = { items: [7] }
    store('/s2', 'W/"x"', src, peekGeneration('/s2'))
    src.items.push(8)
    expect(lookup<{ items: number[] }>('/s2')!.body.items).toEqual([7])
  })

  it('invalidate 后 lookup → null（旧 etag 不可复活）', () => {
    store('/s', 'W/"1"', {}, peekGeneration('/s'))
    invalidate('/s')
    expect(lookup('/s')).toBeNull()
  })

  it('invalidate 未存在的 key → no-op 不抛错', () => {
    expect(() => invalidate('/never-stored')).not.toThrow()
  })

  it('同 key 覆盖 store：新 etag/body 生效', () => {
    store('/s', 'W/"1"', { v: 1 }, peekGeneration('/s'))
    const gen = peekGeneration('/s')
    store('/s', 'W/"2"', { v: 2 }, gen)
    const snap = lookup<{ v: number }>('/s')
    expect(snap!.etag).toBe('W/"2"')
    expect(snap!.body).toEqual({ v: 2 })
  })
})

describe('generation CAS 守卫（防乱序 200 覆盖）', () => {
  it('capturedGeneration 过期（之间发生过 invalidate / 新 store）→ 丢弃写入', () => {
    // 请求 A 捕获代次 g0
    const g0 = peekGeneration('/s')
    // 请求 B 先返回并落盘 → 代次推进
    store('/s', 'W/"new"', { v: 'new' }, peekGeneration('/s'))
    // 请求 A 的旧 200 迟到，拿 g0 落盘 → 必须被拒
    const ok = store('/s', 'W/"old"', { v: 'old' }, g0)
    expect(ok).toBe(false)
    expect(lookup<{ v: string }>('/s')!.body).toEqual({ v: 'new' })

    // invalidate 同样推进代次：淘汰后的迟到写也被拒
    const g1 = peekGeneration('/s')
    invalidate('/s')
    expect(store('/s', 'W/"late"', {}, g1)).toBe(false)
    expect(lookup('/s')).toBeNull()
  })
})

describe('MAX_ENTRIES 淘汰（插入序）', () => {
  it('超过 64 条 → 最旧被淘汰，最新保留（淘汰亦推进代次）', () => {
    const oldest = cacheKey('/e', [['i', '0']])
    for (let i = 0; i < 64; i++) {
      const key = cacheKey('/e', [['i', String(i)]])
      store(key, `W/"${i}"`, { i }, peekGeneration(key))
    }
    expect(lookup(oldest)).not.toBeNull()
    const oldestGen = peekGeneration(oldest)
    const newest = cacheKey('/e', [['i', '64']])
    store(newest, 'W/"64"', { i: 64 }, peekGeneration(newest))
    expect(lookup(oldest)).toBeNull()
    expect(lookup<{ i: number }>(newest)!.body.i).toBe(64)
    // 已被淘汰的最旧 key：迟到响应不允许复活条目
    expect(store(oldest, 'W/"zombie"', {}, oldestGen)).toBe(false)
    expect(lookup(oldest)).toBeNull()
  })
})

describe('EtagSnapshot 形状', () => {
  it('快照携带 generation（数字）且为静态字段', () => {
    const g = peekGeneration('/s')
    store('/s', 'W/"1"', { a: 1 }, g)
    const snap: EtagSnapshot<{ a: number }> | null = lookup('/s')
    expect(snap).not.toBeNull()
    expect(typeof snap!.generation).toBe('number')
  })
})

/* Task 2（v4-adoption-plan 已清理，见 git history / 审阅 B2）：epoch 全局代次——切换前在途请求不能回填。 */

describe('etagCache T2 epoch 代次', () => {
  afterEach(() => clear())

  it('旧 epoch 的 miss 请求在 epochBump 后到达 200 → 双 CAS 拒绝，不回填', () => {
    const key = cacheKey('/slimapi/sessions', [['v', '4'], ['parent', 'none']])
    const capturedGeneration = peekGeneration(key) // miss 时捕获
    const capturedGlobal = peekGlobalGeneration()
    epochBump()
    expect(store(key, 'W/"late"', { items: [] }, capturedGeneration, capturedGlobal)).toBe(false)
    expect(lookup(key)).toBeNull()
  })

  it('旧 epoch 的命中请求迟到不覆盖：key 代次巧合一致也被全局代次拒绝', () => {
    const key = cacheKey('/slimapi/sessions', [['v', '4']])
    expect(store(key, 'W/"old"', { n: 1 }, peekGeneration(key))).toBe(true)
    const snap = lookup<{ n: number }>(key)!
    epochBump()
    expect(lookup(key)).toBeNull() // bump 清空全部条目
    // 新 epoch 重新写（fresh 捕获）
    expect(store(key, 'W/"new"', { n: 2 }, peekGeneration(key), peekGlobalGeneration())).toBe(true)
    // 旧 epoch 迟到的 200：key 代次经 bump 清零后新写恰好复用到同值——必须仍被拒
    expect(store(key, 'W/"late"', { n: 3 }, snap.generation, snap.globalGeneration)).toBe(false)
    const final = lookup<{ n: number }>(key)!
    expect(final.etag).toBe('W/"new"')
    expect(final.body.n).toBe(2)
  })

  it('v3/v4 同 path 互不命中（wire selector ?v= 维度隔离）', () => {
    const k3 = cacheKey('/slimapi/sessions', [['v', '3']])
    const k4 = cacheKey('/slimapi/sessions', [['v', '4']])
    expect(store(k3, 'W/"3"', { w: 3 }, peekGeneration(k3))).toBe(true)
    expect(lookup(k4)).toBeNull()
    expect(store(k4, 'W/"4"', { w: 4 }, peekGeneration(k4))).toBe(true)
    expect(lookup<{ w: number }>(k3)!.body.w).toBe(3)
    expect(lookup<{ w: number }>(k4)!.body.w).toBe(4)
  })
})

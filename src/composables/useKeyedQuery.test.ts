import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useKeyedQuery } from './useKeyedQuery'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

describe('useKeyedQuery', () => {
  it('同 key 在途去重，切 key 后清空旧数据且拒绝旧响应落地', async () => {
    const a = deferred<string[]>()
    const b = deferred<string[]>()
    const fetcher = vi.fn((key: string) => key === 'a' ? a.promise : b.promise)
    const key = ref('a')
    const scope = effectScope()
    const query = scope.run(() => useKeyedQuery({ key, initial: () => [], fetcher }))!

    const first = query.load()
    expect(query.load()).toBe(first)
    key.value = 'b'
    await nextTick()
    expect(query.data.value).toEqual([])

    a.resolve(['stale'])
    b.resolve(['fresh'])
    await Promise.all([first, query.pending.value])
    expect(query.data.value).toEqual(['fresh'])
    scope.stop()
  })
})

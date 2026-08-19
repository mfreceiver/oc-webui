import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getChildren } from '../api/endpoints'
import { useSessionSubtree } from './useSessionSubtree'

vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getChildren: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(getChildren).mockReset()
})

describe('useSessionSubtree', () => {
  it('按层 BFS 收集深层子会话并去重', async () => {
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'root') return [
        { id: 'a', directory: '/work' },
        { id: 'b', directory: '/work' },
      ]
      if (sid === 'a') return [{ id: 'deep', directory: '/work' }]
      if (sid === 'b') return [{ id: 'deep', directory: '/work' }]
      return []
    })

    const { collect } = useSessionSubtree({ concurrency: 2 })
    const result = await collect('root', '/work', { mode: 'v3', selectedWireVersion: 3 })

    expect(result.ids).toEqual(['root', 'a', 'b', 'deep'])
    expect(result.failedParentIds).toEqual([])
  })

  it('空树只返回根会话', async () => {
    vi.mocked(getChildren).mockResolvedValue([])
    const result = await useSessionSubtree().collect('root', '/work')
    expect(result).toEqual({ ids: ['root'], failedParentIds: [] })
  })

  it('单个分支失败时保留已发现子树并继续其他分支', async () => {
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'root') return [
        { id: 'bad', directory: '/work' },
        { id: 'good', directory: '/work' },
      ]
      if (sid === 'bad') throw new Error('branch failed')
      if (sid === 'good') return [{ id: 'leaf', directory: '/work' }]
      return []
    })

    const result = await useSessionSubtree({ concurrency: 1 }).collect('root', '/work')
    expect(result.ids).toEqual(['root', 'bad', 'good', 'leaf'])
    expect(result.failedParentIds).toEqual(['bad'])
  })

  it('并发请求数不超过配置上限', async () => {
    let active = 0
    let peak = 0
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      active += 1
      peak = Math.max(peak, active)
      await Promise.resolve()
      active -= 1
      return sid === 'root'
        ? Array.from({ length: 6 }, (_, i) => ({ id: `child-${i}`, directory: '/work' }))
        : []
    })

    await useSessionSubtree({ concurrency: 2 }).collect('root', '/work')
    expect(peak).toBeLessThanOrEqual(2)
  })
})

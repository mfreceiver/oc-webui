import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { SessionSkeletonV4 } from '../../api/contracts'
import { createSessionIndexSelectors } from './sessionSelectors'
import { createSessionIndexStore, sessionKey } from './sessionIndexStore'

function session(id: string, directory: string, updated: number, title = id, parentID: string | null = null): SessionSkeletonV4 {
  return {
    id,
    directory,
    parentID,
    projectID: null,
    title,
    agent: null,
    model: null,
    time: { created: updated, updated, archived: null },
    summary: null,
    tokens_input: null,
    tokens_output: null,
    tokens_reasoning: null,
    tokens_cache_read: null,
    tokens_cache_write: null,
    revert: null,
    partial: false,
    degraded: false,
  }
}

describe('sessionIndexStore', () => {
  it('分页合并按 directory+sessionID 去重且后到实体覆盖', () => {
    const store = createSessionIndexStore()
    store.commitPage({
      items: [session('same', '/a', 1, 'old'), session('same', '/b', 2)],
      nextCursor: 'next', complete: false, degraded: false,
    }, true)
    store.commitPage({
      items: [session('same', '/a', 3, 'new')],
      nextCursor: null, complete: true, degraded: false,
    }, false)

    expect(store.entities.size).toBe(2)
    expect(store.order).toEqual([sessionKey('/a', 'same'), sessionKey('/b', 'same')])
    expect(store.entities.get(sessionKey('/a', 'same'))?.title).toBe('new')
  })

  it('删除同步移除唯一实体并让 RECENT/收藏分组 selector 同时更新', () => {
    const store = createSessionIndexStore()
    const favorites = ref(['/a'])
    const selectors = createSessionIndexSelectors(store, favorites)
    store.commitPage({
      items: [session('s1', '/a', 2), session('s2', '/b', 1)],
      nextCursor: null, complete: true, degraded: false,
    }, true)

    store.remove('/a', 's1')

    expect(selectors.sessions.value).toEqual([])
    expect(selectors.projectGroups.value['a']).toEqual([])
    expect(selectors.fullMerged.value.map((item) => item.id)).toEqual(['s2'])
  })

  it('状态 selector 按 directory+sessionID 复合键投影给会话行', () => {
    const store = createSessionIndexStore()
    const selectors = createSessionIndexSelectors(store, ref([]))
    store.commitPage({
      items: [session('same', '/a', 2), session('same', '/b', 1)],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)
    store.replaceStatuses({ same: { type: 'busy' } })

    expect(selectors.statuses.value).toEqual({
      [sessionKey('/a', 'same')]: { type: 'busy' },
      [sessionKey('/b', 'same')]: { type: 'busy' },
    })
  })

  it('本地标题更新只命中 directory+sessionID 复合键', () => {
    const store = createSessionIndexStore()
    store.commitPage({
      items: [session('same', '/a', 2, 'A'), session('same', '/b', 1, 'B')],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)

    store.updateTitle('/a', 'same', 'renamed')

    expect(store.entities.get(sessionKey('/a', 'same'))?.title).toBe('renamed')
    expect(store.entities.get(sessionKey('/b', 'same'))?.title).toBe('B')
  })

  it('Recent 严格收藏过滤、按子活动排序且恒定最多 10；projectGroups 保留完整根索引', () => {
    const root = createSessionIndexStore()
    const topology = createSessionIndexStore()
    const favorites = ref(['/a'])
    const selectors = createSessionIndexSelectors(root, favorites, topology)
    root.commitPage({
      items: [
        ...Array.from({ length: 12 }, (_, index) => session(`a${index}`, '/a', index + 1)),
        session('other-hot', '/b', 100),
      ],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)
    topology.commitPage({
      items: [
        session('child', '/a', 200, 'child', 'a0'),
        session('grandchild', '/a', 300, 'grandchild', 'child'),
      ],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)

    expect(selectors.sessions.value).toHaveLength(10)
    expect(selectors.sessions.value[0]?.id).toBe('a0')
    expect(selectors.sessions.value.every((item) => item.directory === '/a')).toBe(true)
    expect(selectors.fullMerged.value).toHaveLength(13)
    expect(selectors.projectGroups.value.a).toHaveLength(12)
    expect(selectors.projectGroups.value.b).toHaveLength(1)
    expect(selectors.childActivityOf('/a', 'a0')).toBe(300)
    expect(selectors.rootSessionIDOf('/a', 'child')).toBe('a0')
    expect(selectors.rootSessionIDOf('/a', 'grandchild')).toBe('a0')
    expect(selectors.rootSessionIDOf('/a', 'a0')).toBeNull()
    expect(selectors.rootSessionIDOf('/b', 'grandchild')).toBeNull()
  })

  it('composite 只从 topologyIndex 构树，rootIndex 只提供根与共享 status', () => {
    const root = createSessionIndexStore()
    const topology = createSessionIndexStore()
    const selectors = createSessionIndexSelectors(root, ref(['/a']), topology)
    root.commitPage({
      items: [session('root', '/a', 1)],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)
    topology.commitPage({
      items: [session('child', '/a', 2, 'child', 'root')],
      nextCursor: null,
      complete: true,
      degraded: false,
    }, true)
    root.setStatus('child', { type: 'busy' })

    expect(selectors.fullMerged.value.map((item) => item.id)).toEqual(['root'])
    expect(selectors.compositeStatuses.value.get(sessionKey('/a', 'root'))).toMatchObject({
      selfBusy: false,
      busyChildCount: 1,
      busyChildTitleSamples: ['child'],
    })
  })
})

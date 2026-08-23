import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { SessionSkeletonV4 } from '../../api/contracts'
import { createSessionIndexSelectors } from './sessionSelectors'
import { createSessionIndexStore, sessionKey } from './sessionIndexStore'

function session(id: string, directory: string, updated: number, title = id): SessionSkeletonV4 {
  return {
    id,
    directory,
    parentID: null,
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

    expect(selectors.sessions.value.map((item) => item.id)).toEqual(['s2'])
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
})

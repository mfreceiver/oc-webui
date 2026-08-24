import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionSkeletonV4 } from '../../api/contracts'
import { clear } from '../../api/cache'
import RecentSessionsSection from './RecentSessionsSection.vue'

const root: SessionSkeletonV4 = {
  id: 'root', directory: '/repo', parentID: null, projectID: null, title: '根会话', agent: null,
  model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

const child: SessionSkeletonV4 = {
  ...root,
  id: 'child',
  parentID: 'root',
  title: '真实契约子会话',
}

afterEach(() => {
  clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RecentSessionsSection child loading integration', () => {
  it('按全局 v4 sessions envelope 加载子会话且不显示失败', async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = new URL(String(input), 'http://test')
      expect(url.pathname).toBe('/slimapi/sessions')
      expect(url.searchParams.get('parent')).toBe('root')
      expect(url.searchParams.get('limit')).toBe('500')
      expect(url.searchParams.get('directory')).toBeNull()
      return Promise.resolve(new Response(JSON.stringify({
        items: [child],
        nextCursor: null,
        complete: true,
        degraded: false,
      }), { headers: { 'Content-Type': 'application/json' } }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const wrapper = mount(RecentSessionsSection, {
      props: {
        sessions: [root],
        statuses: {},
        partial: [],
        hasMore: false,
        loading: false,
        error: null,
        pendingSids: new Set<string>(),
        selectedId: null,
      },
    })

    await wrapper.get('[aria-label="展开子会话"]').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('真实契约子会话')
    expect(wrapper.text()).not.toContain('子会话加载失败')
  })
})

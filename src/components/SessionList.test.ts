import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import SessionList from './SessionList.vue'
import type { SessionSkeleton, SessionStatusEntry } from '../api/protocol'

const sessions: SessionSkeleton[] = [
  { id: 'abcdefgh1234567890', directory: '/w', time: { updated: new Date(Date.now() - 3 * 60_000).toISOString() } }, // 无 title → id 前 12 位
  { id: 's-retry', directory: '/w', title: '重试中的会话', time: { updated: new Date(Date.now() - 2 * 3_600_000).toISOString() } },
  { id: 's-idle', directory: '/w', title: '空闲会话', time: { updated: new Date(Date.now() - 26 * 3_600_000).toISOString() } },
]

const statuses: Record<string, SessionStatusEntry> = {
  abcdefgh1234567890: { type: 'busy', turnIncarnation: 1, turn: 2 },
  's-retry': { type: 'retry' },
  's-idle': { type: 'idle' },
}

function mountList(overrides: Partial<{ sessions: SessionSkeleton[]; statuses: Record<string, SessionStatusEntry>; loading: boolean }> = {}) {
  return mount(SessionList, {
    props: {
      sessions: overrides.sessions ?? sessions,
      statuses: overrides.statuses ?? statuses,
      loading: overrides.loading ?? false,
      search: '',
    },
  })
}

describe('SessionList', () => {
  it('renders titles with id-prefix fallback and relative times', () => {
    const wrapper = mountList()
    const items = wrapper.findAll('[data-testid="session-item"]')
    expect(items).toHaveLength(3)
    expect(items[0].text()).toContain('abcdefgh1234') // id 前 12 位
    expect(items[0].text()).toContain('3 分钟前')
    expect(items[1].text()).toContain('重试中的会话')
    expect(items[1].text()).toContain('2 小时前')
    expect(items[2].text()).toContain('1 天前')
  })

  it('shows busy (warn) / retry (fail) badges and no badge for idle', () => {
    const wrapper = mountList()
    const badges = wrapper.findAll('[data-testid="session-badge"]')
    expect(badges).toHaveLength(2) // busy + retry；idle 无徽标
    expect(badges[0].classes()).toContain('badge--busy')
    expect(badges[0].text()).toBe('忙')
    expect(badges[1].classes()).toContain('badge--retry')
    expect(badges[1].text()).toBe('重试')
  })

  it('emits update:search on input', async () => {
    const wrapper = mountList()
    await wrapper.get('[data-testid="session-search"]').setValue('调试')
    expect(wrapper.emitted('update:search')).toEqual([['调试']])
  })

  it('emits select with the clicked session skeleton', async () => {
    const wrapper = mountList()
    await wrapper.findAll('[data-testid="session-item"]')[1].trigger('click')
    expect(wrapper.emitted('select')).toEqual([[sessions[1]]])
  })

  it('shows the empty state when there are no sessions', () => {
    const wrapper = mountList({ sessions: [] })
    expect(wrapper.get('[data-testid="session-empty"]').text()).toBe('暂无会话')
    expect(wrapper.findAll('[data-testid="session-item"]')).toHaveLength(0)
  })

  it('shows the loading state instead of the list while loading', () => {
    const wrapper = mountList({ loading: true })
    expect(wrapper.get('[data-testid="session-loading"]').text()).toBe('加载中…')
    expect(wrapper.findAll('[data-testid="session-item"]')).toHaveLength(0)
  })
})

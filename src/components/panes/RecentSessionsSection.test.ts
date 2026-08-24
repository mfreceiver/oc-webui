import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { describe, expect, it } from 'vitest'
import type { SessionSkeletonV4 } from '../../api/contracts'
import RecentSessionsSection from './RecentSessionsSection.vue'

const session: SessionSkeletonV4 = {
  id: 's1', directory: '/repo', parentID: null, projectID: null, title: '会话', agent: null,
  model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

function props(sessions: SessionSkeletonV4[], loading: boolean) {
  return {
    sessions,
    statuses: {},
    partial: [],
    hasMore: true,
    loading,
    error: null,
    pendingSids: new Set<string>(),
    selectedId: null,
  }
}

describe('RecentSessionsSection loading presentation', () => {
  it('空索引 initial 只在标题显示一个 spinner', () => {
    const wrapper = mount(RecentSessionsSection, {
      props: props([], true),
      global: { stubs: { SessionRow: true } },
    })
    expect(wrapper.findAll('[aria-label="刷新中"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="recent-append-spinner"]').exists()).toBe(false)
  })

  it('已有实体 append 不在标题显示 spinner，只在列表尾部显示一个', () => {
    const wrapper = mount(RecentSessionsSection, {
      props: props([session], true),
      global: { stubs: { SessionRow: true } },
    })
    expect(wrapper.find('[aria-label="刷新中"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="recent-append-spinner"]')).toHaveLength(1)
  })

  it('根行活动时间取子树最大值，且未展开时标记选中子会话所属父行', () => {
    const SessionRowProbe = defineComponent({
      name: 'SessionRowProbe',
      props: {
        activity: { type: Number, default: null },
        descendantSelected: { type: Boolean, default: false },
      },
      template: '<div data-testid="session-row-probe" />',
    })
    const childActivityOf = () => 9000
    const wrapper = mount(RecentSessionsSection, {
      props: {
        ...props([session], false),
        selectedId: 'child',
        selectedParentId: 's1',
        childActivityOf,
      },
      global: { stubs: { SessionRow: SessionRowProbe } },
    })

    const row = wrapper.getComponent(SessionRowProbe)
    expect(row.props('activity')).toBe(9000)
    expect(row.props('descendantSelected')).toBe(true)
  })
})

import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import type { SessionSkeletonV4 } from '../../api/contracts'
import RecentSessionsSection from './RecentSessionsSection.vue'

const recentSessionsSectionSource = readFileSync('src/components/panes/RecentSessionsSection.vue', 'utf8')
const { getChildrenMock } = vi.hoisted(() => ({ getChildrenMock: vi.fn() }))

vi.mock('../../api/resources/sessions', () => ({ getChildren: getChildrenMock }))

const session: SessionSkeletonV4 = {
  id: 's1', directory: '/repo', parentID: null, projectID: null, title: '会话', agent: null,
  model: null, time: { created: 1, updated: 1, archived: null }, summary: null,
  tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null,
  tokens_cache_write: null, revert: null, partial: false, degraded: false,
}

const child: SessionSkeletonV4 = {
  ...session,
  id: 'child',
  parentID: 's1',
  title: '子会话',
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
  beforeEach(() => {
    getChildrenMock.mockReset()
  })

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

  it('运行中的展开子会话使用 spinner 并抑制 pending 指示器', async () => {
    getChildrenMock.mockResolvedValue([child])
    const SessionRowProbe = defineComponent({
      name: 'SessionRowProbe',
      emits: ['toggle-expand'],
      template: '<button data-testid="expand-probe" @click="$emit(\'toggle-expand\')" />',
    })
    const wrapper = mount(RecentSessionsSection, {
      props: {
        ...props([session], false),
        statuses: { '/repo\0child': { type: 'busy' } },
        pendingSids: new Set(['child']),
      },
      global: { stubs: { SessionRow: SessionRowProbe } },
    })

    await wrapper.get('[data-testid="expand-probe"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="child-badge-pending"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="child-meta-busy-spinner"]').classes()).toContain('spinner')
  })

  it('keeps the collapse control neutral instead of binding it to a directory hash color', () => {
    const collapseToggle = recentSessionsSectionSource.match(/<button[^>]*class="collapse-toggle"[\s\S]*?<\/button>/)?.[0]

    expect(recentSessionsSectionSource).not.toContain('collapseToggleHashStyle')
    expect(recentSessionsSectionSource).not.toContain('--recent-collapse-color')
    expect(collapseToggle).toBeDefined()
    expect(collapseToggle).not.toContain(':style=')
    expect(recentSessionsSectionSource).toMatch(/\.collapse-toggle:hover,\s*\.collapse-toggle\[aria-expanded='true'\]\s*\{[^}]*color:\s*var\(--on-surface-variant\);/s)
  })
})

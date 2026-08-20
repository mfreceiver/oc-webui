import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getChildren } from '../../api/endpoints'
import type { SessionSkeleton } from '../../api/protocol'
import { projectColorOf } from '../../utils/projectColor'
import RecentSessionsSection from './RecentSessionsSection.vue'

vi.mock('../../api/endpoints', () => ({ getChildren: vi.fn() }))

const getChildrenMock = vi.mocked(getChildren)

function sess(id: string, dir: string, overrides: Partial<SessionSkeleton> = {}): SessionSkeleton {
  return {
    id,
    directory: dir,
    title: id,
    time: { updated: '2026-08-18T10:00:00Z' },
    ...overrides,
  }
}

function mountSection(sessions: SessionSkeleton[], extra: Record<string, unknown> = {}) {
  return mount(RecentSessionsSection, {
    props: {
      sessions,
      statuses: {},
      activityByKey: {},
      partial: [],
      hasMore: false,
      loading: false,
      error: null,
      pendingSids: new Set<string>(),
      selectedId: null,
      ...extra,
    },
  })
}

beforeEach(() => {
  getChildrenMock.mockReset()
})

describe('RecentSessionsSection 子会话展开（左栏改造需求 2）', () => {
  it('展开触发 getChildren(sid, directory)；收起再展开不重复拉取（组件内缓存）', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    expect(getChildrenMock).toHaveBeenCalledTimes(1)
    expect(getChildrenMock).toHaveBeenCalledWith('root-1', '/p/a')

    await wrapper.get('[data-testid="session-expand"]').trigger('click') // 收起
    expect(wrapper.find('[data-testid="session-children"]').exists()).toBe(false)
    await wrapper.get('[data-testid="session-expand"]').trigger('click') // 再展开 → 命中缓存
    expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true)
    expect(getChildrenMock).toHaveBeenCalledTimes(1)
  })

  it('子行点击 → emit select 携带子会话 id/directory（走既有选择链直达子会话）', async () => {
    getChildrenMock.mockResolvedValue([
      sess('child-2', '/p/a', { parentID: 'root-1', agent: 'builder' }),
    ])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    await wrapper.get('[data-testid="session-child-row"]').trigger('click')

    const events = wrapper.emitted('select')
    expect(events).toHaveLength(1)
    expect(events![0]).toEqual([{ id: 'child-2', directory: '/p/a' }])
  })

  it('空态：getChildren 返回空数组 → 「无子会话」提示且不渲染子行', async () => {
    getChildrenMock.mockResolvedValue([])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-children-empty"]').exists()).toBe(true),
    )
    expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('无子会话')
  })

  it('失败态：getChildren 拒绝 → 「子会话加载失败」提示', async () => {
    getChildrenMock.mockRejectedValue(new Error('boom'))
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-children-error"]').exists()).toBe(true),
    )
    expect(wrapper.text()).toContain('子会话加载失败')
  })

  it('加载中显示「加载子会话中…」，完成后消失', async () => {
    let resolveKids!: (v: SessionSkeleton[]) => void
    getChildrenMock.mockImplementation(
      () => new Promise((resolve) => { resolveKids = resolve as typeof resolveKids }),
    )
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    expect(wrapper.find('[data-testid="session-children-loading"]').exists()).toBe(true)

    resolveKids([])
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-children-loading"]').exists()).toBe(false),
    )
  })

  it('子行渲染 agent 名/更新时间并按更新时间降序排列', async () => {
    getChildrenMock.mockResolvedValue([
      sess('c-old', '/p/a', {
        parentID: 'root-1',
        agent: 'sweeper',
        time: { updated: '2026-08-16T10:00:00Z' },
      }),
      sess('c-new', '/p/a', {
        parentID: 'root-1',
        agent: 'planner',
        time: { updated: '2026-08-18T10:00:00Z' },
      }),
    ])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.findAll('[data-testid="session-child-row"]').length).toBe(2),
    )
    const rows = wrapper.findAll('[data-testid="session-child-row"]')
    expect(rows[0]!.text()).toContain('c-new')
    expect(rows[0]!.text()).toContain('planner')
    expect(rows[1]!.text()).toContain('c-old')
  })

  it('③ 兜底：updated 相同 created 不同 → 按 created 倒序 tie-break', async () => {
    getChildrenMock.mockResolvedValue([
      sess('c-older', '/p/a', {
        parentID: 'root-1',
        time: { updated: '2026-08-18T10:00:00Z', created: '2026-08-10T00:00:00Z' },
      }),
      sess('c-newer', '/p/a', {
        parentID: 'root-1',
        time: { updated: '2026-08-18T10:00:00Z', created: '2026-08-17T00:00:00Z' },
      }),
    ])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.findAll('[data-testid="session-child-row"]').length).toBe(2),
    )
    const rows = wrapper.findAll('[data-testid="session-child-row"]')
    expect(rows[0]!.text()).toContain('c-newer')
    expect(rows[1]!.text()).toContain('c-older')
  })

  it('③ 兜底：updated/created 全 0（缺失/非法）→ 保持 getChildren 返回原序', async () => {
    getChildrenMock.mockResolvedValue([
      sess('c-first', '/p/a', { parentID: 'root-1', time: {} }),
      sess('c-second', '/p/a', { parentID: 'root-1', time: { updated: 'not-a-date' } }),
    ])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.findAll('[data-testid="session-child-row"]').length).toBe(2),
    )
    const rows = wrapper.findAll('[data-testid="session-child-row"]')
    expect(rows[0]!.text()).toContain('c-first')
    expect(rows[1]!.text()).toContain('c-second')
  })

  it('⑤ 活跃徽标左置：busy 徽标为子行第一个子元素（标题前）', async () => {
    getChildrenMock.mockResolvedValue([sess('c-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')], {
      statuses: { '/p/a\0c-1': { type: 'busy' } },
    })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const row = wrapper.get('[data-testid="session-child-row"]')
    const badge = wrapper.get('[data-testid="child-badge-busy"]')
    expect(row.element.firstElementChild).toBe(badge.element)
    // 标题（含 agent·时间 meta）在徽标之后。
    expect(row.element.children[1]!.textContent).toContain('c-1')
  })

  it('⑤ 非活跃态：idle 子行无徽标占位，标题为第一个子元素', async () => {
    getChildrenMock.mockResolvedValue([sess('c-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')], {
      statuses: { '/p/a\0c-1': { type: 'idle' } },
    })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const row = wrapper.get('[data-testid="session-child-row"]')
    expect(wrapper.find('[data-testid="child-badge-busy"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="child-badge-pending"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="child-badge-retry"]').exists()).toBe(false)
    expect(wrapper.findAll('.recent__child-badge').length).toBe(0)
    expect(row.element.firstElementChild?.textContent).toContain('c-1')
  })

  it('② 近期会话条目渲染项目主题色点（SessionRow 副标题目录名左侧）', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')])
    const dot = wrapper.find('[data-testid="session-project-dot"]')
    expect(dot.exists()).toBe(true)
    expect(dot.attributes('style')).toContain(`background-color: ${projectColorOf('/p/a')}`)
    const subtitle = wrapper.get('.session-row__subtitle')
    expect(subtitle.element.firstElementChild).toBe(dot.element)
  })
})

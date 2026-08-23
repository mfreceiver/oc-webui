import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { getChildren } from '../../api/resources/sessions'
import type { SessionSkeleton } from '../../api/protocol'
import { sessionKey, type CompositeStatus } from '../../features/sessions/sessionIndexStore'
import { directoryColor } from '../../composables/useDirectoryColor'
import RecentSessionsSection from './RecentSessionsSection.vue'
import SessionRow from './SessionRow.vue'
import recentSource from './RecentSessionsSection.vue?raw'

vi.mock('../../api/resources/sessions', () => ({ getChildren: vi.fn() }))

const getChildrenMock = vi.mocked(getChildren) as unknown as Mock<
  (sessionID: string, options: { directory: string }) => Promise<SessionSkeleton[]>
>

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
  it('标题不显示计数，右侧只保留加载状态与折叠控制', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')])

    expect(wrapper.get('h2').text()).toBe('近期会话')
    expect(wrapper.find('[data-testid="recent-section-count"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="create-session"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="link-project-add"]').exists()).toBe(false)
    expect(wrapper.emitted('browseDirectory')).toBeUndefined()
  })

  it('折叠箭头在展开或 hover 时消费当前根会话的 hash 色；子会话沿用所属根目录', () => {
    const wrapper = mountSection([sess('root-1', '/root/project')], {
      selectedId: 'child-1',
      selectedParentId: 'root-1',
    })
    const toggle = wrapper.get('[data-testid="recent-collapse-toggle"]')

    expect(toggle.attributes('style')).toContain(`--recent-collapse-color: ${directoryColor('/root/project')}`)
    expect(recentSource).toMatch(/\.collapse-toggle:hover[\s\S]*?color:\s*var\(--recent-collapse-color,/)
    expect(recentSource).toMatch(/\.collapse-toggle\[aria-expanded=['"]true['"]\][\s\S]*?color:\s*var\(--recent-collapse-color,/)
  })

  it('由左栏共享中轨滚动，标题采用加高的强调栏', () => {
    expect(recentSource).toContain('height: 44px')
    expect(recentSource).toContain('background: var(--surface-band)')
    expect(recentSource).toContain('overflow: visible')
    expect(recentSource).not.toContain('overflow-y: auto')
  })

  it('展开触发 getChildren(sid, directory)；收起再展开不重复拉取（组件内缓存）', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    expect(getChildrenMock).toHaveBeenCalledTimes(1)
    expect(getChildrenMock).toHaveBeenCalledWith('root-1', { directory: '/p/a' })

    await wrapper.get('[data-testid="session-expand"]').trigger('click') // 收起
    expect(wrapper.find('[data-testid="session-children"]').exists()).toBe(false)
    await wrapper.get('[data-testid="session-expand"]').trigger('click') // 再展开 → 命中缓存
    expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true)
    expect(getChildrenMock).toHaveBeenCalledTimes(1)
  })

  it('行首三角与已关联项目行统一：row-chevron 共享类 + 18px 三角 + aria-expanded', async () => {
    getChildrenMock.mockResolvedValue([])
    const wrapper = mountSection([sess('root-1', '/p/a')])
    const expandBtn = wrapper.get('[data-testid="session-expand"]')
    // 两区共享三角列类（列宽/颜色单一来源 style.css .row-chevron）
    expect(expandBtn.classes()).toContain('row-chevron')
    expect(expandBtn.get('svg').attributes('width')).toBe('18')
    expect(expandBtn.get('svg').attributes('height')).toBe('18')
    expect(expandBtn.attributes('aria-expanded')).toBe('false')
    await expandBtn.trigger('click')
    expect(expandBtn.attributes('aria-expanded')).toBe('true')
  })

  it('spinner 冻结修复：animation-delay 为挂载快照，重渲染不重算（不再逐渲染 seek 动画）', async () => {
    vi.setSystemTime(1_700_000_000_000)
    const wrapper = mountSection([sess('root-1', '/p/a')], { loading: true })
    const delay = wrapper.get('.recent__actions .spinner').attributes('style')
    expect(delay).toMatch(/animation-delay:\s*-\d+\.\d{3}s/)
    // 拨时钟 +300ms 再触发无关重渲染：若模板逐渲染实时重算 delay（冻结 bug 根因
    // 路径——每次重写内联 animation-delay 令浏览器 seek 运行中动画），值必变；
    // 挂载快照语义下保持不变。
    vi.setSystemTime(1_700_000_000_300)
    await wrapper.setProps({ hasMore: true })
    expect(wrapper.get('.recent__actions .spinner').attributes('style')).toBe(delay)
    // 源码层锁死用法：spinner 一律走 SyncedSpinner（元素挂载时采样），本组件
    // 不再直接触碰 syncedSpinnerStyle。
    expect(recentSource).not.toContain('syncedSpinnerStyle')
    expect(recentSource).toMatch(/<SyncedSpinner\b/)
    vi.useRealTimers()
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

  it('wire v4 数字 epoch ms：根行副标题显示相对时间（非 —）；子会话按 updated 降序', async () => {
    const now = Date.now()
    getChildrenMock.mockResolvedValue([
      // 子会话时间戳：用远大于漂移偏差的差值，确保稳定落入目标粒度
      sess('c-old', '/p/a', { parentID: 'root-1', time: { updated: now - 14_400_000 } }), // 4 hr
      sess('c-new', '/p/a', { parentID: 'root-1', time: { updated: now - 59_000 } }),     // 59 sec
    ])
    const wrapper = mountSection([sess('root-1', '/p/a', { time: { updated: now - 7_200_000 } })])

    // 根行副标题：数字时间戳 → 相对时间（修复前 Date.parse(数字) → NaN → 占位符）
    // 注：useNowTick 为模块级单例，now 值可能略早于本测试的 Date.now()，
    // 因此使用远大于漂移偏差的差值（2h→稳定落入 hr 粒度）。
    const subtitle = wrapper.get('.session-row__subtitle').text()
    expect(subtitle).toMatch(/\d+ hr/)
    expect(subtitle).not.toContain('-')

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.findAll('[data-testid="session-child-row"]').length).toBe(2),
    )
    const rows = wrapper.findAll('[data-testid="session-child-row"]')
    expect(rows[0]!.text()).toContain('c-new')
    expect(rows[1]!.text()).toContain('c-old')
    // 子行 meta 相对时间同样正确（childMeta）
    // 注：useNowTick.now 为模块级单例，可能略早于 Date.now()，
    // 因此只校验单位而非精确数值。
    expect(rows[0]!.text()).toMatch(/\d+ sec/)
    expect(rows[1]!.text()).toMatch(/\d+ hr/)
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

  it('忙碌子行：agent 名保留，spinner 顶替时间位（右侧 meta）', async () => {
    getChildrenMock.mockResolvedValue([
      sess('c-1', '/p/a', { parentID: 'root-1', agent: 'explorer' }),
    ])
    const wrapper = mountSection([sess('root-1', '/p/a')], {
      statuses: { '/p/a\0c-1': { type: 'busy' } },
    })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const row = wrapper.get('[data-testid="session-child-row"]')
    expect(wrapper.find('[data-testid="child-badge-busy"]').exists()).toBe(false)
    expect(row.element.firstElementChild?.textContent).toContain('c-1')
    const meta = row.get('[data-testid="child-meta-busy"]').element.parentElement
    expect(row.element.lastElementChild).toBe(meta)
    // agent 名保留显示，时间被 spinner 顶替（无相对时间文本）
    expect(meta?.textContent).toContain('explorer')
    expect(meta?.textContent).not.toMatch(/刚刚|分钟前|小时前/)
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

  it('② 近期会话条目渲染项目主题色点（SessionRow 副标题目录名左侧，与 hash 色同源 directoryColor）', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')])
    const dot = wrapper.find('[data-testid="session-project-dot"]')
    expect(dot.exists()).toBe(true)
    expect(dot.attributes('style')).toContain(`background-color: ${directoryColor('/p/a')}`)
    const subtitle = wrapper.get('.session-row__subtitle')
    expect(subtitle.element.firstElementChild).toBe(dot.element)
  })
})

describe('RecentSessionsSection 需求⑦ 子条目高亮 + rename 转发', () => {
  it('子行 selectedId 匹配时加 class recent__child-row--selected', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')], { selectedId: 'child-1' })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const childRow = wrapper.get('[data-testid="session-child-row"]')
    expect(childRow.classes()).toContain('recent__child-row--selected')
  })

  it('子行选中与 spinner 均继承所属根会话的 hash 色', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/r/a')], { selectedId: 'child-1' })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const childRow = wrapper.get('[data-testid="session-child-row"]')
    expect(childRow.attributes('style')).toContain(`--session-selected: ${directoryColor('/r/a')}2E`)
    expect(childRow.attributes('style')).toContain(`--spin-tint: ${directoryColor('/r/a')}`)
  })

  it('子行 selectedId 不匹配时无 selected class', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')], { selectedId: 'other-id' })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    const childRow = wrapper.get('[data-testid="session-child-row"]')
    expect(childRow.classes()).not.toContain('recent__child-row--selected')
  })

  it('选中子会话时向根行传 descendantSelected=true', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')], { selectedId: 'child-1' })

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    await vi.waitFor(() =>
      expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
    )
    // 根行 SessionRow 收到 descendantSelected prop
    const rootRow = wrapper.getComponent(SessionRow)
    expect(rootRow.props('descendantSelected')).toBe(true)
  })

  it('选中根行自身时 descendantSelected=false（不高亮三角）', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')], { selectedId: 'root-1' })
    const rootRow = wrapper.getComponent(SessionRow)
    expect(rootRow.props('descendantSelected')).toBe(false)
  })

  it('rename 事件从 SessionRow 向上转发', async () => {
    getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
    const wrapper = mountSection([sess('root-1', '/p/a')])

    // 通过根 SessionRow 触发 rename
    const rootRow = wrapper.getComponent(SessionRow)
    const payload = { session: sess('root-1', '/p/a'), returnFocusEl: null as HTMLElement | null }
    rootRow.vm.$emit('rename', payload)
    expect(wrapper.emitted('rename')).toHaveLength(1)
    expect(wrapper.emitted('rename')![0]).toEqual([payload])
  })

  describe('Lane J2 selectedParentId（缺陷 1 回归）', () => {
    it('selectedParentId 匹配根 id → descendantSelected=true（从未展开/未加载 children）', () => {
      const wrapper = mountSection([sess('root-1', '/p/a')], {
        selectedId: 'child-1',
        selectedParentId: 'root-1',
      })
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('descendantSelected')).toBe(true)
    })

    it('selectedParentId 不匹配 → descendantSelected=false', () => {
      const wrapper = mountSection([sess('root-1', '/p/a')], {
        selectedId: 'child-1',
        selectedParentId: 'other-root',
      })
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('descendantSelected')).toBe(false)
    })

    it('selectedParentId 缺省 → 回退本地 children 缓存（兼容旧行为）', async () => {
      getChildrenMock.mockResolvedValue([sess('child-1', '/p/a', { parentID: 'root-1' })])
      const wrapper = mountSection([sess('root-1', '/p/a')], { selectedId: 'child-1' })
      // 展开后 isDescendantSelected 命中 children 缓存
      await wrapper.get('[data-testid="session-expand"]').trigger('click')
      await vi.waitFor(() =>
        expect(wrapper.find('[data-testid="session-child-row"]').exists()).toBe(true),
      )
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('descendantSelected')).toBe(true)
    })
  })

  describe('Lane J2 per-root 副标题（缺陷 2 回归）', () => {
    it('childActivityOf 返回晚于根 updated → SessionRow activity 取子活动时间', () => {
      const childTs = Date.parse('2026-08-20T10:00:00Z')
      const wrapper = mountSection(
        [sess('root-1', '/p/a', { time: { updated: '2026-08-18T10:00:00Z' } })],
        {
          childActivityOf: (dir: string, sid: string) =>
            dir === '/p/a' && sid === 'root-1' ? childTs : null,
        },
      )
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('activity')).toBe(childTs)
    })

    it('childActivityOf 无子活动 → SessionRow activity 取根自身 updated', () => {
      const selfTs = Date.parse('2026-08-18T10:00:00Z')
      const wrapper = mountSection(
        [sess('root-1', '/p/a', { time: { updated: '2026-08-18T10:00:00Z' } })],
      )
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('activity')).toBe(selfTs)
    })

    it('childActivityOf 早于根 updated → SessionRow activity 取根自身 updated', () => {
      const selfTs = Date.parse('2026-08-18T10:00:00Z')
      const wrapper = mountSection(
        [sess('root-1', '/p/a', { time: { updated: '2026-08-18T10:00:00Z' } })],
        {
        childActivityOf: (dir: string, sid: string) =>
          dir === '/p/a' && sid === 'root-1' ? Date.parse('2026-08-16T10:00:00Z') : null,
      })
      const rootRow = wrapper.getComponent(SessionRow)
      expect(rootRow.props('activity')).toBe(selfTs)
    })
  })
})

describe('T8（ux-batch-d #6/#8）：composite 下发与强制中止转发', () => {
  const busyComposite: CompositeStatus = {
    selfBusy: false,
    busyChildCount: 2,
    busyChildTitleSamples: ['子甲', '子乙'],
    busyChildOverflowCount: 0,
  }

  it('指定复合键 entry 经 compositeStatuses props 到达对应 SessionRow（主 busy 徽标渲染）', () => {
    const map = new Map([[sessionKey('/p/a', 'root-1'), busyComposite]])
    const wrapper = mountSection([sess('root-1', '/p/a')], { compositeStatuses: map })
    const row = wrapper.getComponent(SessionRow)
    expect(row.props('composite')).toEqual(busyComposite)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('子任务 2')
  })

  it('topologyIncomplete=true → SessionRow 收到并渲染「?」；另一行不受影响', () => {
    const wrapper = mountSection([sess('root-1', '/p/a'), sess('root-2', '/p/a')], {
      compositeStatuses: new Map([[sessionKey('/p/a', 'root-2'), busyComposite]]),
      topologyIncomplete: true,
    })
    const rows = wrapper.findAllComponents(SessionRow)
    expect(rows[0]!.props('topologyIncomplete')).toBe(true)
    expect(rows[1]!.props('topologyIncomplete')).toBe(true)
    // root-1 无 composite 且 incomplete → ?；root-2 有 busy 子 → 主 busy。
    const badges = wrapper.findAll('[data-testid="badge-unknown"]')
    expect(badges).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="badge-busy"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="badge-sub"]')).toHaveLength(0)
  })

  it('topologyComplete + 无 entry → 不渲染「?」（已确认无子任务）', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')], { topologyIncomplete: false })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
  })

  it('SessionRow force-abort → RecentSessionsSection 原样上抛（真实菜单链）', async () => {
    const map = new Map([[sessionKey('/p/a', 'root-1'), busyComposite]])
    const wrapper = mountSection([sess('root-1', '/p/a')], { compositeStatuses: map })
    await wrapper.get('[data-testid="session-menu-trigger"]').trigger('click')
    const btn = document.body.querySelector<HTMLElement>('[data-testid="session-action-force-abort"]')
    expect(btn).not.toBeNull()
    btn!.click()
    await flushPromisesPlain()
    expect(wrapper.emitted('forceAbort')?.[0]).toEqual([{ rootId: 'root-1', directory: '/p/a' }])
  })
})

/** 本文件未引入 flushPromises——await 一个微任务拍即可。 */
async function flushPromisesPlain(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('v4 页级降级标记（degraded 驱动，弱化常显）', () => {
  it('degraded true → 渲染 recent__notice「数据可能滞后，列表可能不完整」', () => {
    const wrapper = mountSection([sess('root-1', '/p/a')], { degraded: true })
    const notice = wrapper.find('[data-testid="recent-degraded"]')
    expect(notice.exists()).toBe(true)
    expect(notice.classes()).toContain('recent__notice')
    expect(notice.text()).toBe('数据可能滞后，列表可能不完整')
  })

  it('degraded false / 缺省 → 不渲染降级标记', () => {
    const off = mountSection([sess('root-1', '/p/a')], { degraded: false })
    expect(off.find('[data-testid="recent-degraded"]').exists()).toBe(false)
    const omitted = mountSection([sess('root-1', '/p/a')])
    expect(omitted.find('[data-testid="recent-degraded"]').exists()).toBe(false)
  })
})

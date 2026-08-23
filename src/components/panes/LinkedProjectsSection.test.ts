import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import type { SessionSkeleton } from '../../api/protocol'
import linkedSource from './LinkedProjectsSection.vue?raw'
import { directoryColor } from '../../composables/useDirectoryColor'
import { sessionKey, type CompositeStatus } from '../../features/sessions/sessionIndexStore'

const session = (overrides: Record<string, unknown> = {}): SessionSkeleton =>
  ({
    id: 'root-1',
    directory: '/work/project',
    title: '根会话',
    time: { updated: '2026-08-19T10:00:00.000Z' },
    ...overrides,
  }) as SessionSkeleton

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('LinkedProjectsSection：Link 双入口（Wave 3 F1 拆分为直开按钮）', () => {
  it('由左栏共享中轨滚动，标题采用加高的强调栏', () => {
    expect(linkedSource).toContain('height: 44px')
    expect(linkedSource).toContain('background: var(--surface-band)')
    expect(linkedSource).toContain('overflow: visible')
    expect(linkedSource).not.toContain('overflow-y: auto')
  })

  it('标题只保留「查找」关联入口；浏览目录入口位于关联弹窗标题栏', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    expect(wrapper.find('[data-testid="link-project-add"]').exists()).toBe(false)
    expect(wrapper.find('.linked__empty').text()).toBe(
      '还没有已关联项目，点「查找」从有会话的目录关联，或在弹窗右上角「＋」浏览目录选取',
    )
    expect(wrapper.emitted('openFolderPicker')).toBeUndefined()
    expect(wrapper.findAll('[role="menuitem"]')).toHaveLength(0)
  })

  it('查找按钮（manage_search）直接发出 LinkProjectDialog（有会话的目录）事件', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    await wrapper.get('[data-testid="link-project-find"]').trigger('click')
    expect(wrapper.emitted('openLinkDialog')).toHaveLength(1)
  })

  it('栏目标题为「已关联项目」', () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    expect(wrapper.get('h2').text()).toBe('已关联项目')
    expect(wrapper.get('h2').text()).not.toContain('linked')
  })

  it('② 项目行名称左侧渲染主题色点（directoryColor，同目录恒同色且与近期会话/hash 色一致），行首为展开三角', () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/x', '/p/y'],
        directories: [
          { directory: '/p/x', rootSessionCount: 1, activeRootSessionCount: 1 },
          { directory: '/p/y', rootSessionCount: 1, activeRootSessionCount: 1 },
        ],
        projectGroups: {},
        partial: [],
      },
    })
    const dots = wrapper.findAll('[data-testid="project-dot"]')
    expect(dots).toHaveLength(2)
    expect(dots[0]!.attributes('aria-hidden')).toBe('true')
    expect(dots[0]!.attributes('style')).toContain(`background-color: ${directoryColor('/p/x')}`)
    expect(dots[1]!.attributes('style')).toContain(`background-color: ${directoryColor('/p/y')}`)
    // 不同目录不同色（固定样本 /p/x、/p/y djb2 % 12 实测不同）。
    expect(dots[0]!.attributes('style')).not.toBe(dots[1]!.attributes('style'))
    // 行首为展开/折叠三角号（取代原色点位置）。
    const row = wrapper.get('[data-testid="linked-project-row"]')
    const chevron = row.element.firstElementChild
    expect(chevron).not.toBeNull()
    expect(chevron!.getAttribute('data-testid')).toBe('project-chevron')
  })

  it('三角号存在且点击整行切换展开态：折叠态 → 展开 → 收起', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/work/project'],
        directories: [{ directory: '/work/project', rootSessionCount: 1, activeRootSessionCount: 1 }],
        projectGroups: {
          'work/project': [session()],
        },
        partial: [],
      },
    })
    const row = wrapper.get('[data-testid="linked-project-row"]')
    const chevron = wrapper.get('[data-testid="project-chevron"]')
    expect(chevron).toBeTruthy()
    // 初始折叠 → 子会话不可见
    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
    // 点击展开
    await row.trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1)
    // 再次点击收起
    await row.trigger('click')
    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
  })

  it('行首三角与近期会话根行统一：row-chevron 共享类 + 18px 三角 + 行级 aria-expanded（折叠▶/展开▼语义）', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/work/project'],
        directories: [{ directory: '/work/project', rootSessionCount: 1, activeRootSessionCount: 1 }],
        projectGroups: { 'work/project': [session()] },
        partial: [],
      },
    })
    const row = wrapper.get('[data-testid="linked-project-row"]')
    const chevron = wrapper.get('[data-testid="project-chevron"]')
    // 两区共享三角列类（列宽/颜色单一来源 style.css .row-chevron）
    expect(chevron.classes()).toContain('row-chevron')
    // 18px 三角（与 SessionRow session-expand 同尺寸 = --icon-sm）
    expect(chevron.get('svg').attributes('width')).toBe('18')
    expect(chevron.get('svg').attributes('height')).toBe('18')
    // 行级展开语义 + 三角方向随展开切换（chevron_right ▶ → expand_more ▼）
    expect(row.attributes('aria-expanded')).toBe('false')
    const collapsedPath = chevron.get('svg path').attributes('d')
    await row.trigger('click')
    expect(row.attributes('aria-expanded')).toBe('true')
    expect(chevron.get('svg path').attributes('d')).not.toBe(collapsedPath)
  })

  it('点击项目本体只展开共享列表中的未归档 primary 根会话，再次点击收起', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/work/project'],
        directories: [{ directory: '/work/project', rootSessionCount: 4, activeRootSessionCount: 2 }],
        // B2：展开数据源 = projectGroups（normalize 键完整分组）。
        projectGroups: {
          'work/project': [
            session(),
            session({ id: 'child-1', parentID: 'root-1', title: '分支' }),
            session({ id: 'archived', time: { updated: '2026-08-19T10:00:00.000Z', archived: true } }),
          ],
          'work/other': [session({ id: 'other', directory: '/work/other' })],
        },
        partial: [],
      },
    })

    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('根会话')
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
  })

  it('收藏目录没有已加载会话且服务器计数为 0 → 空态；partial 目录显示可能不完整提示', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/work/empty', '/work/partial'],
        directories: [
          { directory: '/work/empty', rootSessionCount: 0, activeRootSessionCount: 0 },
          { directory: '/work/partial', rootSessionCount: 5, activeRootSessionCount: 3 },
        ],
        projectGroups: {},
        // B2：partial 键为 normalizeDirKey 形式（尾斜杠变体同样命中）。
        partial: ['/work/partial/'],
      },
    })

    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.get('[data-testid="linked-project-empty"]').text()).toContain('暂无已加载的根会话')
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    await wrapper.findAll('[data-testid="linked-project-row"]')[1]!.trigger('click')
    expect(wrapper.get('[data-testid="linked-project-partial"]').text()).toContain('可能不完整')
    // M=3>0 且 N=0：不显示「暂无」假空态，改提示有 M 个会话未加载。
    expect(wrapper.get('[data-testid="linked-project-empty"]').text()).toContain('有 3 个会话未加载')
    expect(wrapper.get('[data-testid="linked-project-empty"]').text()).not.toContain('暂无')
  })
})

describe('LinkedProjectsSection：B2 展开数据完整性（projectGroups 数据源）', () => {
  it('多收藏项目会话总数超过全局 top 时，各项目展开列表仍完整（不按全局名额分配）', async () => {
    // 8 + 5 = 13 > 全局 RECENT top=10：旧实现 sessions 截断后 /p/small 可能分不到名额。
    const big = Array.from({ length: 8 }, (_, i) => session({ id: `big-${i}`, directory: '/p/big', title: `大${i}` }))
    const small = Array.from({ length: 5 }, (_, i) => session({ id: `sm-${i}`, directory: '/p/small', title: `小${i}` }))
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/big', '/p/small'],
        directories: [
          { directory: '/p/big', rootSessionCount: 8, activeRootSessionCount: 8 },
          { directory: '/p/small', rootSessionCount: 5, activeRootSessionCount: 5 },
        ],
        projectGroups: { 'p/big': big, 'p/small': small },
        partial: [],
      },
    })

    const rows = wrapper.findAll('[data-testid="linked-project-row"]')
    await rows[0]!.trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(8)
    await rows[0]!.trigger('click')
    await rows[1]!.trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(5)
    // N===M：已加载覆盖服务器计数 → 无「可能不完整」类提示。
    expect(wrapper.find('[data-testid="linked-project-coverage"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="linked-project-partial"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="linked-project-empty"]').exists()).toBe(false)
  })

  it('服务器有效计数 > 已加载数（N=0 < M）→ 提示「有 M 个会话未加载」而非「暂无」空态', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/x'],
        directories: [{ directory: '/p/x', rootSessionCount: 9, activeRootSessionCount: 3 }],
        projectGroups: {},
        partial: [],
      },
    })

    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.get('[data-testid="linked-project-empty"]').text()).toBe('有 3 个会话未加载')
    expect(wrapper.text()).not.toContain('暂无已加载的根会话')
    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
  })

  it('0 < N < M → 照常展示已加载 N 条 + 「已加载 N / 服务器有效 M」不完整提示', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/x'],
        directories: [{ directory: '/p/x', rootSessionCount: 5, activeRootSessionCount: 3 }],
        projectGroups: { 'p/x': [session({ id: 's1', directory: '/p/x', title: '仅一条' })] },
        partial: [],
      },
    })

    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="linked-project-empty"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="linked-project-coverage"]').text()).toBe(
      '已加载 1 / 服务器有效 3，列表可能不完整',
    )
  })

  it('服务器计数未知（directories 降级 null / 条目缺失）→ 维持「暂无已加载的根会话」空态', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/unknown'],
        directories: null,
        projectGroups: {},
        partial: [],
      },
    })
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.get('[data-testid="linked-project-empty"]').text()).toBe('暂无已加载的根会话')
    expect(wrapper.find('[data-testid="linked-project-coverage"]').exists()).toBe(false)
    // 计数未知（条目缺失）→ 不渲染 `N ses` 徽标；第二行只显示完整路径。
    expect(wrapper.find('.project-row__count').exists()).toBe(false)
    expect(wrapper.get('.project-row__dir').text()).toBe('/p/unknown')
    expect(wrapper.text()).not.toContain('有效会话')
  })

  it('normalizeDirKey 不同书写形式（空白 + 尾斜杠）同目录归并：分组查找与 partial 命中', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: [' /p/a/ '], // 带首尾空白 + 尾斜杠的收藏路径
        directories: [{ directory: '/p/a', rootSessionCount: 2, activeRootSessionCount: 2 }],
        // 分组键为 normalize 形式 'p/a'（去空白/首尾斜杠）→ 与收藏路径归并。
        projectGroups: {
          'p/a': [
            session({ id: 's1', directory: '/p/a', title: '归并一' }),
            session({ id: 's2', directory: '/p/a/', title: '归并二' }),
          ],
        },
        partial: ['/p/a/'], // partial 键尾斜杠变体同样命中
      },
    })

    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    expect(wrapper.get('[data-testid="linked-project-partial"]').text()).toContain('可能不完整')
    // N=2 === M=2：覆盖完整 → 无 coverage 提示
    expect(wrapper.find('[data-testid="linked-project-coverage"]').exists()).toBe(false)
  })
})

describe('LinkedProjectsSection：SF1 嵌套交互键盘事件不串扰', () => {
  function mountSection() {
    return mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/a'],
        directories: [{ directory: '/p/a', rootSessionCount: 2, activeRootSessionCount: 2 }],
        projectGroups: {
          'p/a': [
            session({ id: 's1', directory: '/p/a', title: '会话一' }),
            session({ id: 's2', directory: '/p/a', title: '会话二' }),
          ],
        },
        partial: [],
      },
    })
  }

  it('项目行自身支持 Enter/Space 键盘激活展开与收起', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('keydown', { key: 'Enter' })
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    await row.trigger('keydown', { key: ' ' })
    expect(wrapper.find('[data-testid="linked-project-session"]').exists()).toBe(false)
  })

  it('行 Space 激活抑制默认滚动（preventDefault）；Enter 不抑制', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    row.element.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(true)
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    row.element.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
  })

  it('「取消关联」按钮上按 Enter/Space：不冒泡切换父行展开态，Space 默认激活不被父行吞', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click') // 先展开
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)

    const unlink = wrapper.get('[data-testid="linked-project-unlink"]')
    await unlink.trigger('keydown', { key: 'Enter' })
    // 串扰回归：修复前 Enter 会冒泡触发父行展开/收起。
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    expect(row.attributes('aria-expanded')).toBe('true')
    expect(wrapper.emitted('projectClick')).toHaveLength(1) // 仅首次行点击

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    unlink.element.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(false) // 父行不再 .prevent 吞掉按钮 Space 激活
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    expect(row.attributes('aria-expanded')).toBe('true')
  })
})

describe('LinkedProjectsSection：B4 关联项目条目按钮重排', () => {
  function mountSection() {
    return mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/a'],
        directories: [{ directory: '/p/a', rootSessionCount: 2, activeRootSessionCount: 2 }],
        projectGroups: {
          'p/a': [
            session({ id: 's1', directory: '/p/a', title: '会话一' }),
            session({ id: 's2', directory: '/p/a', title: '会话二' }),
          ],
        },
        partial: [],
      },
    })
  }

  it('新会话按钮（IconAdd）渲染于行最右，带正确 testid/title/aria-label', () => {
    const wrapper = mountSection()
    const btn = wrapper.get('[data-testid="linked-project-new-session"]')
    expect(btn).toBeTruthy()
    expect(btn.attributes('title')).toBe('在此项目新建会话')
    expect(btn.attributes('aria-label')).toBe('在此项目新建会话')
  })

  it('新会话按钮点击 emit createInProject 且携带正确 dir，不触发现有 projectClick', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click') // 先展开，用于确认 projectClick 计数
    expect(wrapper.emitted('projectClick')).toHaveLength(1)

    const btn = wrapper.get('[data-testid="linked-project-new-session"]')
    await btn.trigger('click')
    expect(wrapper.emitted('createInProject')).toEqual([['/p/a']])
    // 不触发行展开/收起：projectClick 仍为 1
    expect(wrapper.emitted('projectClick')).toHaveLength(1)
    // 行展开态不变
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
  })

  it('取消关联按钮仍在（位置变更后）可点击 emit unlink，不触发行展开', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click')
    expect(wrapper.emitted('projectClick')).toHaveLength(1)

    const unlink = wrapper.get('[data-testid="linked-project-unlink"]')
    await unlink.trigger('click')
    expect(wrapper.find('[data-testid="dialog-root"]').exists()).toBe(true)
    await wrapper.get('[data-testid="confirm-dialog-confirm"]').trigger('click')
    expect(wrapper.emitted('unlink')).toEqual([['/p/a']])
    expect(wrapper.emitted('projectClick')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
  })

  it('新会话按钮 keydown.enter 不触发行展开，Enter/Space 不冒泡', async () => {
    const wrapper = mountSection()
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click') // 先展开
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)

    const btn = wrapper.get('[data-testid="linked-project-new-session"]')
    await btn.trigger('keydown', { key: 'Enter' })
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    expect(row.attributes('aria-expanded')).toBe('true')
    expect(wrapper.emitted('projectClick')).toHaveLength(1)

    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    btn.element.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(false) // 父行 .prevent 未吞掉按钮 Space
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(2)
    expect(row.attributes('aria-expanded')).toBe('true')
  })
})

describe('LinkedProjectsSection：SF2 取消关联纯净性', () => {
  it('取消关联只 emit unlink：零 SlimAPI 请求（fetch 未被调用）、不改 projectGroups / session.directory', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    const groups: Record<string, SessionSkeleton[]> = {
      'p/x': [
        session({ id: 'sx', directory: '/p/x', title: '项目会话' }),
      ],
    }
    const groupsBefore = structuredClone(groups)
    const wrapper = mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/x'],
        directories: [{ directory: '/p/x', rootSessionCount: 1, activeRootSessionCount: 1 }],
        projectGroups: groups,
        partial: [],
      },
    })

    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click') // 展开（也验证 unlink 点击不切换展开态）
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1)

    await wrapper.get('[data-testid="linked-project-unlink"]').trigger('click')
    expect(wrapper.emitted('unlink')).toBeUndefined()
    await wrapper.get('[data-testid="confirm-dialog-confirm"]').trigger('click')
    expect(wrapper.emitted('unlink')).toEqual([['/p/x']]) // 原始目录串透传
    expect(fetchSpy).not.toHaveBeenCalled() // 无 SlimAPI 请求（也不新发其它网络请求）
    expect(groups).toEqual(groupsBefore) // session.directory 等数据未被组件改写
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1) // 行未收起
  })
})

describe('LinkedProjectsSection：item 统一（子会话行 SessionRow 同款 + 项目行最近活跃时间）', () => {
  function mountUnified(extra: Record<string, unknown> = {}) {
    return mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/a'],
        directories: [{ directory: '/p/a', rootSessionCount: 1, activeRootSessionCount: 1 }],
        projectGroups: { 'p/a': [session()] },
        partial: [],
        ...extra,
      },
    })
  }

  it('子会话行渲染紧凑 SessionRow：单行标题/活动时间 + 右侧状态/菜单；无图标、chevron、指示点、hash 点', async () => {
    const now = Date.now()
    const wrapper = mountUnified({
      projectGroups: {
        'p/a': [
          session({ id: 's1', directory: '/p/a', title: '甲', time: { updated: new Date(now - 120_000).toISOString() } }),
        ],
      },
    })
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    const row = wrapper.get('[data-testid="linked-project-session"]')
    // 样式基座 = SessionRow；项目子行启用紧凑单行模式。
    expect(row.classes()).toContain('session-row')
    expect(row.classes()).toContain('session-row--compact')
    // 标题与活动时间同列，不再占用目录副标题行。
    expect(row.get('.session-row__title').text()).toBe('甲')
    expect(row.find('.session-row__subtitle').exists()).toBe(false)
    expect(row.get('.session-row__activity').text()).toMatch(/^\d+ min$/)
    expect(row.find('[data-testid="session-indent-dot"]').exists()).toBe(false)
    // 右侧状态/菜单分别与项目行的取消关联/新建会话操作列同轴。
    expect(row.find('[data-testid="session-menu-trigger"]').exists()).toBe(true)
    expect(linkedSource).toMatch(/\.project-row__actions\s*\{[\s\S]*?width:\s*var\(--pane-row-action-lane\)/)
    expect(linkedSource).toMatch(/\.project-row__unlink\s*\{[\s\S]*?width:\s*var\(--pane-row-menu-hit\)/)
    // 目录模式：无 chat 图标、展开 chevron、hash 点、目录名前缀。
    expect(row.find('.session-row__glyph').exists()).toBe(false)
    expect(row.find('[data-testid="session-expand"]').exists()).toBe(false)
    expect(row.find('[data-testid="session-project-dot"]').exists()).toBe(false)
    // 行点击仍走 selectSession（SessionRow select 链复刻原行为）
    await row.get('[data-testid="session-select"]').trigger('click')
    expect(wrapper.emitted('selectSession')?.[0]).toEqual([{ id: 's1', directory: '/p/a' }])
  })

  it('子会话菜单事件链与近期会话同形：rename/archive 经 SessionRow 真实菜单上抛', async () => {
    const wrapper = mountUnified({
      projectGroups: { 'p/a': [session({ id: 's1', directory: '/p/a', title: '甲' })] },
    })
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    const trigger = wrapper.get('[data-testid="linked-project-session"] [data-testid="session-menu-trigger"]')

    // 重命名：SessionActionMenu → SessionRow rename → 本组件原样上抛
    await trigger.trigger('click')
    const renameBtn = document.body.querySelector<HTMLElement>('[data-testid="session-action-rename"]')
    expect(renameBtn).not.toBeNull()
    renameBtn!.click()
    await Promise.resolve()
    await Promise.resolve()
    const renameEvents = wrapper.emitted('rename')
    expect(renameEvents).toHaveLength(1)
    const renamePayload = renameEvents![0]![0] as { session: SessionSkeleton; returnFocusEl: HTMLElement | null }
    expect(renamePayload.session.id).toBe('s1')
    expect(renamePayload.session.directory).toBe('/p/a')
    expect(renamePayload.returnFocusEl).not.toBeNull()

    // 归档：同链
    await trigger.trigger('click')
    const archiveBtn = document.body.querySelector<HTMLElement>('[data-testid="session-action-archive"]')
    expect(archiveBtn).not.toBeNull()
    archiveBtn!.click()
    await Promise.resolve()
    await Promise.resolve()
    const archiveEvents = wrapper.emitted('archive')
    expect(archiveEvents).toHaveLength(1)
    const archivePayload = archiveEvents![0]![0] as { session: SessionSkeleton; returnFocusEl: HTMLElement | null }
    expect(archivePayload.session.id).toBe('s1')
  })

  it('项目行最近活跃时间：无已加载子会话（含时间全无效）→ 时间节点整个不渲染', async () => {
    const wrapper = mountUnified({
      favorites: ['/p/empty', '/p/notime'],
      directories: [
        { directory: '/p/empty', rootSessionCount: 0, activeRootSessionCount: 0 },
        { directory: '/p/notime', rootSessionCount: 1, activeRootSessionCount: 1 },
      ],
      projectGroups: {
        // 有会话但 updated 全缺失 → max 无有效值 → 同样不渲染（不显示退化值）
        'p/notime': [session({ id: 's-nt', time: {} })],
      },
    })
    expect(wrapper.findAll('[data-testid="project-latest-activity"]')).toHaveLength(0)
    // 全文无占位/退化时间文本
    expect(wrapper.text()).not.toContain('刚刚')
    expect(wrapper.text()).not.toContain('-')
  })

  it('项目行最近活跃时间：有子会话 → max(updated) 的相对格式（取最新一条）', async () => {
    const now = Date.now()
    const wrapper = mountUnified({
      projectGroups: {
        'p/a': [
          session({ id: 'old', title: '旧', time: { updated: new Date(now - 7_200_000).toISOString() } }),
          session({ id: 'new', title: '新', time: { updated: new Date(now - 30_000).toISOString() } }),
        ],
      },
    })
    const time = wrapper.get('[data-testid="project-latest-activity"]')
    // max = now-30s（新），非 2 hr 前（旧）
    expect(time.text()).toMatch(/^\d+ sec$/)
    expect(time.text()).not.toContain('hr')
  })

  it('两区行样式基座统一（源码级）：项目行保留 48px，子行直接复用紧凑 SessionRow', () => {
    expect(linkedSource).toContain('min-height: 48px')
    expect(linkedSource).toMatch(/<SessionRow/)
    expect(linkedSource).toContain(':compact="true"')
    // 项目行保留既有「断开关联」「新建会话」独立按钮（不加菜单）
    expect(linkedSource).toMatch(/data-testid="linked-project-unlink"/)
    expect(linkedSource).toMatch(/data-testid="linked-project-new-session"/)
  })
})

describe('LinkedProjectsSection：T8 composite/busy 接通（子会话行菜单真实数据入口）', () => {
  const busyComposite: CompositeStatus = {
    selfBusy: true,
    busyChildCount: 0,
    busyChildTitleSamples: [],
    busyChildOverflowCount: 0,
  }

  function mountWithComposite(extra: Record<string, unknown> = {}) {
    return mount(LinkedProjectsSection, {
      props: {
        collapsed: false,
        favorites: ['/p/a'],
        directories: [{ directory: '/p/a', rootSessionCount: 1, activeRootSessionCount: 1 }],
        projectGroups: { 'p/a': [session({ id: 's1', directory: '/p/a', title: '甲' })] },
        partial: [],
        ...extra,
      },
      attachTo: document.body,
    })
  }

  it('composite 忙态经 sessionKey 到达子会话 SessionRow：busy 徽标 + 菜单出现强止项', async () => {
    const wrapper = mountWithComposite({
      compositeStatuses: new Map([[sessionKey('/p/a', 's1'), busyComposite]]),
    })
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    // busy 徽标渲染（composite 数据驱动的 SessionRow 既有逻辑）
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    // 菜单出现「强制中止」项（composite busy → SessionActionMenu 强止入口）
    await wrapper.get('[data-testid="linked-project-session"] [data-testid="session-menu-trigger"]').trigger('click')
    const forceBtn = document.body.querySelector<HTMLElement>('[data-testid="session-action-force-abort"]')
    expect(forceBtn).not.toBeNull()
    forceBtn!.click()
    await Promise.resolve()
    await Promise.resolve()
    expect(wrapper.emitted('forceAbort')?.[0]).toEqual([{ rootId: 's1', directory: '/p/a' }])
    wrapper.unmount()
  })

  it('busySessionIds 命中 → 操作中菜单禁用（与近期会话链同源行为）', async () => {
    const wrapper = mountWithComposite({ busySessionIds: new Set(['s1']) })
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    const trigger = wrapper.get(
      '[data-testid="linked-project-session"] [data-testid="session-menu-trigger"]',
    ).element as HTMLButtonElement
    expect(trigger.disabled).toBe(true)
    wrapper.unmount()
  })

  it('无 composite 数据 → 菜单无强止项（入口不凭空出现）', async () => {
    const wrapper = mountWithComposite()
    await wrapper.get('[data-testid="linked-project-row"]').trigger('click')
    await wrapper.get('[data-testid="linked-project-session"] [data-testid="session-menu-trigger"]').trigger('click')
    expect(document.body.querySelector('[data-testid="session-action-force-abort"]')).toBeNull()
    wrapper.unmount()
  })

  it('源码级：composite/busy 下传 SessionRow；toast 死契约已删除（无事件源不声明）', () => {
    expect(linkedSource).toMatch(/:composite="compositeOf\(session\)"/)
    expect(linkedSource).toMatch(/:busy="busySessionIds\?\.has\(session\.id\)"/)
    // toast emit 已删：组件内无 emit('toast'，声明表无 toast:。
    expect(linkedSource).not.toMatch(/emit\('toast'/)
    expect(linkedSource).not.toMatch(/^\s*toast:\s*\[/m)
  })
})

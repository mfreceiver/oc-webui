import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LinkedProjectsSection from './LinkedProjectsSection.vue'
import type { SessionSkeleton } from '../../api/protocol'
import linkedSource from './LinkedProjectsSection.vue?raw'
import { directoryColor } from '../../composables/useDirectoryColor'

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

  it('加号直接发出 FolderPicker（浏览目录）事件，无中间菜单层', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    await wrapper.get('[data-testid="link-project-add"]').trigger('click')
    expect(wrapper.emitted('openFolderPicker')).toHaveLength(1)
    expect(wrapper.emitted('openLinkDialog')).toBeUndefined()
    // 菜单层已删除：不再有 menuitem / Teleport 弹层。
    expect(wrapper.findAll('[role="menuitem"]')).toHaveLength(0)
    expect(document.querySelector('.linked-add-menu')).toBeNull()
  })

  it('查找按钮（manage_search）直接发出 LinkProjectDialog（有会话的目录）事件', async () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    await wrapper.get('[data-testid="link-project-find"]').trigger('click')
    expect(wrapper.emitted('openLinkDialog')).toHaveLength(1)
    expect(wrapper.emitted('openFolderPicker')).toBeUndefined()
  })

  it('栏目标题为「已关联项目」', () => {
    const wrapper = mount(LinkedProjectsSection, {
      props: { collapsed: false, favorites: [], directories: [] },
    })
    expect(wrapper.get('h2').text()).toContain('已关联项目')
    expect(wrapper.get('h2').text()).not.toContain('linked')
  })

  it('② 项目行名称左侧渲染主题色点（directoryColor，同目录恒同色且与近期会话/hash 色一致）', () => {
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
    // 色点为项目行第一个子元素（缀在项目名左侧）。
    const row = wrapper.get('[data-testid="linked-project-row"]')
    expect(row.element.firstElementChild).toBe(dots[0]!.element)
    // 不同目录不同色（固定样本 /p/x、/p/y djb2 % 12 实测不同）。
    expect(dots[0]!.attributes('style')).not.toBe(dots[1]!.attributes('style'))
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
    // 计数未知（条目缺失）→ 不渲染 `N session(s)` 徽标；第二行只显示完整路径。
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
    vi.stubGlobal('confirm', vi.fn(() => true))
    const row = wrapper.get('[data-testid="linked-project-row"]')
    await row.trigger('click')
    expect(wrapper.emitted('projectClick')).toHaveLength(1)

    const unlink = wrapper.get('[data-testid="linked-project-unlink"]')
    await unlink.trigger('click')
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
    vi.stubGlobal('confirm', vi.fn(() => true)) // happy-dom 无 confirm 实现，全局打桩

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
    expect(wrapper.emitted('unlink')).toEqual([['/p/x']]) // 原始目录串透传
    expect(fetchSpy).not.toHaveBeenCalled() // 无 SlimAPI 请求（也不新发其它网络请求）
    expect(groups).toEqual(groupsBefore) // session.directory 等数据未被组件改写
    expect(wrapper.findAll('[data-testid="linked-project-session"]')).toHaveLength(1) // 行未收起
  })
})

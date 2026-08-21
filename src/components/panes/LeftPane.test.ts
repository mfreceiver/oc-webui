import { beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import type { Component } from 'vue'
import { APP_VERSION } from '../../version'
import { flushPromises, mount } from '@vue/test-utils'
import { sessionKey, type CompositeStatus } from '../../composables/useRecentSessions'
import LeftPane from './LeftPane.vue'

const STORAGE_KEY = 'oc-webui:leftpane-collapsed'

function mountPane(
  global?: { stubs?: Record<string, Component> },
  extraProps: Record<string, unknown> = {},
) {
  return mount(LeftPane, {
    props: {
      sse: {
        connected: true,
        status: 'connected',
        lastEventAt: null,
        lastHeartbeatAt: null,
        heartbeatCount: 0,
        epoch: null,
        lastError: null,
        frames: [],
      },
      tokenDiagnostics: null,
      drawerOpen: true,
      sessions: [{ id: 'sess-1', directory: '/work', title: '会话一' }],
      // B2：项目展开数据源（normalize 键完整分组）。
      projectGroups: { work: [{ id: 'sess-1', directory: '/work', title: '会话一' }] },
      statuses: {},
      activityByKey: {},
      partial: [],
      failedDirs: [],
      hasMore: false,
      recentLoading: false,
      recentError: null,
      pendingSids: new Set<string>(),
      favorites: ['/work'],
      directories: [{ directory: '/work', rootSessionCount: 1, activeRootSessionCount: 0 }],
      selectedId: null,
      ...extraProps,
    },
    ...(global ? { global } : {}),
  })
}

beforeEach(() => {
  localStorage.clear()
})

describe('LeftPane：分区折叠持久化', () => {
  it('以单一中轨管理四种 section 折叠布局', async () => {
    const wrapper = mountPane()
    const sections = () => wrapper.get('[data-testid="left-pane-sections"]')

    expect(sections().classes()).toContain('left-pane__sections--both-open')
    expect(wrapper.getComponent({ name: 'RecentSessionsSection' }).classes()).toContain('recent--content')
    expect(wrapper.getComponent({ name: 'LinkedProjectsSection' }).classes()).toContain('linked--content')

    await wrapper.get('[data-testid="recent-collapse-toggle"]').trigger('click')
    expect(sections().classes()).toContain('left-pane__sections--recent-collapsed')
    expect(wrapper.getComponent({ name: 'LinkedProjectsSection' }).classes()).toContain('linked--fill')

    await wrapper.get('[data-testid="recent-collapse-toggle"]').trigger('click')
    await wrapper.get('[data-testid="projects-collapse-toggle"]').trigger('click')
    expect(sections().classes()).toContain('left-pane__sections--projects-collapsed')
    expect(wrapper.getComponent({ name: 'RecentSessionsSection' }).classes()).toContain('recent--fill')

    await wrapper.get('[data-testid="recent-collapse-toggle"]').trigger('click')
    expect(sections().classes()).toContain('left-pane__sections--both-collapsed')
  })

  it('连接指示灯可点击打开诊断浮窗，重连按钮向上转发', async () => {
    const wrapper = mountPane()
    await wrapper.get('[data-testid="connection-trigger"]').trigger('click')
    await flushPromises()
    expect(document.body.querySelector('[data-testid="connection-popover"]')).not.toBeNull()
    const reconnect = document.body.querySelector<HTMLButtonElement>('[data-testid="connection-reconnect"]')
    reconnect?.click()
    expect(wrapper.emitted('reconnect')).toHaveLength(1)
  })

  it('标题行显示计数；折叠仅隐藏内容并写入 localStorage', async () => {
    const wrapper = mountPane()
    await flushPromises()
    expect(wrapper.get('[data-testid="recent-section-count"]').text()).toBe('1')
    expect(wrapper.get('[data-testid="projects-section-count"]').text()).toBe('1')
    expect(wrapper.find('.session-row').exists()).toBe(true)

    const recentToggle = wrapper.get('[data-testid="recent-collapse-toggle"]')
    await recentToggle.trigger('click')
    expect(recentToggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.session-row').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({
      recent: true,
      projects: false,
    })

    await wrapper.get('[data-testid="projects-collapse-toggle"]').trigger('click')
    expect(wrapper.find('.project-row').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')).toEqual({
      recent: true,
      projects: true,
    })
  })

  it('显示统一的 V3 版本字标并将非错误连接状态灰度化', () => {
    const wrapper = mountPane()
    expect(wrapper.get('.left-pane__wordmark').text()).toBe(`OC-WebUI v${APP_VERSION}`)
    expect(wrapper.get('[data-testid="connection-trigger"]').classes()).toContain('left-pane__sse-dot--neutral')
  })

  it('头部渲染 logo 图像（装饰性，aria-hidden）', () => {
    const wrapper = mountPane()
    const img = wrapper.get('img.left-pane__logo')
    expect(img.attributes('src')).toBeTruthy()
    expect(img.attributes('aria-hidden')).toBe('true')
    expect(img.attributes('width')).toBe('24')
    expect(img.attributes('height')).toBe('24')
  })

  it('重新挂载恢复合法状态；畸形 JSON fail-closed 回退为展开', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ recent: true, projects: false }))
    const restored = mountPane()
    await flushPromises()
    expect(restored.get('[data-testid="recent-collapse-toggle"]').attributes('aria-expanded')).toBe('false')
    expect(restored.get('[data-testid="projects-collapse-toggle"]').attributes('aria-expanded')).toBe('true')
    restored.unmount()

    localStorage.setItem(STORAGE_KEY, '{bad json')
    const fallback = mountPane()
    await flushPromises()
    expect(fallback.get('[data-testid="recent-collapse-toggle"]').attributes('aria-expanded')).toBe('true')
    expect(fallback.get('[data-testid="projects-collapse-toggle"]').attributes('aria-expanded')).toBe('true')
  })
})

/* ---------------- degraded 全局提示条 ---------------- */

describe('LeftPane：recent__notice 提示条（degraded 驱动）', () => {
  it('仅整页截断（partial 非空、degraded false）→ 不渲染 recent__notice', async () => {
    const wrapper = mount(LeftPane, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
        epoch: null,
          lastError: null,
          frames: [],
        },
        tokenDiagnostics: null,
        drawerOpen: true,
        sessions: [{ id: 'sess-1', directory: '/work', title: '会话一' }],
        projectGroups: { work: [{ id: 'sess-1', directory: '/work', title: '会话一' }] },
        statuses: {},
        activityByKey: {},
        partial: ['p/full'], // 整页截断 → 进 partial 但不应触发全局提示
        hasMore: false,
        recentLoading: false,
        recentError: null,
        pendingSids: new Set<string>(),
        favorites: ['/work'],
        directories: [{ directory: '/work', rootSessionCount: 1, activeRootSessionCount: 0 }],
        selectedId: null,
      },
    })
    await flushPromises()
    expect(wrapper.find('.recent__notice').exists()).toBe(false)
  })

  it('degraded true → 渲染 recent__notice（v4 global envelope 降级透出）', async () => {
    const wrapper = mount(LeftPane, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
        epoch: null,
          lastError: null,
          frames: [],
        },
        tokenDiagnostics: null,
        drawerOpen: true,
        sessions: [{ id: 'sess-1', directory: '/work', title: '会话一' }],
        projectGroups: { work: [{ id: 'sess-1', directory: '/work', title: '会话一' }] },
        statuses: {},
        activityByKey: {},
        partial: ['p/bad'],
        degraded: true, // v4 envelope 降级 → 触发全局提示
        hasMore: false,
        recentLoading: false,
        recentError: null,
        pendingSids: new Set<string>(),
        favorites: ['/work'],
        directories: [{ directory: '/work', rootSessionCount: 1, activeRootSessionCount: 0 }],
        selectedId: null,
      },
    })
    await flushPromises()
    expect(wrapper.find('.recent__notice').exists()).toBe(true)
    expect(wrapper.find('.recent__notice').text()).toBe('列表可能不完整')
  })
})

/* ---------------- 需求 1：已关联项目排序（组内最新活动降序） ---------------- */

describe('LeftPane：已关联项目列表按组内最新会话活动降序', () => {
  function mountWithProjects(
    favorites: string[],
    activityByKey: Record<string, number>,
    projectGroups: Record<string, { id: string; directory: string; title: string }[]> = {},
  ) {
    return mount(LeftPane, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
          epoch: null,
          lastError: null,
          frames: [],
        },
        tokenDiagnostics: null,
        drawerOpen: true,
        sessions: [],
        projectGroups,
        statuses: {},
        activityByKey,
        partial: [],
        hasMore: false,
        recentLoading: false,
        recentError: null,
        pendingSids: new Set<string>(),
        favorites,
        directories: null,
        selectedId: null,
      },
    })
  }

  function projectNames(wrapper: ReturnType<typeof mountWithProjects>): string[] {
    return wrapper
      .findAll('[data-testid="linked-project-row"]')
      .map((row) => row.get('.project-row__name').text())
  }

  it('项目顺序随组内最新会话活动降序（不随 favorites MRU 序）', async () => {
    const wrapper = mountWithProjects(
      ['/proj/old-first', '/proj/new-second'],
      { 'proj/old-first': 1_000, 'proj/new-second': 2_000 },
      {
        'proj/old-first': [{ id: 's1', directory: '/proj/old-first', title: 's1' }],
        'proj/new-second': [{ id: 's2', directory: '/proj/new-second', title: 's2' }],
      },
    )
    await flushPromises()
    expect(projectNames(wrapper)).toEqual(['new-second', 'old-first'])
  })

  it('activityByKey 更新（模拟 changed upsert 后跨项目顺序变化）→ 列表即时重排', async () => {
    const wrapper = mountWithProjects(
      ['/proj/a', '/proj/b'],
      { 'proj/a': 2_000, 'proj/b': 1_000 },
    )
    await flushPromises()
    expect(projectNames(wrapper)).toEqual(['a', 'b'])

    // /p/b 组内会话 digest changed upsert 后 activityByKey 随动 → b 组更新跃居首位。
    await wrapper.setProps({ activityByKey: { 'proj/a': 2_000, 'proj/b': 9_000 } })
    expect(projectNames(wrapper)).toEqual(['b', 'a'])
  })

  it('无活动/平局项目沉底并保持 favorites 原序（稳定排序）', async () => {
    const wrapper = mountWithProjects(
      ['/proj/none-a', '/proj/act', '/proj/none-b'],
      { 'proj/act': 5_000 },
    )
    await flushPromises()
    expect(projectNames(wrapper)).toEqual(['act', 'none-a', 'none-b'])
  })
})

describe('LeftPane 事件出口：rename + createInProject', () => {
  it('RecentSessionsSection 的 rename 向上转发', async () => {
    const wrapper = mountPane()
    await flushPromises()
    // RecentSessionsSection 内部有一个 SessionRow → 触发其 rename
    // 通过 SessionRow 触发 rename → RecentSessionsSection 转发 → LeftPane 转发
    const sessionRow = wrapper.findComponent({ name: 'SessionRow' })
    const payload = {
      session: { id: 'sess-1', directory: '/work', title: '会话一' } as any,
      returnFocusEl: null,
    }
    sessionRow.vm.$emit('rename', payload)
    expect(wrapper.emitted('rename')).toHaveLength(1)
    expect(wrapper.emitted('rename')![0]).toEqual([payload])
  })

  it('LinkedProjectsSection 的 createInProject 向上转发', async () => {
    const wrapper = mountPane()
    await flushPromises()
    const projectsSection = wrapper.findComponent({ name: 'LinkedProjectsSection' })
    projectsSection.vm.$emit('createInProject', '/work/sub')
    expect(wrapper.emitted('createInProject')).toHaveLength(1)
    expect(wrapper.emitted('createInProject')![0]).toEqual(['/work/sub'])
  })
})

describe('T9（ux-batch-d #5）：logo actions 菜单接线', () => {
  function actionsMenuStub(withFire: boolean): Component {
    return defineComponent({
      name: 'ActionsMenu',
      props: { open: { type: Boolean, default: false } },
      emits: ['close', 'toast'],
      setup(_, { emit }) {
        return () =>
          h('div', { 'data-testid': 'actions-stub' }, [
            withFire
              ? h(
                  'button',
                  { 'data-testid': 'actions-stub-fire', type: 'button', onClick: () => emit('toast', 'x', 'success') },
                  'fire',
                )
              : null,
          ])
      },
    })
  }

  it('logo 为按钮（aria-label=服务器操作），点击切换 ActionsMenu open', async () => {
    const wrapper = mountPane({ stubs: { ActionsMenu: actionsMenuStub(false) } })
    const trigger = wrapper.get('[data-testid="actions-trigger"]')
    expect(trigger.attributes('aria-label')).toBe('服务器操作')
    const menu = wrapper.findComponent({ name: 'ActionsMenu' })
    expect(menu.props('open')).toBe(false)
    await trigger.trigger('click')
    expect(menu.props('open')).toBe(true)
    await trigger.trigger('click')
    expect(menu.props('open')).toBe(false)
  })

  it('ActionsMenu toast 双参转发不丢 variant（T9-C6）', async () => {
    const wrapper = mountPane({ stubs: { ActionsMenu: actionsMenuStub(true) } })
    await wrapper.get('[data-testid="actions-stub-fire"]').trigger('click')
    expect(wrapper.emitted('toast')).toHaveLength(1)
    expect(wrapper.emitted('toast')![0]).toEqual(['x', 'success'])
  })
})

describe('T8（ux-batch-d #6/#8）：composite 下发与强制中止转发', () => {
  const busyComposite: CompositeStatus = {
    selfBusy: false,
    busyChildCount: 2,
    busyChildTitleSamples: ['子任务甲', '子任务乙'],
    busyChildOverflowCount: 1,
  }

  it('compositeStatuses/topologyIncomplete 原样透传到 RecentSessionsSection（T8-C6①）', async () => {
    const compositeStatuses = new Map([[sessionKey('/work', 'sess-1'), busyComposite]])
    const wrapper = mountPane({}, { compositeStatuses, topologyIncomplete: true })
    await flushPromises()
    const section = wrapper.findComponent({ name: 'RecentSessionsSection' })
    // props 传递会把 Map 包成 reactive 代理（引用不等）——按内容等价断言。
    expect([...section.props('compositeStatuses')].map(([k, v]) => [k, { ...v }])).toEqual([
      [sessionKey('/work', 'sess-1'), { ...busyComposite }],
    ])
    expect(section.props('topologyIncomplete')).toBe(true)
  })

  it('指定会话的 composite 经 sessionKey 到达 SessionRow（真实链，非 stub）（T8-C6①）', async () => {
    const compositeStatuses = new Map([[sessionKey('/work', 'sess-1'), busyComposite]])
    const wrapper = mountPane({}, { compositeStatuses, topologyIncomplete: false })
    await flushPromises()
    const sessionRow = wrapper.findComponent({ name: 'SessionRow' })
    expect(sessionRow.exists()).toBe(true)
    expect(sessionRow.props('composite')).toEqual(busyComposite)
    expect(sessionRow.props('topologyIncomplete')).toBe(false)
  })

  it('SessionRow force-abort 链原样上抛 forceAbort（T8 事件链）', async () => {
    const wrapper = mountPane({}, { topologyIncomplete: false })
    await flushPromises()
    const sessionRow = wrapper.findComponent({ name: 'SessionRow' })
    const payload = { rootId: 'sess-1', directory: '/work' }
    sessionRow.vm.$emit('forceAbort', payload)
    expect(wrapper.emitted('forceAbort')).toHaveLength(1)
    expect(wrapper.emitted('forceAbort')![0]).toEqual([payload])
  })
})

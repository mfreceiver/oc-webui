import { beforeEach, describe, expect, it } from 'vitest'
import { APP_VERSION } from '../../version'
import { flushPromises, mount } from '@vue/test-utils'
import LeftPane from './LeftPane.vue'

const STORAGE_KEY = 'oc-webui:leftpane-collapsed'

function mountPane() {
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
      mode: 'v3',
      wireVersion: 3,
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
    },
  })
}

beforeEach(() => {
  localStorage.clear()
})

describe('LeftPane：分区折叠持久化', () => {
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
    expect(img.attributes('width')).toBe('22')
    expect(img.attributes('height')).toBe('22')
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

/* ---------------- failedDirs 全局提示条 ---------------- */

describe('LeftPane：recent__notice 提示条（failedDirs 分离）', () => {
  it('仅整页截断（partial 非空、failedDirs 空、degraded false）→ 不渲染 recent__notice', async () => {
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
        mode: 'v3',
        wireVersion: 3,
        drawerOpen: true,
        sessions: [{ id: 'sess-1', directory: '/work', title: '会话一' }],
        projectGroups: { work: [{ id: 'sess-1', directory: '/work', title: '会话一' }] },
        statuses: {},
        activityByKey: {},
        partial: ['p/full'], // 整页截断 → 进 partial 但不应触发全局提示
        failedDirs: [],      // 无失败目录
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

  it('failedDirs 非空 → 渲染 recent__notice', async () => {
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
        mode: 'v3',
        wireVersion: 3,
        drawerOpen: true,
        sessions: [{ id: 'sess-1', directory: '/work', title: '会话一' }],
        projectGroups: { work: [{ id: 'sess-1', directory: '/work', title: '会话一' }] },
        statuses: {},
        activityByKey: {},
        partial: ['p/bad'],   // 失败目录也在 partial 中
        failedDirs: ['p/bad'], // 有失败目录 → 触发全局提示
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

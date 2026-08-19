import { beforeEach, describe, expect, it } from 'vitest'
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
    expect(wrapper.get('.left-pane__wordmark').text()).toBe('OC-WebUI v3.1.3')
    expect(wrapper.get('[data-testid="connection-trigger"]').classes()).toContain('left-pane__sse-dot--neutral')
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

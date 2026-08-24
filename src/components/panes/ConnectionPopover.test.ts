import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionCatalog } from '../../api/contracts'
import { initTheme } from '../../composables/useTheme'
import type { WorkspaceSsePresentation } from '../../features/workspace/useWorkspacePresentation'
import ConnectionPopover from './ConnectionPopover.vue'

vi.mock('../../api/resources', () => ({
  getGlobalHealth: vi.fn(async () => ({ version: '1.18.21' })),
  getActions: vi.fn(async (): Promise<ActionCatalog> => ({
    enabled: true,
    actions: [
      { name: 'plan_limit', kind: 'query', description: '查询上游厂商订阅配额', requireConfirm: false },
      { name: 'restart', kind: 'exec', description: '重启 opencode-web 服务', requireConfirm: true },
    ],
  })),
  invokeAction: vi.fn(),
}))

const sse: WorkspaceSsePresentation = {
  connected: true,
  status: 'connected',
  epoch: 'epoch-1',
  lastEventAt: Date.now(),
  lastError: null,
}

function mountPopover() {
  const anchor = document.createElement('button')
  anchor.getBoundingClientRect = () => ({
    x: 16, y: 16, top: 16, right: 56, bottom: 48, left: 16,
    width: 40, height: 32, toJSON: () => ({}),
  })
  document.body.appendChild(anchor)
  return mount(ConnectionPopover, {
    attachTo: document.body,
    props: { open: true, anchor, sse, tokenDiagnostics: null },
    global: { stubs: { Teleport: true } },
  })
}

beforeEach(() => {
  localStorage.removeItem('oc-webui:theme')
  initTheme()
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('ConnectionPopover：三段结构契约（连接状态 / 快捷指令 / 系统设置）', () => {
  it('popover 内 h3 顺序 = 连接状态 / 快捷指令 / 系统设置', async () => {
    mountPopover()
    await flushPromises()

    const popover = document.body.querySelector<HTMLElement>('[data-testid="connection-popover"]')!
    expect(popover).not.toBeNull()
    const headings = [...popover.querySelectorAll('h3')].map((h) => h.textContent?.trim())
    expect(headings).toEqual(['连接状态', '快捷指令', '系统设置'])
  })

  it('主题行归属系统设置段：按钮在 SystemSettings 内、ConnectionDiagnostics 内无主题行', async () => {
    mountPopover()
    await flushPromises()

    const settings = document.body.querySelector<HTMLElement>('[data-testid="system-settings"]')!
    expect(settings).not.toBeNull()
    expect(settings.querySelector('[data-testid="connection-theme-toggle"]')).not.toBeNull()
    expect(settings.querySelector('span')?.textContent?.trim()).toBe('主题')

    const diagnostics = document.body.querySelector<HTMLElement>('[data-testid="connection-diagnostics"]')!
    expect(diagnostics).not.toBeNull()
    expect(diagnostics.querySelector('[data-testid="connection-theme-toggle"]')).toBeNull()
    expect(diagnostics.textContent).not.toContain('主题')
    /* 连接状态段保留诊断行（含条件行「最近错误」的挂载点在 grid 内）。 */
    for (const label of ['控制面 SSE', '会话 SSE', '协议版本', 'opencode']) {
      expect(diagnostics.textContent).toContain(label)
    }
  })

  it('主题点击轮换：跟随系统 → 浅色 → 深色 → 跟随系统（title 三态文案随动）', async () => {
    const wrapper = mountPopover()
    await flushPromises()

    const button = wrapper.getComponent({ name: 'SystemSettings' }).get('[data-testid="connection-theme-toggle"]')
    expect(button.text()).toContain('跟随系统')
    expect(button.attributes('title')).toBe('切换到浅色')

    await button.trigger('click')
    expect(button.text()).toContain('浅色')
    expect(button.attributes('title')).toBe('切换到深色')
    expect(document.documentElement.dataset.theme).toBe('light')

    await button.trigger('click')
    expect(button.text()).toContain('深色')
    expect(button.attributes('title')).toBe('恢复跟随系统')

    await button.trigger('click')
    expect(button.text()).toContain('跟随系统')
  })

  it('快捷指令段：aria-label 为「快捷指令」，action 项加载后可点击上抛', async () => {
    const wrapper = mountPopover()
    await flushPromises()

    const menu = document.body.querySelector<HTMLElement>('[data-testid="actions-menu"]')!
    expect(menu.getAttribute('aria-label')).toBe('快捷指令')

    await wrapper.get('[data-testid="action-item-plan_limit"]').trigger('click')
    expect(wrapper.emitted('action')?.[0]?.[0]).toMatchObject({ name: 'plan_limit', kind: 'query' })
  })
})

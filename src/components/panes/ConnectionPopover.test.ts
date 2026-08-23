import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActions, invokeAction } from '../../api/endpoints'
import { getGlobalHealth } from '../../api/health'
import ConnectionPopover from './ConnectionPopover.vue'

vi.mock('../../api/endpoints', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints')>()
  return { ...actual, getActions: vi.fn(), invokeAction: vi.fn() }
})
vi.mock('../../api/health', () => ({ getGlobalHealth: vi.fn() }))

beforeEach(() => {
  vi.mocked(getGlobalHealth).mockResolvedValue({ healthy: true, version: 'test' })
  vi.mocked(getActions).mockResolvedValue({ enabled: true, actions: [] })
  vi.mocked(invokeAction).mockResolvedValue({ kind: 'exec', ok: true })
})

afterEach(() => {
  document.body.innerHTML = ''
})

function props() {
  const anchor = document.createElement('button')
  anchor.getBoundingClientRect = () => ({
    x: 10, y: 10, top: 10, left: 10, right: 30, bottom: 30, width: 20, height: 20,
    toJSON: () => ({}),
  })
  document.body.appendChild(anchor)
  return {
    open: true,
    anchor,
    sse: {
      connected: true,
      status: 'connected' as const,
      lastEventAt: null,
      lastHeartbeatAt: null,
      heartbeatCount: 1,
        epoch: null,
      lastError: null,
      frames: [],
    },
    tokenDiagnostics: null,
    wireVersion: 4,
  }
}

describe('ConnectionPopover', () => {
  it('挂载连接诊断和内嵌操作菜单，不再提供重连按钮', async () => {
    const wrapper = mount(ConnectionPopover, {
      attachTo: document.body,
      props: props(),
      global: {
        stubs: {
          Teleport: true,
          ActionsMenu: { template: '<div data-testid="actions-menu">操作列表</div>' },
        },
      },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="connection-diagnostics"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="actions-menu"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="connection-reconnect"]').exists()).toBe(false)
  })

  it('Escape 与外点关闭', async () => {
    const wrapper = mount(ConnectionPopover, {
      attachTo: document.body,
      props: props(),
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
  })

  it('DialogShell 弹窗（.dialog-shell）内的 pointerdown 不关闭浮窗（豁免）', async () => {
    const wrapper = mount(ConnectionPopover, {
      attachTo: document.body,
      props: props(),
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const shell = document.createElement('div')
    shell.className = 'dialog-shell'
    const inner = document.createElement('button')
    shell.appendChild(inner)
    document.body.appendChild(shell)
    // 弹窗内（Teleport 到 body、不在 panel DOM 内）的点击不视为「窗外点击」
    inner.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toBeUndefined()
    // 弹窗外普通区域点击仍关闭
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    shell.remove()
  })

  it('ActionsMenu 浏览类选择转发为 action 事件', async () => {
    const wrapper = mount(ConnectionPopover, {
      attachTo: document.body,
      props: props(),
      global: {
        stubs: {
          Teleport: true,
          ActionsMenu: {
            emits: ['action'],
            template:
              '<button data-testid="fire-action" @click="$emit(\'action\', { name: \'status\', kind: \'query\', description: \'查询服务器状态\', requireConfirm: false })">fire</button>',
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('[data-testid="fire-action"]').trigger('click')
    expect(wrapper.emitted('action')).toHaveLength(1)
    expect(wrapper.emitted('action')?.[0]).toEqual([
      { name: 'status', kind: 'query', description: '查询服务器状态', requireConfirm: false },
    ])
  })
})

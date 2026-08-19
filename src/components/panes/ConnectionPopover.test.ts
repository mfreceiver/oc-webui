import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import ConnectionPopover from './ConnectionPopover.vue'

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
    mode: 'v3' as const,
    wireVersion: 4,
  }
}

describe('ConnectionPopover', () => {
  it('挂载 ConnectionDiagnostics，重连按钮发出 reconnect', async () => {
    const wrapper = mount(ConnectionPopover, {
      attachTo: document.body,
      props: props(),
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="connection-diagnostics"]').exists()).toBe(true)
    await wrapper.get('[data-testid="connection-reconnect"]').trigger('click')
    expect(wrapper.emitted('reconnect')).toHaveLength(1)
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
})

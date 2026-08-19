import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SessionActionMenu from './SessionActionMenu.vue'

function anchor(): HTMLButtonElement {
  const button = document.createElement('button')
  button.getBoundingClientRect = () => ({
    x: 900,
    y: 700,
    top: 700,
    right: 940,
    bottom: 730,
    left: 900,
    width: 40,
    height: 30,
    toJSON: () => ({}),
  })
  document.body.appendChild(button)
  return button
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 960 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 760 })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SessionActionMenu', () => {
  it('Teleport 到 body、定位钳制在视口内，并支持归档/删除动作', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), sessionId: 'sess-1' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    const menu = document.body.querySelector<HTMLElement>('[data-testid="session-action-menu"]')!
    expect(menu).not.toBeNull()
    expect(Number.parseFloat(menu.style.left)).toBeLessThan(900)

    await wrapper.get('[data-testid="session-action-archive"]').trigger('click')
    expect(wrapper.emitted('action')?.[0]).toEqual(['archive'])
    await wrapper.setProps({ open: true })
    await wrapper.get('[data-testid="session-action-delete"]').trigger('click')
    expect(wrapper.emitted('action')?.[1]).toEqual(['delete'])
  })

  it('Escape、外点、滚动与 resize 均请求关闭', async () => {
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), sessionId: 'sess-1' },
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    window.dispatchEvent(new Event('scroll'))
    expect(wrapper.emitted('close')).toHaveLength(3)
    window.dispatchEvent(new Event('resize'))
    expect(wrapper.emitted('close')).toHaveLength(4)
  })

  it('clipboard 成功复制会话 ID', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), sessionId: 'sess-copy' },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.get('[data-testid="session-action-copy"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('sess-copy')
    expect(wrapper.emitted('toast')?.at(-1)).toEqual(['已复制会话 ID'])
  })

  it('clipboard 失败时使用 textarea + execCommand fallback 并提示', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => true) })
    const execCommand = vi.mocked(document.execCommand)
    const wrapper = mount(SessionActionMenu, {
      attachTo: document.body,
      props: { open: true, anchor: anchor(), sessionId: 'sess-fallback' },
      global: { stubs: { Teleport: true } },
    })
    await wrapper.get('[data-testid="session-action-copy"]').trigger('click')
    await flushPromises()
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(document.body.querySelector('textarea[data-copy-fallback]')).toBeNull()
    expect(wrapper.emitted('toast')?.at(-1)?.[0]).toContain('兼容方式')
  })
})

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import StartupGateView from './StartupGateView.vue'

const { assertV4Service } = vi.hoisted(() => ({ assertV4Service: vi.fn() }))
vi.mock('../api/bootstrap', () => ({ assertV4Service }))

describe('StartupGateView', () => {
  afterEach(() => vi.clearAllMocks())

  it('fail-closed：门禁成功前不挂载工作区', async () => {
    let release!: () => void
    assertV4Service.mockReturnValue(new Promise<void>((resolve) => { release = resolve }))
    const wrapper = mount(StartupGateView, { slots: { default: '<div data-testid="workspace">workspace</div>' } })

    expect(wrapper.find('[data-testid="startup-checking"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="workspace"]').exists()).toBe(false)

    release()
    await flushPromises()
    expect(wrapper.find('[data-testid="workspace"]').exists()).toBe(true)
  })

  it('失败后显示可重试错误，重试成功才放行', async () => {
    assertV4Service.mockRejectedValueOnce(new Error('sidecar unavailable')).mockResolvedValueOnce(undefined)
    const wrapper = mount(StartupGateView, { slots: { default: '<div data-testid="workspace">workspace</div>' } })
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('sidecar unavailable')
    await wrapper.get('[data-testid="startup-retry"]').trigger('click')
    await flushPromises()
    expect(assertV4Service).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="workspace"]').exists()).toBe(true)
  })
})

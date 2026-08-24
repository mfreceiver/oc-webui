import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import StreamingText from './StreamingText.vue'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('StreamingText', () => {
  it('paces burst updates in 150ms windows while flushing the first byte outside a window immediately', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const wrapper = mount(StreamingText, { props: { text: '', done: false } })

    await vi.advanceTimersByTimeAsync(200)
    await wrapper.setProps({ text: 'A' })
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('A')

    await wrapper.setProps({ text: 'AB' })
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('A')
    await vi.advanceTimersByTimeAsync(149)
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('A')
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('AB')

    await vi.advanceTimersByTimeAsync(151)
    await wrapper.setProps({ text: 'ABC' })
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('ABC')
  })

  it('keeps Markdown raw while live and terminal-flushes the complete text before switching once', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const wrapper = mount(StreamingText, { props: { text: '**bo', done: false } })

    await wrapper.setProps({ text: '**bold**' })
    expect(wrapper.find('strong').exists()).toBe(false)
    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toBe('**bo')

    await wrapper.setProps({ done: true })
    expect(wrapper.find('[data-testid="streaming-markdown"]').exists()).toBe(true)
    expect(wrapper.get('strong').text()).toBe('bold')
  })

  it('retains the historical maximum body height across the Markdown transition', async () => {
    // 显式联合类型初始值阻断 CFA 将 resize 窄化为 null（赋值发生在构造器闭包内，不参与外层流分析）
    let resize = null as ResizeObserverCallback | null
    const observe = vi.fn()
    const unobserve = vi.fn()
    const disconnect = vi.fn()
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) { resize = callback }
      observe(element: Element): void { observe(element) }
      unobserve(element: Element): void { unobserve(element) }
      disconnect(): void { disconnect() }
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const wrapper = mount(StreamingText, { props: { text: 'live text', done: false } })

    resize?.([{ contentRect: { height: 48 } } as ResizeObserverEntry], {} as ResizeObserver)
    await nextTick()
    expect(wrapper.get('[data-testid="streaming-text"]').attributes('style')).toContain('min-height: 48px')

    resize?.([{ contentRect: { height: 24 } } as ResizeObserverEntry], {} as ResizeObserver)
    await wrapper.setProps({ text: '**done**', done: true })
    expect(wrapper.get('[data-testid="streaming-text"]').attributes('style')).toContain('min-height: 48px')
    expect(observe).toHaveBeenCalledTimes(2)
    expect(unobserve).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    expect(disconnect).toHaveBeenCalledTimes(1)
  })
})

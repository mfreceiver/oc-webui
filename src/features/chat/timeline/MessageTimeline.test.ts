import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { SessionMessageStore } from '../../../state/SessionMessageStore'
import MessageTimeline from './MessageTimeline.vue'

describe('MessageTimeline', () => {
  it('shows a live watermark only while the assistant generation is active', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'active', text: 'hello' })
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null } })

    expect(wrapper.get('[data-testid="live-watermark"]').text()).toBe('Live')

    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'done', text: 'hello' })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    expect(wrapper.find('[data-testid="live-watermark"]').exists()).toBe(false)
  })

  it('keeps the reading anchor when new content arrives away from the bottom', async () => {
    const callbacks: IntersectionObserverCallback[] = []
    class Observer {
      constructor(callback: IntersectionObserverCallback) { callbacks.push(callback) }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    const scrollIntoView = vi.fn()
    const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView
    const store = new SessionMessageStore('/repo', 's1')
    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'active', text: 'hello' })
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })

    callbacks[1]?.([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', text: ' world', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()

    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
    window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView
    vi.unstubAllGlobals()
  })
})

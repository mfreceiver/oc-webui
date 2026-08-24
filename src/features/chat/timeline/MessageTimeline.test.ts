import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { readFileSync } from 'node:fs'
import type { SessionSnapshot } from '../../../state/domain'
import { SessionMessageStore } from '../../../state/SessionMessageStore'
import { normalizePart } from '../../../state/normalizer'
import MessageTimeline from './MessageTimeline.vue'

const timelineSource = readFileSync('src/features/chat/timeline/MessageTimeline.vue', 'utf8')
const originalScrollIntoView = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'scrollIntoView')

function stubScrollIntoView() {
  const scrollIntoView = vi.fn()
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: scrollIntoView,
  })
  return scrollIntoView
}

function stubIntersectionObserver() {
  const callbacks: IntersectionObserverCallback[] = []
  class Observer {
    constructor(callback: IntersectionObserverCallback) { callbacks.push(callback) }
    observe(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('IntersectionObserver', Observer)
  return callbacks
}

function setScrollLayout(element: HTMLElement, values: { clientHeight: number; scrollHeight: number; scrollTop: number }): void {
  Object.defineProperties(element, {
    clientHeight: { configurable: true, value: values.clientHeight },
    scrollHeight: { configurable: true, writable: true, value: values.scrollHeight },
    scrollTop: { configurable: true, writable: true, value: values.scrollTop },
  })
}

function messageStore(messageID = 'm1', text = 'hello'): SessionMessageStore {
  const store = new SessionMessageStore('/repo', 's1')
  store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID, partID: `p-${messageID}`, phase: 'active', text })
  return store
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalScrollIntoView === undefined) {
    delete (window.HTMLElement.prototype as { scrollIntoView?: typeof window.HTMLElement.prototype.scrollIntoView }).scrollIntoView
  } else {
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  }
})

describe('MessageTimeline', () => {
  it('bubbles subagent navigation to the ChatSessionView boundary', async () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const store = messageStore()
    const current = store.snapshot.value.entities['m1']!
    const task = normalizePart({
      id: 'task-1', sessionID: 's1', messageID: 'm1', type: 'tool', tool: 'task',
      state: {
        status: 'completed', input: { subagent_type: 'reviewer', description: 'Review timeline' },
        metadata: { sessionId: 'ses_child' }, output: 'Review complete',
      },
    } as never)
    const snapshot: SessionSnapshot = {
      ...store.snapshot.value,
      entities: {
        ...store.snapshot.value.entities,
        m1: { ...current, parts: { 'task-1': task }, partOrder: ['task-1'] },
      },
    }
    const wrapper = mount(MessageTimeline, { props: { snapshot, loading: false, error: null } })

    await wrapper.get('[data-testid="subagent-card"] button').trigger('click')

    expect(wrapper.emitted('navigateSubagent')).toEqual([['ses_child']])
  })

  it('shows a generation status only while the assistant generation is active', async () => {
    const store = new SessionMessageStore('/repo', 's1')
    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'active', text: 'hello' })
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null } })

    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('Generating')

    store.dispatch({ type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p1', phase: 'done', text: 'hello' })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    expect(wrapper.find('[data-testid="generation-status"]').exists()).toBe(false)
  })

  it('shows generating, truncated, and reconnecting generation states', async () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null } })

    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('Generating')
    expect(wrapper.find('.message__spinner').exists()).toBe(true)

    const truncated: SessionSnapshot = {
      ...store.snapshot.value,
      generation: { ...store.snapshot.value.generation!, phase: 'truncated' },
    }
    await wrapper.setProps({ snapshot: truncated })
    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('truncated')
    expect(wrapper.find('.message__spinner').exists()).toBe(false)

    const reconnecting: SessionSnapshot = {
      ...store.snapshot.value,
      needsResync: true,
    }
    await wrapper.setProps({ snapshot: reconnecting })
    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('Reconnecting')
    expect(wrapper.find('.message__spinner').exists()).toBe(true)
  })

  it('does not follow delayed paced text growth while the reader is away from the bottom', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    scrollIntoView.mockClear()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 400 })
    await wrapper.get('.timeline').trigger('scroll')

    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' paced', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await vi.advanceTimersByTimeAsync(150)
    await nextTick()

    expect(wrapper.get('[data-testid="streaming-plain"]').text()).toContain('paced')
    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('follows delayed paced text growth while bottom-locked', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    scrollIntoView.mockClear()

    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' paced', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()
    const revisionFollowCalls = scrollIntoView.mock.calls.length
    await vi.advanceTimersByTimeAsync(150)
    await nextTick()

    expect(revisionFollowCalls).toBeGreaterThan(0)
    expect(scrollIntoView.mock.calls.length).toBeGreaterThan(revisionFollowCalls)
    wrapper.unmount()
  })

  it('anchors an already populated keyed timeline at the latest message on mount', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()

    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' })
    wrapper.unmount()
  })

  it('forces the first non-empty render to the latest message even after an empty timeline was unlocked', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const empty = new SessionMessageStore('/repo', 's1')
    const wrapper = mount(MessageTimeline, { props: { snapshot: empty.snapshot.value, loading: false, error: null }, attachTo: document.body })
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 300 })
    await wrapper.get('.timeline').trigger('scroll')
    expect((wrapper.vm as unknown as { atBottom: boolean }).atBottom).toBe(false)
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)
    scrollIntoView.mockClear()

    const populated = messageStore()
    await wrapper.setProps({ snapshot: populated.snapshot.value })
    await nextTick()

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' })
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the reading anchor when new content arrives away from the bottom', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    scrollIntoView.mockClear()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 400 })
    await wrapper.get('.timeline').trigger('scroll')

    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' world', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()

    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('continues following revisions while the viewport is within 80px of the bottom', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    scrollIntoView.mockClear()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 521 })
    await wrapper.get('.timeline').trigger('scroll')

    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' world', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' })
    wrapper.unmount()
  })

  it('shows the latest-message FAB at 80px, fades it after one second, and restores follow on click', async () => {
    vi.useFakeTimers()
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()
    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    scrollIntoView.mockClear()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 521 })

    await wrapper.get('.timeline').trigger('scroll')
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)
    timeline.scrollTop = 520
    await wrapper.get('.timeline').trigger('scroll')
    expect(wrapper.get('[data-testid="timeline-jump-latest"]').classes()).not.toContain('is-fading')
    expect(wrapper.get('.timeline').classes()).toContain('is-scrolling')

    await vi.advanceTimersByTimeAsync(800)
    expect(wrapper.get('.timeline').classes()).not.toContain('is-scrolling')
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.get('[data-testid="timeline-jump-latest"]').classes()).toContain('is-fading')
    await vi.advanceTimersByTimeAsync(300)
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)

    await wrapper.get('.timeline').trigger('scroll')
    await wrapper.get('[data-testid="timeline-jump-latest"]').trigger('click')
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'end', behavior: 'smooth' })
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)

    scrollIntoView.mockClear()
    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' again', partEventRevision: 2 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'end', behavior: 'auto' })
    wrapper.unmount()
  })

  it('preserves the viewport anchor when older messages are prepended', async () => {
    const callbacks = stubIntersectionObserver()
    stubScrollIntoView()
    const current = messageStore('m1', 'newer')
    const initial: SessionSnapshot = { ...current.snapshot.value, nextCursor: 'older-page' }
    const wrapper = mount(MessageTimeline, { props: { snapshot: initial, loading: false, error: null }, attachTo: document.body })
    await nextTick()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 40 })

    callbacks[0]?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(wrapper.emitted('loadMore')).toHaveLength(1)

    current.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' still streaming', partEventRevision: 1 })
    const streamed: SessionSnapshot = { ...current.snapshot.value, nextCursor: 'older-page' }
    await wrapper.setProps({ snapshot: streamed })
    await nextTick()
    expect(timeline.scrollTop).toBe(40)

    const older = messageStore('m0', 'older')
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, writable: true, value: 1300 })
    const prepended: SessionSnapshot = {
      ...streamed,
      clock: streamed.clock + 1,
      entities: { m0: older.snapshot.value.entities.m0!, ...streamed.entities },
      order: ['m0', ...streamed.order],
      nextCursor: null,
    }
    await wrapper.setProps({ snapshot: prepended })
    await nextTick()

    expect(timeline.scrollTop).toBe(340)
    wrapper.unmount()
  })

  it('keeps horizontal overflow inside content and uses transient platform scrollbars', () => {
    expect(timelineSource).toMatch(/\.timeline\s*\{[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;/s)
    expect(timelineSource).toMatch(/\.message\s*\{[^}]*min-width:\s*0;[^}]*overflow-x:\s*hidden;/s)
    expect(timelineSource).toMatch(/\.timeline::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*transparent;/s)
    expect(timelineSource).toMatch(/\.timeline:hover::-webkit-scrollbar-thumb[\s\S]*\.timeline\.is-scrolling::-webkit-scrollbar-thumb/)
    expect(timelineSource).toMatch(/@supports not selector\(::-webkit-scrollbar\)[\s\S]*scrollbar-width:\s*thin;/)
    expect(timelineSource).toMatch(/\.timeline__jump\s*\{[^}]*width:\s*64px;[^}]*height:\s*64px;/s)
  })
})

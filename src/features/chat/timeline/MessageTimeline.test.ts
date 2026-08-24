import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
// @ts-ignore - source-contract checks run in Vitest's Node environment.
import { existsSync, readFileSync } from 'node:fs'
import type { SessionSnapshot } from '../../../state/domain'
import { SessionMessageStore } from '../../../state/SessionMessageStore'
import { normalizePart } from '../../../state/normalizer'
import { directoryColor } from '../../../composables/useDirectoryColor'
import MessageTimeline from './MessageTimeline.vue'
import UserTimelineRow from './UserTimelineRow.vue'

const timelineSource = readFileSync('src/features/chat/timeline/MessageTimeline.vue', 'utf8')
const assistantRowPath = 'src/features/chat/timeline/AssistantTimelineRow.vue'
const userRowPath = 'src/features/chat/timeline/UserTimelineRow.vue'
const assistantRowSource = existsSync(assistantRowPath) ? readFileSync(assistantRowPath, 'utf8') : ''
const userRowSource = existsSync(userRowPath) ? readFileSync(userRowPath, 'utf8') : ''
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

function roleSnapshot(): SessionSnapshot {
  const store = messageStore('a1', 'assistant response')
  const assistant = store.snapshot.value.entities['a1']!
  const userPart = normalizePart({
    id: 'p-u1', sessionID: 's1', messageID: 'u1', type: 'text', text: 'user question',
  } as never)
  return {
    ...store.snapshot.value,
    generation: null,
    entities: {
      u1: {
        ...assistant,
        id: 'u1',
        info: {
          id: 'u1', sessionID: 's1', role: 'user', time: { created: 1_700_000_000_000 },
          agent: 'planner', modelID: 'composer-model',
        },
        parts: { 'p-u1': userPart },
        partOrder: ['p-u1'],
      },
      a1: {
        ...assistant,
        info: {
          ...assistant.info,
          time: { created: 1_700_000_001_000, completed: 1_700_000_002_250 },
          agent: 'build',
          modelID: 'gpt-5',
        },
      },
    },
    order: ['u1', 'a1'],
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalScrollIntoView === undefined) {
    delete (window.HTMLElement.prototype as { scrollIntoView?: typeof window.HTMLElement.prototype.scrollIntoView }).scrollIntoView
  } else {
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  }
})

describe('MessageTimeline', () => {
  it('uses role-specific rows without flat You or Assistant labels', () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const wrapper = mount(MessageTimeline, {
      props: { snapshot: roleSnapshot(), loading: false, error: null, directory: '/repo' },
    })

    const assistant = wrapper.get('[data-testid="assistant-timeline-row"]')
    const user = wrapper.get('[data-testid="user-timeline-row"]')
    expect(assistant.attributes('style')).toContain(`--message-directory-color: ${directoryColor('/repo')}`)
    expect(assistant.find('[data-testid="message-meta"]').exists()).toBe(false)
    expect(assistant.get('[data-testid="message-time"]').text()).toContain('1.3s')
    expect(user.text()).toContain('user question')
    expect(user.get('[data-testid="message-meta"]').text()).toBe('planner · composer-model')
    expect(wrapper.getComponent(UserTimelineRow).props('info')).toMatchObject({ agent: 'planner', modelID: 'composer-model' })
    expect(wrapper.text()).not.toMatch(/\b(?:You|Assistant)\b/)
  })

  it('falls back to the immediately following assistant request metadata for a user row', () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const snapshot = roleSnapshot()
    delete snapshot.entities.u1?.info.agent
    delete snapshot.entities.u1?.info.modelID
    const wrapper = mount(MessageTimeline, {
      props: { snapshot, loading: false, error: null, directory: '/repo' },
    })

    expect(wrapper.get('[data-testid="user-timeline-row"] [data-testid="message-meta"]').text()).toBe('build · gpt-5')
    expect(wrapper.get('[data-testid="assistant-timeline-row"]').find('[data-testid="message-meta"]').exists()).toBe(false)
  })

  it('renders Revert and Fork only for user rows and forwards their message id', async () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const wrapper = mount(MessageTimeline, {
      props: { snapshot: roleSnapshot(), loading: false, error: null },
    })

    const assistant = wrapper.get('[data-testid="assistant-timeline-row"]')
    const user = wrapper.get('[data-testid="user-timeline-row"]')
    /* assistant 行仅有 copy（无 revert/fork）；user 行三按钮齐全。 */
    expect(assistant.find('[data-testid="message-copy-btn"]').exists()).toBe(true)
    expect(assistant.find('[data-testid="message-revert-btn"]').exists()).toBe(false)
    expect(assistant.find('[data-testid="message-fork-btn"]').exists()).toBe(false)
    const copy = user.get('[data-testid="message-copy-btn"]')
    expect(copy.attributes('aria-label')).toBe('复制正文')
    const revert = user.get('[data-testid="message-revert-btn"]')
    const fork = user.get('[data-testid="message-fork-btn"]')
    expect(revert.attributes('aria-label')).toBe('Revert')
    expect(revert.attributes('title')).toBe('Revert')
    expect(revert.find('svg').exists()).toBe(true)
    expect(revert.text()).toBe('')
    expect(fork.attributes('aria-label')).toBe('Fork')
    expect(fork.attributes('title')).toBe('Fork')
    expect(fork.find('svg').exists()).toBe(true)
    expect(fork.text()).toBe('')
    await revert.trigger('click')
    await fork.trigger('click')
    expect(wrapper.emitted('revert')).toEqual([['u1']])
    expect(wrapper.emitted('fork')).toEqual([['u1']])
  })

  it('copies message body as markdown with a unified toast', async () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const wrapper = mount(MessageTimeline, {
      props: { snapshot: roleSnapshot(), loading: false, error: null },
    })

    const assistant = wrapper.get('[data-testid="assistant-timeline-row"] [data-testid="message-copy-btn"]')
    await assistant.trigger('click')
    expect(writeText).toHaveBeenCalledWith('assistant response')
    const { useToast } = await import('../../../ui/feedback/useToast')
    const toasts = useToast().toasts
    expect(toasts.value.at(-1)).toMatchObject({ kind: 'success', message: '已复制正文（Markdown）' })

    writeText.mockRejectedValueOnce(new Error('denied'))
    await assistant.trigger('click')
    expect(toasts.value.at(-1)).toMatchObject({ kind: 'error', message: '复制失败：剪贴板不可用' })
  })

  it('collapses user messages taller than 320px and toggles the full body', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('user-timeline-row__content') ? 400 : 0
    })
    const wrapper = mount(UserTimelineRow, {
      props: { info: { id: 'u-long', time: { created: 1_700_000_000_000 } } },
      slots: { default: '<p>long user message</p>' },
    })
    await nextTick()

    const content = wrapper.get('[data-testid="user-message-content"]')
    const toggle = wrapper.get('[data-testid="user-message-collapse-toggle"]')
    expect(content.classes()).toContain('is-collapsed')
    expect(toggle.text()).toBe('展开')

    await toggle.trigger('click')
    expect(content.classes()).not.toContain('is-collapsed')
    expect(toggle.text()).toBe('折叠')

    await toggle.trigger('click')
    expect(content.classes()).toContain('is-collapsed')
    expect(toggle.text()).toBe('展开')
  })

  it('restores the role-row layout, spacing, and responsive action contracts', () => {
    expect(timelineSource).toContain('AssistantTimelineRow')
    expect(timelineSource).toContain('UserTimelineRow')
    expect(timelineSource).not.toContain("'You' : 'Assistant'")
    expect(timelineSource).toMatch(/\.timeline__messages\s*\{[^}]*gap:\s*var\(--sp-3\);/s)

    expect(assistantRowSource).toMatch(/border-left:\s*2px solid var\(--message-directory-color\)/)
    expect(assistantRowSource).not.toMatch(/background:\s*var\(--surface-c\)/)
    expect(assistantRowSource).toMatch(/\.assistant-timeline-row__parts\s*\{[^}]*gap:\s*var\(--sp-1\);/s)

    expect(userRowSource).toMatch(/align-items:\s*flex-end/)
    expect(userRowSource).toMatch(/\.user-timeline-row__bubble\s*\{[^}]*max-width:\s*min\(66%/s)
    expect(userRowSource).toMatch(/border-top-right-radius:\s*var\(--r-xs\)/)
    expect(userRowSource).not.toMatch(/border-left:/)
    expect(userRowSource).toMatch(/@media \(max-width:\s*560px\)[\s\S]*max-width:\s*min\(92%/)
    expect(userRowSource).toMatch(/\.user-timeline-row__actions\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/s)
    expect(userRowSource).toMatch(/\.user-timeline-row:hover \.user-timeline-row__actions[\s\S]*\.user-timeline-row:focus-within \.user-timeline-row__actions/)
    expect(userRowSource).toMatch(/@media \(hover:\s*none\)[\s\S]*\.user-timeline-row__actions\s*\{[^}]*opacity:\s*1;/s)
  })

  it('renders task-complete notices as left-aligned assistant-flow output', () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const snapshot = roleSnapshot()
    const current = snapshot.entities.u1!
    const notice = normalizePart({
      id: 'notice-1', sessionID: 's1', messageID: 'u1', type: 'text',
      text: '<task id="ses_child" state="completed"><summary>Review complete</summary><task_result>Detailed result</task_result></task>',
    } as never)
    const noticeSnapshot: SessionSnapshot = {
      ...snapshot,
      entities: { u1: { ...current, parts: { 'notice-1': notice }, partOrder: ['notice-1'] } },
      order: ['u1'],
    }

    const wrapper = mount(MessageTimeline, {
      props: { snapshot: noticeSnapshot, loading: false, error: null, directory: '/repo' },
    })

    expect(wrapper.find('[data-testid="user-timeline-row"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="framework-notice-message"]').classes()).toContain('message--framework-notice')
    expect(wrapper.get('[data-testid="framework-notice-card"]').attributes('style')).toContain(`--message-directory-color: ${directoryColor('/repo')}`)
  })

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

  it('shows thinking for a live assistant with only thin placeholders, whitespace, and phase parts', () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const store = messageStore()
    const current = store.snapshot.value.entities.m1!
    const placeholder = normalizePart({
      id: 'thin_placeholder_m1', sessionID: 's1', messageID: 'm1', type: 'text',
      text: '[内容已折叠，点开查看]',
    })
    const whitespace = normalizePart({
      id: 'whitespace', sessionID: 's1', messageID: 'm1', type: 'text', text: ' \n ',
    })
    const step = normalizePart({
      id: 'step-start', sessionID: 's1', messageID: 'm1', type: 'step-start',
    })
    const snapshot: SessionSnapshot = {
      ...store.snapshot.value,
      entities: {
        m1: {
          ...current,
          parts: { [placeholder.id]: placeholder, [whitespace.id]: whitespace, [step.id]: step },
          partOrder: [placeholder.id, whitespace.id, step.id],
        },
      },
      generation: {
        messageID: 'm1',
        partIDs: [placeholder.id, whitespace.id, step.id],
        phase: 'streaming',
      },
    }

    const wrapper = mount(MessageTimeline, { props: { snapshot, loading: false, error: null } })

    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('思考中')
    expect(wrapper.find('.message__spinner').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('[内容已折叠，点开查看]')
  })

  it('replaces thinking with real draft content as soon as a token delta arrives', async () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const store = new SessionMessageStore('/repo', 's1')
    store.dispatch({
      type: 'stream.snapshot', directory: '/repo', sessionID: 's1', messageID: 'm1',
      partID: 'thin_placeholder_m1', phase: 'active', text: '[内容已折叠，点开查看]',
    })
    const wrapper = mount(MessageTimeline, {
      props: { snapshot: store.snapshot.value, loading: false, error: null },
    })
    expect(wrapper.get('[data-testid="generation-status"]').text()).toContain('思考中')

    store.dispatch({
      type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1',
      partID: 'draft', text: '真实回复', partEventRevision: 1,
    })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()

    expect(wrapper.text()).toContain('真实回复')
    expect(wrapper.text()).not.toContain('思考中')
    expect(wrapper.text()).not.toContain('[内容已折叠，点开查看]')
  })

  it('does not show thinking for settled authoritative content', () => {
    stubIntersectionObserver()
    stubScrollIntoView()
    const base = roleSnapshot()
    const assistant = base.entities.a1!
    const snapshot: SessionSnapshot = {
      ...base,
      entities: {
        ...base.entities,
        a1: { ...assistant, authority: 'rest', settled: true },
      },
    }

    const wrapper = mount(MessageTimeline, { props: { snapshot, loading: false, error: null } })

    expect(wrapper.text()).toContain('assistant response')
    expect(wrapper.text()).not.toContain('思考中')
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
    expect(timeline.scrollTop).toBe(400)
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
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 600 })
    await wrapper.get('.timeline').trigger('scroll')

    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' paced', partEventRevision: 1 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()
    expect(timeline.scrollTop).toBe(1000)
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1100 })
    await vi.advanceTimersByTimeAsync(150)
    await nextTick()

    expect(timeline.scrollTop).toBe(1100)
    expect(scrollIntoView).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('anchors an already populated keyed timeline at the latest message on mount', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const store = messageStore()

    const wrapper = mount(MessageTimeline, { props: { snapshot: store.snapshot.value, loading: false, error: null }, attachTo: document.body })
    await nextTick()

    expect(scrollIntoView).not.toHaveBeenCalled()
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

    expect(timeline.scrollTop).toBe(1000)
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="timeline-jump-latest"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('forces an instant bottom jump when switching sessions even if the prior session was unlocked', async () => {
    stubIntersectionObserver()
    const scrollIntoView = stubScrollIntoView()
    const first = messageStore('m1', 'first session')
    const wrapper = mount(MessageTimeline, {
      props: { snapshot: first.snapshot.value, loading: false, error: null },
      attachTo: document.body,
    })
    await nextTick()
    const timeline = wrapper.get('.timeline').element as HTMLElement
    setScrollLayout(timeline, { clientHeight: 400, scrollHeight: 1000, scrollTop: 300 })
    await wrapper.get('.timeline').trigger('scroll')
    scrollIntoView.mockClear()

    const second = new SessionMessageStore('/repo', 's2')
    second.dispatch({
      type: 'stream.snapshot', directory: '/repo', sessionID: 's2', messageID: 'm2', partID: 'p-m2', phase: 'active', text: 'second session',
    })
    await wrapper.setProps({ snapshot: second.snapshot.value })
    await nextTick()
    await nextTick()

    expect(timeline.scrollTop).toBe(1000)
    expect(scrollIntoView).not.toHaveBeenCalled()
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

    expect(timeline.scrollTop).toBe(1000)
    expect(scrollIntoView).not.toHaveBeenCalled()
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
    expect(wrapper.get('[data-testid="timeline-jump-latest"]').text()).toContain('回到底部')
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

    const smoothCalls = scrollIntoView.mock.calls.length
    store.dispatch({ type: 'stream.delta', directory: '/repo', sessionID: 's1', messageID: 'm1', partID: 'p-m1', text: ' again', partEventRevision: 2 })
    await wrapper.setProps({ snapshot: store.snapshot.value })
    await nextTick()
    expect(timeline.scrollTop).toBe(1000)
    expect(scrollIntoView).toHaveBeenCalledTimes(smoothCalls)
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

  it('enforces timeline row width constraints: 880px centered column for both assistant and user rows', () => {
    expect(assistantRowSource).toMatch(/max-width:\s*var\(--chat-text-width,\s*880px\)/)
    expect(assistantRowSource).toMatch(/margin-inline:\s*auto/)
    expect(userRowSource).toMatch(/max-width:\s*var\(--chat-text-width,\s*880px\)/)
    expect(userRowSource).toMatch(/margin-inline:\s*auto/)
  })

  it('uses project hash color for user-timeline-row action buttons instead of --primary', () => {
    expect(userRowSource).toMatch(/\.user-timeline-row__actions button[\s\S]*color:\s*var\(--message-directory-color\);/)
  })

  it('keeps horizontal overflow inside content and uses transient platform scrollbars', () => {
    expect(timelineSource).toMatch(/\.timeline\s*\{[^}]*overflow-y:\s*auto;[^}]*overflow-x:\s*hidden;/s)
    expect(timelineSource).toMatch(/\.message\s*\{[^}]*min-width:\s*0;[^}]*overflow-x:\s*hidden;/s)
    expect(timelineSource).toMatch(/\.timeline::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*transparent;/s)
    expect(timelineSource).toMatch(/\.timeline:hover::-webkit-scrollbar-thumb[\s\S]*\.timeline\.is-scrolling::-webkit-scrollbar-thumb/)
    expect(timelineSource).toMatch(/@supports not selector\(::-webkit-scrollbar\)[\s\S]*scrollbar-width:\s*thin;/)
    expect(timelineSource).toMatch(/\.timeline__jump\s*\{[^}]*border-radius:\s*var\(--r-pill\);[^}]*box-shadow:\s*var\(--elev-1\);/s)
    expect(timelineSource).toMatch(/\.timeline__jump\s*\{[^}]*backdrop-filter:\s*blur\(/s)
    expect(timelineSource).toMatch(/\.timeline__jump-slot\s*\{[^}]*pointer-events:\s*none;/s)
    expect(timelineSource).toMatch(/\.timeline__jump\s*\{[^}]*pointer-events:\s*auto;/s)
  })
})

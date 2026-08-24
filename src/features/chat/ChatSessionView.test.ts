import { mount } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { ErrorStore, SessionMessageStore } from '../../state'
import { WorkflowStore } from '../../state/WorkflowStore'
import { directoryColor } from '../../composables/useDirectoryColor'
import { WORKSPACE_CONTROLLERS } from '../workspace/useWorkspaceControllers'
import ChatSessionView from './ChatSessionView.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { sessionId: 's1' }, query: { directory: '/repo' } }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('../../ui/feedback/useToast', () => ({ useToast: () => ({ push: vi.fn() }) }))

function question(id: string, sessionID: string) {
  return {
    id, sessionID, directory: '/repo',
    questions: [{ question: `Question ${id}`, options: [{ label: 'Yes' }] }],
  }
}

describe('ChatSessionView parity wiring', () => {
  it('renders only current-session workflow cards and shows provider error retry', async () => {
    const workflow = new WorkflowStore()
    workflow.adoptQuestions({
      items: [question('current', 's1'), question('other', 's2')],
      errors: [], authoritativeDirectories: ['/repo'], discoveryComplete: true,
    })
    const store = new SessionMessageStore('/repo', 's1')
    const errors = new ErrorStore()
    store.dispatch({ type: 'session.digest', directory: '/repo', sessionID: 's1', messagesRevision: null, lastError: {
      name: 'ProviderError', message: 'Quota exhausted', at: 1,
      code: 'provider_quota_exceeded' as const, provider: 'openai', retryAfter: 30,
    } })
    const retryProviderError = vi.fn().mockResolvedValue(undefined)
    const controller = {
      directory: '/repo', sessionID: 's1', snapshot: store.snapshot,
      draft: ref(''), loading: ref(false), error: ref(null), mutation: ref('idle'),
      sessionTitle: ref<string | null>('真实会话标题'),
      contextUsage: computed(() => ({ tokens: { total: 32_000 }, limit: 128_000, estimated: false })),
      lastRequestTokens: computed(() => null), todos: computed(() => null),
      selectedAgent: ref(null), selectedModel: ref(null),
      expandedMessageIDs: computed(() => []), authorityMessages: computed(() => []),
      eventTarget: {}, loadInitial: vi.fn(), loadMore: vi.fn(), send: vi.fn(),
      revert: vi.fn(), fork: vi.fn(), abort: vi.fn(), setExpanded: vi.fn(), recover: vi.fn(),
      selectAgent: vi.fn(), selectModel: vi.fn(), setSessionTitle: vi.fn(), retryProviderError, dispose: vi.fn(),
    }
    const workspace = { workflow, errors, chat: () => controller, find: vi.fn(), dispose: vi.fn() }
    const wrapper = mount(ChatSessionView, {
      global: {
        provide: { [WORKSPACE_CONTROLLERS as symbol]: workspace },
        stubs: {
          WorkspacePaneToolbar: {
            props: ['title', 'fullTitle', 'contextUsage'],
            template: '<div data-testid="toolbar">{{ title }}|{{ fullTitle }}<span data-testid="toolbar-usage">{{ contextUsage?.tokens?.total }}|{{ contextUsage?.limit }}</span></div>',
          },
          MessageTimeline: {
            props: ['directory'],
            template: '<div data-testid="timeline">{{ directory }}</div>',
          },
          ChatComposer: { template: '<div data-testid="composer" />' },
        },
      },
    })

    expect(wrapper.text()).toContain('Question current')
    expect(wrapper.text()).not.toContain('Question other')
    expect(wrapper.get('[data-testid="provider-error-banner"]').text()).toContain('openai')
    expect(wrapper.get('[data-testid="provider-error-banner"]').text()).toContain('Quota exhausted')
    expect(wrapper.get('[data-testid="toolbar"]').text()).toContain('真实会话标题')
    expect(wrapper.get('[data-testid="toolbar-usage"]').text()).toBe('32000|128000')
    expect(wrapper.find('[data-testid="chat-session-id-short"]').exists()).toBe(false)
    const watermark = wrapper.get('[data-testid="chat-directory-watermark"]')
    expect(watermark.text()).toBe('repo')
    expect(watermark.attributes('aria-hidden')).toBe('true')
    expect(watermark.attributes('style')).toContain(`color: ${directoryColor('/repo')}26`)
    expect(watermark.attributes('style')).toContain('--wm-size: var(--fs-display)')
    expect(wrapper.get('[data-testid="timeline"]').text()).toBe('/repo')

    controller.sessionTitle.value = null
    await nextTick()
    expect(wrapper.get('[data-testid="toolbar"]').text()).toContain('s1')
    expect(wrapper.find('[data-testid="chat-session-id-short"]').exists()).toBe(false)
    await wrapper.get('[data-testid="provider-error-retry"]').trigger('click')
    expect(retryProviderError).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    workflow.dispose()
    errors.dispose()
    store.dispose()
  })
})

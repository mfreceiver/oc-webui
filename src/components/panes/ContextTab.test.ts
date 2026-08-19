import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ContextTab from './ContextTab.vue'
import type { MessageRow } from '../chat/ChatMessageList.vue'
import type { ProviderEntry, SessionSkeleton } from '../../api/protocol'

function row(overrides: Partial<MessageRow>): MessageRow {
  return {
    key: 'm1',
    id: 'm1',
    role: 'assistant',
    time: '刚刚',
    clock: null,
    agent: null,
    model: null,
    providerID: null,
    tokens: null,
    blocks: [],
    isExpanded: false,
    expanding: false,
    error: null,
    expandRefs: [],
    ...overrides,
  }
}

const session = {
  id: 'sess-abcdef123456',
  directory: '/work',
  agent: 'build',
  model: 'fallback-model',
  modelID: 'gpt-5',
} satisfies SessionSkeleton

const providers: ProviderEntry[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    models: [{ id: 'gpt-5', name: 'GPT-5', limit: { context: 128_000 } }],
  },
]

describe('ContextTab：会话信息与当前加载窗口用量', () => {
  it('只使用最后一条 total>0 的 assistant，并按同一 provider/model 查 context limit', () => {
    const wrapper = mount(ContextTab, {
      props: {
        session,
        messages: [
          row({ key: 'old', providerID: 'openai', model: 'gpt-5', tokens: { total: 12_000 } }),
          row({ key: 'user', role: 'user', providerID: 'openai', model: 'gpt-5', tokens: { total: 99_000 } }),
          row({ key: 'zero', providerID: 'openai', model: 'gpt-5', tokens: { total: 0 } }),
          row({
            key: 'latest',
            providerID: 'openai',
            model: 'gpt-5',
            tokens: { total: 32_000, input: 20_000, output: 8_000 },
          }),
        ],
        providers,
      },
    })

    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('sess-abc')
    expect(wrapper.get('[data-testid="context-session-agent"]').text()).toBe('build')
    expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    expect(wrapper.get('[data-testid="usage-percent"]').text()).toBe('25%')
    expect(wrapper.get('[data-testid="usage-total"]').text()).toContain('32,000 / 128,000')
    expect(wrapper.find('[data-testid="context-conn-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-linked-card"]').exists()).toBe(false)
  })

  it('窗口内无样本或查不到 limit 时上下文长度显示破折号，不做局部累计', async () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: { ...session, title: '命名会话' },
        messages: [row({ tokens: { total: 0 } })],
        providers,
      },
    })
    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('命名会话')
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')

    await wrapper.setProps({
      messages: [row({ providerID: 'other', model: 'unknown', tokens: { total: 42_000 } })],
    })
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
  })
})

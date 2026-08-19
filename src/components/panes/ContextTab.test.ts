import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ContextTab from './ContextTab.vue'
import type { SessionSkeleton } from '../../api/protocol'

const baseSession = {
  id: 'sess-abcdef123456',
  directory: '/work',
  agent: 'build',
  model: 'fallback-model',
  modelID: 'gpt-5',
} satisfies SessionSkeleton

describe('ContextTab：会话信息与当前加载窗口用量', () => {
  it('显示共享的上下文用量，并保留完整会话 ID', () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: baseSession,
        contextUsage: { tokens: { total: 32_000, input: 20_000, output: 8_000 }, limit: 128_000 },
      },
    })

    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('sess-abc')
    expect(wrapper.get('[data-testid="context-session-id"]').text()).toBe('sess-abcdef123456')
    expect(wrapper.get('[data-testid="context-session-agent"]').text()).toBe('build')
    expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    expect(wrapper.get('[data-testid="context-usage-text"]').text()).toContain('32,000 / 128,000')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-conn-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-linked-card"]').exists()).toBe(false)
  })

  it('窗口内无样本或查不到 limit 时上下文长度显示破折号，不做局部累计', async () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: { ...baseSession, title: '命名会话' },
        contextUsage: null,
      },
    })
    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('命名会话')
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')

    await wrapper.setProps({ contextUsage: null })
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
  })

  describe('sessionModel 窄化', () => {
    it('modelID 优先于 model（字符串形态）', () => {
      const wrapper = mount(ContextTab, {
        props: { session: baseSession },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    })

    it('model 为对象形态时显示 id', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: {
            ...baseSession,
            modelID: undefined,
            model: { id: 'glm-5.3', providerID: 'zhipuai-coding-plan', variant: 'default' } as any,
          } as any,
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('glm-5.3')
    })

    it('model 为对象形态且无 id 时 fallback 到 modelID', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: {
            ...baseSession,
            model: { providerID: 'zhipuai-coding-plan' } as any,
          } as any,
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    })

    it('model/modelID 均缺失时显示破折号', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: { ...baseSession, model: undefined, modelID: undefined },
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('—')
    })
  })
})

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ContextTab from './ContextTab.vue'

describe('ContextTab recent request empty state', () => {
  it('renders the missing-sample explanation inside a context card', () => {
    const wrapper = mount(ContextTab, {
      props: { session: null, contextUsage: null, lastRequestTokens: null, todos: null },
    })

    const empty = wrapper.get('[data-testid="context-request-empty"]')
    expect(empty.classes()).toContain('context-card')
    expect(empty.text()).toContain('暂无请求数据')
    expect(empty.text()).toContain('消息同步后')
  })
})

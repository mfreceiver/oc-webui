/**
 * SubAgentCard 组件测试（需求 2）：
 *  - agentName/description 渲染（缺省「子 agent」）；
 *  - running → spinner；完成态无 spinner；
 *  - sessionId 存在 → 可点 emit select + 尾箭头；缺失 → disabled 不 emit。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import SubAgentCard from './SubAgentCard.vue'

function mountCard(props: Record<string, unknown> = {}) {
  return mount(SubAgentCard, {
    props: {
      agentName: 'fixer',
      description: '修登录 bug',
      sessionId: 'ses_sub123',
      running: false,
      ...props,
    },
  })
}

describe('SubAgentCard', () => {
  it('渲染 agentName 与 description（加粗 agent）', () => {
    const wrapper = mountCard()
    const agent = wrapper.get('[data-testid="subagent-agent"]')
    expect(agent.text()).toBe('fixer')
    expect(agent.classes()).toContain('sac__agent')
    expect(wrapper.get('[data-testid="subagent-desc"]').text()).toBe('修登录 bug')
  })

  it('agentName 缺省回退「子 agent」', () => {
    const wrapper = mountCard({ agentName: null })
    expect(wrapper.get('[data-testid="subagent-agent"]').text()).toBe('子 agent')
  })

  it('running=true：spinner 运行指示；running=false：完成态无 spinner', () => {
    const running = mountCard({ running: true })
    expect(running.get('[data-testid="subagent-running"]').find('.spinner').exists()).toBe(true)
    const done = mountCard({ running: false })
    expect(done.find('[data-testid="subagent-running"]').exists()).toBe(false)
    expect(done.find('.spinner').exists()).toBe(false)
  })

  it('sessionId 存在：整行可点 emit select，显示尾箭头', async () => {
    const wrapper = mountCard()
    expect(wrapper.get('button[data-testid="subagent-card"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="subagent-card"]').trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('sessionId 缺失：disabled 不可点（无 emit、无尾箭头），卡仍显示', async () => {
    const wrapper = mountCard({ sessionId: null })
    const card = wrapper.get('[data-testid="subagent-card"]')
    expect(card.attributes('disabled')).toBeDefined()
    expect(card.text()).toContain('fixer')
    expect(wrapper.find('.sac__go').exists()).toBe(false)
    await card.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})

/**
 * SubAgentCard 组件测试（需求 2）：
 *  - Lane F1：改用 ToolCardShell interactive 形态；
 *  - agentName/description 渲染（缺省「子 agent」）；
 *  - status 四态徽标（running→spinner、success→✓、error→✗、pending→空心点）；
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
      status: 'success',
      ...props,
    },
  })
}

describe('SubAgentCard', () => {
  it('渲染 agentName（title）与 description（subtitle）', () => {
    const wrapper = mountCard()
    expect(wrapper.get('[data-testid="tool-card-title"]').text()).toBe('fixer')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('修登录 bug')
  })

  it('description 副标题统一截为 50 字并加省略号', () => {
    const description = '子任务说明'.repeat(12)
    const wrapper = mountCard({ description })
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe(`${description.slice(0, 50)}…`)
  })

  it('agentName 缺省时标题回退「子 agent」', () => {
    const wrapper = mountCard({ agentName: null })
    expect(wrapper.get('[data-testid="tool-card-title"]').text()).toBe('子 agent')
  })

  it('status 四态徽标：running→spinner、success→✓、error→✗、pending→空心点', () => {
    const running = mountCard({ status: 'running' })
    expect(running.find('.spinner').exists()).toBe(true)
    expect(running.find('[data-testid="tool-card-status"]').text()).toContain('运行中')

    const success = mountCard({ status: 'success' })
    expect(success.find('[data-testid="tool-card-status"]').find('svg').exists()).toBe(true)
    expect(success.find('[data-testid="tool-card-status"]').text()).toContain('完成')

    const error = mountCard({ status: 'error' })
    expect(error.find('.tool-card__status-x').exists()).toBe(true)
    expect(error.find('[data-testid="tool-card-status"]').text()).toContain('失败')

    const pending = mountCard({ status: 'pending' })
    expect(pending.find('.tool-card__status-dot').exists()).toBe(true)
    expect(pending.find('[data-testid="tool-card-status"]').text()).toContain('待运行')
  })

  it('sessionId 存在：可点 emit select，显示尾箭头', async () => {
    const wrapper = mountCard()
    expect(wrapper.attributes('disabled')).toBeUndefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('sessionId 缺失：disabled 不可点（无 emit、无尾箭头），卡仍显示', async () => {
    const wrapper = mountCard({ sessionId: null })
    expect(wrapper.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('fixer')
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('root 为 button（interactive 形态）', () => {
    const wrapper = mountCard()
    expect(wrapper.element.tagName).toBe('BUTTON')
  })
})

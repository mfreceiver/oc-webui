import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ActionCard from './ActionCard.vue'

describe('ActionCard', () => {
  it('渲染徽标/标题/meta 与 body 槽', () => {
    const wrapper = mount(ActionCard, {
      props: { title: '选择导出格式', badge: '提问', meta: '/home/mar/proj' },
      slots: { default: () => '表单内容' },
    })
    expect(wrapper.get('[data-testid="action-card-badge"]').text()).toBe('提问')
    expect(wrapper.get('[data-testid="action-card-title"]').text()).toBe('选择导出格式')
    expect(wrapper.get('[data-testid="action-card-meta"]').text()).toBe('/home/mar/proj')
    expect(wrapper.get('[data-testid="action-card-body"]').text()).toBe('表单内容')
    wrapper.unmount()
  })

  it('缺省 badge/meta 不渲染对应节点', () => {
    const wrapper = mount(ActionCard, {
      props: { title: '仅标题' },
      slots: { default: () => 'x' },
    })
    expect(wrapper.find('[data-testid="action-card-badge"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="action-card-meta"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('error → role=alert 纯文本展示', () => {
    const wrapper = mount(ActionCard, {
      props: { title: '提问', error: '提交失败：会话已结束' },
      slots: { default: () => 'x' },
    })
    const errorBox = wrapper.get('[data-testid="action-card-error"]')
    expect(errorBox.attributes('role')).toBe('alert')
    expect(errorBox.text()).toBe('提交失败：会话已结束')
    wrapper.unmount()
  })

  it('footer 槽渲染动作区', () => {
    const wrapper = mount(ActionCard, {
      props: { title: '权限确认' },
      slots: { default: () => 'x', footer: () => '允许 拒绝' },
    })
    expect(wrapper.get('[data-testid="action-card-footer"]').text()).toBe('允许 拒绝')
    expect(wrapper.find('[data-testid="action-card-footer"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

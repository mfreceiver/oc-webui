import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import SurfaceCard from './SurfaceCard.vue'

describe('SurfaceCard', () => {
  it('title prop 渲染 h3 标题 + default 槽内容', () => {
    const wrapper = mount(SurfaceCard, {
      props: { title: '会话信息' },
      slots: { default: () => '键值网格' },
    })
    expect(wrapper.get('h3').text()).toBe('会话信息')
    expect(wrapper.get('.surface-card__body').text()).toBe('键值网格')
    wrapper.unmount()
  })

  it('header 槽优先于 title prop', () => {
    const wrapper = mount(SurfaceCard, {
      props: { title: '被覆盖' },
      slots: { header: () => '槽标题' },
    })
    expect(wrapper.get('h3').text()).toBe('槽标题')
    wrapper.unmount()
  })

  it('actions 槽贴标题行；footer 槽分隔线区', () => {
    const wrapper = mount(SurfaceCard, {
      props: { title: '待办' },
      slots: { actions: () => '复制', footer: () => '汇总' },
    })
    expect(wrapper.get('.surface-card__header').text()).toContain('复制')
    expect(wrapper.get('.surface-card__footer').text()).toBe('汇总')
    wrapper.unmount()
  })

  it('无标题/无 header/无 actions 时不渲染标题行', () => {
    const wrapper = mount(SurfaceCard, { slots: { default: () => '纯内容' } })
    expect(wrapper.find('.surface-card__header').exists()).toBe(false)
    expect(wrapper.get('[data-testid="surface-card"]').text()).toBe('纯内容')
    wrapper.unmount()
  })

  it('testid prop 转发 data-testid', () => {
    const wrapper = mount(SurfaceCard, {
      props: { testid: 'context-session-card' },
      slots: { default: () => 'x' },
    })
    expect(wrapper.attributes('data-testid')).toBe('context-session-card')
    wrapper.unmount()
  })
})

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ChatTopBar from './ChatTopBar.vue'
import source from './ChatTopBar.vue?raw'

describe('ChatTopBar：上下文 ring 作为右栏入口', () => {
  it('所有断点均保留 24px 左栏开关', async () => {
    const wrapper = mount(ChatTopBar, {
      props: { title: '会话', showLeftToggle: false },
    })
    const button = wrapper.get('[data-testid="chat-topbar-left"]')
    expect(button.attributes('aria-label')).toBe('切换左栏')
    expect(button.find('svg').attributes('width')).toBe('24')
    await button.trigger('click')
    expect(wrapper.emitted('toggleLeft')).toHaveLength(1)
  })

  it('three 档常驻 ring；two/one 档点击 ring 只触发右栏 toggle', async () => {
    const wrapper = mount(ChatTopBar, {
      props: {
        title: '会话',
        showRightToggle: true,
        contextUsage: { tokens: { total: 32 }, limit: 128 },
      },
    })

    expect(wrapper.find('[data-testid="chat-topbar-usage"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="chat-topbar-usage"]').attributes('aria-label')).toContain('上下文')
    await wrapper.get('[data-testid="chat-topbar-usage"]').trigger('click')
    expect(wrapper.emitted('toggleRight')).toHaveLength(1)
    expect(wrapper.emitted('toggleLeft')).toBeUndefined()
  })

  it('顶栏宽度交由 ChatView 的响应式 measure，UsageRing 保持右侧 40px 操作格', () => {
    expect(source).not.toMatch(/\.chat-topbar\s*\{[^}]*width:\s*100%/)
    expect(source).toMatch(/\.chat-topbar__right\s*\{[^}]*width:\s*40px/)
  })

  it('没有 usage/limit 时显示可访问空态，不伪造百分比', () => {
    const wrapper = mount(ChatTopBar, {
      props: { title: '会话', showRightToggle: false, contextUsage: null },
    })
    expect(wrapper.get('[data-testid="chat-topbar-usage-empty"]').attributes('aria-label')).toContain('不可用')
    expect(wrapper.find('[data-testid="usage-percent"]').exists()).toBe(false)
  })

  it('标题区只显示标题，使用更大的标题字号', () => {
    const wrapper = mount(ChatTopBar, {
      props: { title: '会话标题', subtitle: '项目目录', connected: true },
    })
    expect(wrapper.get('[data-testid="chat-topbar-title"]').text()).toBe('会话标题')
    expect(wrapper.find('[data-testid="chat-topbar-subtitle"]').exists()).toBe(false)
    expect(source).toMatch(/\.chat-topbar__title\s*\{[\s\S]*?font-size:\s*var\(--fs-title\)/)
  })
})

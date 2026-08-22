/**
 * FrameworkNoticeCard 组件测试（需求 1）：
 *  - Lane F1：头部使用 ToolCardShell interactive 形态；
 *  - 折叠态单行（title+subtitle，无 body）；
 *  - 点击标题栏 emit toggle(messageId)（受控展开，不在组件内翻转）；
 *  - expanded=true → 正文 markdown 渲染（renderMarkdown 同管线）；
 *  - subtitle 缺省不渲染副标题。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import FrameworkNoticeCard from './FrameworkNoticeCard.vue'

function mountCard(props: Record<string, unknown> = {}) {
  return mount(FrameworkNoticeCard, {
    props: {
      messageId: 'msg_1',
      kind: 'task',
      title: 'task complete',
      subtitle: '修好登录 bug',
      body: '已修复并跑通 **3** 个用例',
      ...props,
    },
  })
}

describe('FrameworkNoticeCard', () => {
  it('折叠态：单行 title+subtitle，正文不渲染', () => {
    const wrapper = mountCard()
    expect(wrapper.get('[data-testid="framework-notice-toggle"]').text()).toContain('task complete')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('修好登录 bug')
    expect(wrapper.find('[data-testid="framework-notice-body"]').exists()).toBe(false)
  })

  it('点击标题栏 → emit toggle 携带 messageId（受控：组件内不翻转）', async () => {
    const wrapper = mountCard()
    await wrapper.get('[data-testid="framework-notice-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['msg_1']])
    // 未传 expanded → 仍折叠（外部持有态）
    expect(wrapper.find('[data-testid="framework-notice-body"]').exists()).toBe(false)
  })

  it('expanded=true：浅底展开 + 正文 markdown 渲染（**加粗** → strong）', async () => {
    const wrapper = mountCard({ expanded: true })
    const body = wrapper.get('[data-testid="framework-notice-body"]')
    expect(body.find('strong').text()).toBe('3')
    await wrapper.get('[data-testid="framework-notice-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['msg_1']])
  })

  it('subtitle 为空不渲染副标题；notify kind 正常渲染', () => {
    const wrapper = mountCard({ subtitle: '', kind: 'notify' })
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="framework-notice"]').attributes('data-kind')).toBe('notify')
  })

  it('通知副标题统一截为 50 字并加省略号', () => {
    const subtitle = '通知摘要'.repeat(14)
    const wrapper = mountCard({ subtitle })
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe(`${subtitle.slice(0, 50)}…`)
  })

  it('T3-C4: code block copy works while expand toggle unchanged', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const wrapper = mountCard({ body: '```ts\nconst n = 1\n```', expanded: true })
    const copyBtn = wrapper.find('[data-code-copy]')
    expect(copyBtn.exists()).toBe(true)
    await copyBtn.trigger('click')
    await new Promise<void>((r) => setTimeout(r, 0))
    expect(writeText).toHaveBeenCalled()
    expect(wrapper.find('[data-code-feedback]').text()).toBe('已复制')
    await wrapper.get('[data-testid="framework-notice-toggle"]').trigger('click')
    expect(wrapper.emitted('toggle')).toEqual([['msg_1']])
  })

  it('根容器填满消息列，不另设独立宽度上限', () => {
    const wrapper = mountCard()
    const root = wrapper.get('[data-testid="framework-notice"]')
    expect(root.attributes('style')).toBeUndefined()
    expect(root.classes()).toContain('notice')
  })

  it('T3-C6: chevron 由 ToolCardShell 提供（var(--dur-base) ease-out，R6.3 令牌化）', async () => {
    // @ts-expect-error - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
    const fs = await import('fs')
    const src = fs.readFileSync('src/components/chat/ToolCardShell.vue', 'utf-8')
    expect(src).toContain('transition: transform var(--dur-base) ease-out')
  })
})

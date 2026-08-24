/**
 * ToolCardShell 组件测试（Lane F1 + UX Batch D T4）：
 *  - 统一卡片基座：icon/title/subtitle/状态徽标/chevron/slot
 *  - 四态徽标（success/error/running/pending）
 *  - interactive 形态（button 根节点 + emit select）
 *  - T4（#3/#10）：#preview/#detail 双区结构、CSS 源码契约（?raw：
 *    title 恒 nowrap + 折叠/展开均填满正文列）、
 *    旧 API（subtitle prop + 默认插槽）两态回归、chevron 唯一。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ToolCardShell from './ToolCardShell.vue'
// T4-C2：CSS 源码契约——?raw 直接断言 SFC 源文本（vite 原生支持）。
import toolCardShellSource from './ToolCardShell.vue?raw'

describe('ToolCardShell', () => {
  it('渲染 icon/title/状态映射；subtitle 在 head 行内、默认插槽仅展开态渲染（T4 等价迁移）', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'pnpm test', subtitle: 'bash · +1 −2', status: 'success' },
      slots: { default: '<p data-testid="slot-body">正文</p>' },
    })
    expect(wrapper.find('[data-testid="tool-card-title"]').text()).toBe('pnpm test')
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('完成')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').text()).toBe('bash · +1 −2')
    expect(wrapper.find('[data-testid="slot-body"]').exists()).toBe(false)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.find('[data-testid="slot-body"]').exists()).toBe(true)
  })

  it('running/error 状态映射（运行中/失败）', () => {
    const running = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'running' } })
    expect(running.find('[data-testid="tool-card-status"]').text()).toBe('运行中')
    expect(running.find('.spinner').exists()).toBe(true)
    const failed = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'error' } })
    expect(failed.find('[data-testid="tool-card-status"]').text()).toBe('✗ 失败')
    expect(failed.find('.tool-card__status--error').exists()).toBe(true)
    expect(failed.find('.tool-card__status-x').exists()).toBe(true)
  })

  it('pending 态显示空心灰点 + 「待运行」', () => {
    const wrapper = mount(ToolCardShell, { props: { icon: '⚙', title: 'x', status: 'pending' } })
    expect(wrapper.find('[data-testid="tool-card-status"]').text()).toBe('待运行')
    expect(wrapper.find('.tool-card__status--pending').exists()).toBe(true)
    expect(wrapper.find('.tool-card__status-dot').exists()).toBe(true)
  })

  it('statusText=false：运行中/完成纯图标无文字（spinner 保留）；失败/待运行文字保留', () => {
    // 运行中：文字移除，spinner 仍在（动画不在本组件测试范围），aria-label 兜底。
    const running = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'running', statusText: false } })
    expect(running.find('[data-testid="tool-card-status"]').text()).toBe('')
    expect(running.find('[data-testid="tool-card-status"]').attributes('aria-label')).toBe('运行中')
    expect(running.find('.spinner').exists()).toBe(true)
    expect(running.text()).not.toContain('运行中')

    // 完成：✓ 图标仍在（徽标容器不空、不塌），文字移除。
    const done = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'success', statusText: false } })
    expect(done.find('[data-testid="tool-card-status"]').text()).toBe('')
    expect(done.find('.tool-card__status svg').exists()).toBe(true)
    expect(done.text()).not.toContain('完成')

    // 失败：错误反馈不丢——✗ 失败 文字保留。
    const failed = mount(ToolCardShell, { props: { icon: '❯', title: 'x', status: 'error', statusText: false } })
    expect(failed.find('[data-testid="tool-card-status"]').text()).toBe('✗ 失败')

    // 待运行：用户未点名，文字保留。
    const pending = mount(ToolCardShell, { props: { icon: '⚙', title: 'x', status: 'pending', statusText: false } })
    expect(pending.find('[data-testid="tool-card-status"]').text()).toBe('待运行')
  })

  it('无 status/subtitle 不渲染对应节点；缺省无 chevron', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x' },
    })
    expect(wrapper.find('[data-testid="tool-card-status"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.find('.tool-card__chevron').exists()).toBe(false)
  })

  it('chevron=true 时显示且随 expanded 切换旋转；icon 槽尺寸稳定', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', chevron: true, expanded: false },
    })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(false)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.find('svg.tool-card__chevron').exists()).toBe(true)
    expect(wrapper.find('.tool-card--expanded').exists()).toBe(true)
    expect(wrapper.get('[data-testid="tool-card-title"]').classes()).toContain('tool-card__title')
    expect(wrapper.get('.tool-card__icon').classes()).toContain('tool-card__icon--fixed')
  })

  it('interactive=false（缺省）：根节点为 div，无 select emit', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x' },
    })
    expect(wrapper.element.tagName).toBe('DIV')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('interactive=true：根节点为 button，点击 emit select', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', interactive: true },
    })
    expect(wrapper.element.tagName).toBe('BUTTON')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('interactive + disabled：button 禁用，点击不 emit select', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', interactive: true, disabled: true },
    })
    expect(wrapper.attributes('disabled')).toBeDefined()
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('提供统一卡片宽度与可截断标题的稳定 class hooks', () => {
    const wrapper = mount(ToolCardShell, { props: { icon: '⚙', title: 'x' } })
    expect(wrapper.classes()).toContain('tool-card')
  })
})

/* =========================================================================
 * T4-C1 结构：折叠态 subtitle/preview 并入 head 行（#preview 或 subtitle
 * fallback 二者之一）；展开态 .tool-card__detail；root data-expanded。
 * ======================================================================= */
describe('ToolCardShell T4-C1：#preview/#detail 结构', () => {
  it('折叠态 #preview 插槽优先于 subtitle fallback，均渲染在 head 行内', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'x', subtitle: 'fallback-subtitle' },
      slots: {
        preview: '<p data-testid="pv">预览摘要</p>',
        detail: '<p data-testid="dt">详情内容</p>',
      },
    })
    const preview = wrapper.get('[data-testid="tool-card-preview"]')
    expect(preview.text()).toBe('预览摘要')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    // 折叠态不渲染 detail。
    expect(wrapper.find('.tool-card__detail').exists()).toBe(false)
    expect(wrapper.find('[data-testid="dt"]').exists()).toBe(false)
  })

  it('展开态渲染 .tool-card__detail 且 #detail 优先于默认插槽 fallback；preview 消失', () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'x', expanded: true, subtitle: 'sub' },
      slots: {
        default: '<p data-testid="fb">默认插槽正文</p>',
        detail: '<p data-testid="dt">详情插槽内容</p>',
      },
    })
    const detail = wrapper.get('.tool-card__detail')
    expect(detail.text()).toBe('详情插槽内容')
    expect(wrapper.find('[data-testid="fb"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tool-card-preview"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
  })

  it('root data-expanded 随两态切换', async () => {
    const wrapper = mount(ToolCardShell, { props: { icon: '⚙', title: 'x' } })
    expect(wrapper.attributes('data-expanded')).toBe('false')
    expect(wrapper.classes()).toContain('tool-card--collapsed')
    await wrapper.setProps({ expanded: true })
    expect(wrapper.attributes('data-expanded')).toBe('true')
    expect(wrapper.classes()).toContain('tool-card--expanded')
  })
})

/* =========================================================================
 * T4-C2 CSS 源码契约（?raw）：title 恒定 nowrap（删除两态切换）、折叠宽度
 * 折叠与展开均为正文列全宽、chevron margin-left:auto。
 * ======================================================================= */
describe('ToolCardShell T4-C2：CSS 源码契约', () => {
  it('.tool-card__title 恒定 nowrap，全文件无 white-space:normal 两态切换', () => {
    // R6.2：截断三件套由全局 .truncate-single 提供（scoped 不再内联）。
    expect(toolCardShellSource).toMatch(/class="tool-card__title truncate-single"/)
    expect(toolCardShellSource).not.toContain('white-space:normal')
  })

  it('折叠类与展开类均填满正文列宽度', () => {
    expect(toolCardShellSource).toMatch(/\.tool-card--collapsed\s*\{[^}]*width:\s*100%/)
    expect(toolCardShellSource).toMatch(/\.tool-card--expanded\s*\{[^}]*width:\s*100%/)
    expect(toolCardShellSource).not.toContain('500px')
  })

  it('折叠与展开背景均为白色实底（var(--surface)，不透 hash 底色）', () => {
    expect(toolCardShellSource).toMatch(/\.tool-card\s*\{[^}]*background:\s*var\(--surface\)/)
    expect(toolCardShellSource).toMatch(/\.tool-card--expanded\s*\{[^}]*background:\s*var\(--surface\)/)
    // B3 起 hover 边框使用 color-mix 加深；契约收紧为「背景声明不混色」（原整文件禁 color-mix 过宽）
    expect(toolCardShellSource).not.toMatch(/background:[^;]*color-mix/)
  })

  it('chevron margin-left:auto 且展开旋转 90° 保留', () => {
    expect(toolCardShellSource).toMatch(/\.tool-card__chevron\s*\{[^}]*margin-left:\s*auto/)
    expect(toolCardShellSource).toMatch(
      /\.tool-card--expanded\s+\.tool-card__chevron\s*\{[^}]*rotate\(90deg\)/,
    )
  })

  it('head 恒定 24px 高度 + 垂直居中', () => {
    expect(toolCardShellSource).toMatch(/\.tool-card__head\s*\{[^}]*height:\s*24px/)
    expect(toolCardShellSource).toMatch(/\.tool-card__head\s*\{[^}]*align-items:\s*center/)
  })

  it('折叠态 title flex-shrink:0 不截断；head-subtitle flex:1 单行截断', () => {
    expect(toolCardShellSource).toMatch(/\.tool-card__title\s*\{[^}]*flex-shrink:\s*0/)
    expect(toolCardShellSource).toMatch(/\.tool-card__head-subtitle\s*\{[^}]*flex:\s*1/)
  })

  it('无独立 .tool-card__preview 行；折叠预览并入 head', () => {
    expect(toolCardShellSource).not.toContain('.tool-card__preview')
    expect(toolCardShellSource).not.toContain('.tool-card__subtitle')
  })
})

/* =========================================================================
 * T4-C3 旧 API 回归：仅传 subtitle prop + 默认插槽（模拟旧消费者
 * SubAgentCard/FrameworkNoticeCard 用法）——折叠/展开两态均保持可用。
 * ======================================================================= */
describe('ToolCardShell T4-C3：旧 API 两态回归', () => {
  it('仅 subtitle + 默认插槽：折叠态 subtitle 在 head 行内、默认插槽不渲染；点击 emit select；展开 detail 显示默认插槽', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'pnpm test', subtitle: 'bash · +1 −2', interactive: true },
      slots: { default: '<p data-testid="slot-body">完整正文</p>' },
    })
    // 折叠态：subtitle fallback 渲染于 head 行内。
    expect(wrapper.attributes('data-expanded')).toBe('false')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('bash · +1 −2')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('bash · +1 −2')
    expect(wrapper.find('[data-testid="slot-body"]').exists()).toBe(false)
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
    // 展开态：detail 回退默认插槽，subtitle/preview 不再渲染。
    await wrapper.setProps({ expanded: true })
    expect(wrapper.attributes('data-expanded')).toBe('true')
    expect(wrapper.get('.tool-card__detail').text()).toBe('完整正文')
    expect(wrapper.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="tool-card-preview"]').exists()).toBe(false)
  })

  it('interactive + subtitle 折叠态点击仍 emit select 且 aria-expanded 跟随', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '❯', title: 'x', subtitle: 's', interactive: true, expanded: false },
    })
    expect(wrapper.attributes('aria-expanded')).toBe('false')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.attributes('aria-expanded')).toBe('true')
    await wrapper.trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(2)
  })
})

/* =========================================================================
 * T4-C4 前置：chevron 在 head 内唯一（折叠/展开两态均只渲染一个）。
 * ======================================================================= */
describe('ToolCardShell T4：chevron 唯一', () => {
  it('chevron 元素唯一且位于 head 内，展开态不重复', async () => {
    const wrapper = mount(ToolCardShell, {
      props: { icon: '⚙', title: 'x', chevron: true, interactive: true },
    })
    expect(wrapper.findAll('.tool-card__chevron')).toHaveLength(1)
    expect(wrapper.find('.tool-card__head .tool-card__chevron').exists()).toBe(true)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.findAll('.tool-card__chevron')).toHaveLength(1)
    expect(wrapper.find('.tool-card__head .tool-card__chevron').exists()).toBe(true)
  })
})

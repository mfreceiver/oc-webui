import { h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
// 源码契约：happy-dom 无 CSS anchor positioning 渲染能力，
// anchor-name/position-anchor/position-try 布局效果不可测——以 ?raw 源码断言代替（下注）。
import source from './PopoverRoot.vue?raw'
import PopoverRoot from './PopoverRoot.vue'

function mountPopover(props: Record<string, unknown> = {}) {
  return mount(PopoverRoot, {
    props: { open: false, ...props },
    slots: {
      trigger: () => '触发器',
      default: () => '面板内容',
    },
    attachTo: document.body,
  })
}

describe('PopoverRoot', () => {
  it('面板为 popover=manual，trigger/内容槽渲染', () => {
    const wrapper = mountPopover()
    const panel = wrapper.get('[data-testid="popover-root-panel"]')
    expect(panel.attributes('popover')).toBe('manual')
    expect(wrapper.get('.popover-root__anchor').text()).toBe('触发器')
    expect(panel.text()).toBe('面板内容')
    wrapper.unmount()
  })

  it('回退模式不注入 position-area 类与 position-anchor（CSS 锚定彻底脱开）', async () => {
    // position-area 会覆盖 inset，与 JS 回退的内联定位冲突——原生禁用后
    // 面板不得携带任何 CSS 锚定钩子（类/内联 position-anchor）。
    const wrapper = mountPopover({ placement: 'top-end' })
    const panel = wrapper.get('[data-testid="popover-root-panel"]')
    expect(panel.classes()).not.toContain('popover-root__panel--top-end')
    expect(panel.attributes('style') ?? '').not.toContain('position-anchor')
    await wrapper.setProps({ placement: 'left-start' })
    expect(panel.classes()).not.toContain('popover-root__panel--left-start')
    wrapper.unmount()
  })

  it('v-model:open 开闭不抛错（showPopover/hidePopover 可选调用容差）', async () => {
    const wrapper = mountPopover()
    await wrapper.setProps({ open: true })
    expect(wrapper.emitted('update:open')).toBeUndefined()
    await wrapper.setProps({ open: false })
    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })

  it('Escape（document keydown）→ emit update:open false 且 preventDefault', async () => {
    const wrapper = mountPopover({ open: true })
    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    document.dispatchEvent(escapeEvent)
    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('面板外 pointerdown → 关闭；面板内与 trigger 命中豁免', async () => {
    const wrapper = mountPopover({ open: true })

    // 面板内：不关闭
    await wrapper.get('[data-testid="popover-root-panel"]').trigger('pointerdown')
    expect(wrapper.emitted('update:open')).toBeUndefined()

    // trigger 锚内：不关闭（开合交由消费方 toggle）
    await wrapper.get('.popover-root__anchor').trigger('pointerdown')
    expect(wrapper.emitted('update:open')).toBeUndefined()

    // 面板外（document）：关闭
    document.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    expect(wrapper.emitted('update:open')).toEqual([[false]])
    wrapper.unmount()
  })

  it('tab 交互的 composedPath 命中面板时保持打开', async () => {
    const wrapper = mount(PopoverRoot, {
      props: { open: true },
      slots: {
        trigger: () => '触发器',
        default: () => h('button', { type: 'button', role: 'tab', 'data-testid': 'context-popover-tab' }, '文件'),
      },
      attachTo: document.body,
    })
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    const tab = wrapper.get('[data-testid="context-popover-tab"]').element
    const event = new Event('pointerdown', { bubbles: true })
    Object.defineProperty(event, 'composedPath', { value: () => [tab, panel, document, window] })
    document.dispatchEvent(event)

    expect(wrapper.emitted('update:open')).toBeUndefined()
    wrapper.unmount()
  })

  it('关闭后焦点还原 opener', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const wrapper = mountPopover({ open: false })
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    expect(document.activeElement).toBe(opener)
    opener.remove()
    wrapper.unmount()
  })

  // —— 源码契约（happy-dom 能力外，见文件头注释）——
  it('源码包含 CSS anchor positioning 关键声明', () => {
    expect(source).toContain('anchor-name')
    expect(source).toContain('position-anchor')
    expect(source).toContain('position-try-fallbacks')
    expect(source).toContain('position-area')
    expect(source).toMatch(/popover="manual"/)
  })

  it('position-area 类用物理关键字（Chrome 不解析第二轴逻辑 start/end）', () => {
    // 回归守护：逻辑关键字第二轴在真实 Chrome 整条声明被丢弃，
    // panel 以 position-area:none 落视口左上角（见 2026-08 P0 缺陷）。
    expect(source).toContain('position-area: bottom left')
    expect(source).toContain('position-area: top right')
    expect(source).not.toMatch(/position-area:\s*(top|bottom|left|right)\s+(start|end)\b/)
  })
})

// —— JS 定位回退（CSS anchor positioning 不支持时的浏览器）——
// happy-dom 的 CSS 全局是逐访问新建对象的 getter（CSS === CSS 为 false），
// spyOn 会打到一次性对象上，须 vi.stubGlobal 整体替换才能驱动回退路径
// （检测在组件 setup 期逐实例求值，stub 先于 mount 生效）。
const ANCHOR_RECT = { top: 100, right: 90, bottom: 120, left: 40, width: 50, height: 20 }
const PANEL_RECT = { top: 0, right: 200, bottom: 80, left: 0, width: 200, height: 80 }

function stubRect(el: Element, rect: typeof ANCHOR_RECT): ReturnType<typeof vi.spyOn> {
  const box = { x: rect.left, y: rect.top, toJSON: () => ({}), ...rect }
  return vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(box as DOMRect)
}

describe('PopoverRoot JS 定位回退', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('打开后按 anchorEl rect 注入 top/left/margin（bottom-start）并揭示面板', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px') // anchor.bottom 120 + gap 8（--sp-2）
    expect(panel.style.left).toBe('40px') // start 对齐 anchor.left
    expect(panel.style.margin).toBe('0px') // 间隙并入 JS 偏移，避免与 CSS margin 叠加
    expect(panel.style.visibility).toBe('') // 定位完成后揭示（不再隐藏）
    wrapper.unmount()
  })

  it('placement 对齐矩阵：top-end / bottom-end / right-center（含行轴夹紧）', async () => {
    // top-end/bottom-end 的原始 left=-110px（90-200）越出视口左缘 → 夹紧到 0
    const cases: Array<{ placement: string; top: string; left: string }> = [
      { placement: 'top-end', top: '12px', left: '0px' }, // 100-80-8 / max(90-200, 0)
      { placement: 'bottom-end', top: '128px', left: '0px' }, // 120+8 / max(90-200, 0)
      { placement: 'right-center', top: '70px', left: '98px' }, // 100+10-40 / 90+8（无需夹紧）
    ]
    for (const c of cases) {
      vi.stubGlobal('CSS', { supports: () => false })
      const wrapper = mountPopover({ placement: c.placement })
      stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
      stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
      await wrapper.setProps({ open: true })
      await nextTick()
      const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
      expect(panel.style.top, c.placement).toBe(c.top)
      expect(panel.style.left, c.placement).toBe(c.left)
      wrapper.unmount()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('rect 全 0（jsdom/happy-dom 无布局）也给出确定值', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    const wrapper = mountPopover()
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('8px') // 0 + gap
    expect(panel.style.left).toBe('0px')
    wrapper.unmount()
  })

  it('scroll（capture）与 window resize 触发重定位', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    const wrapper = mountPopover()
    const anchorSpy = stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px')

    anchorSpy.mockReturnValue({ x: 40, y: 200, toJSON: () => ({}), ...ANCHOR_RECT, top: 200, bottom: 220 } as DOMRect)
    document.dispatchEvent(new Event('scroll'))
    expect(panel.style.top).toBe('228px') // 220 + 8

    anchorSpy.mockReturnValue({ x: 40, y: 300, toJSON: () => ({}), ...ANCHOR_RECT, top: 300, bottom: 320 } as DOMRect)
    window.dispatchEvent(new Event('resize'))
    expect(panel.style.top).toBe('328px')
    wrapper.unmount()
  })

  it('关闭时清理内联定位样式并停止重定位监听', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    const wrapper = mountPopover()
    const anchorSpy = stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px')

    await wrapper.setProps({ open: false })
    expect(panel.style.top).toBe('')
    expect(panel.style.left).toBe('')
    expect(panel.style.margin).toBe('')

    anchorSpy.mockReturnValue({ x: 40, y: 200, toJSON: () => ({}), ...ANCHOR_RECT, top: 200, bottom: 220 } as DOMRect)
    document.dispatchEvent(new Event('scroll'))
    expect(panel.style.top).toBe('') // 监听已移除，不再写入
    wrapper.unmount()
  })

  it('原生 anchor positioning 支持时仍恒走回退（scroll/resize 重定位监听生效）', async () => {
    vi.stubGlobal('CSS', { supports: () => true })
    const wrapper = mountPopover()
    const anchorSpy = stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px') // 回退模式照常注入内联定位

    anchorSpy.mockReturnValue({ x: 40, y: 200, toJSON: () => ({}), ...ANCHOR_RECT, top: 200, bottom: 220 } as DOMRect)
    document.dispatchEvent(new Event('scroll'))
    expect(panel.style.top).toBe('228px') // 回退监听已挂载
    wrapper.unmount()
  })

  it('flip-block：下方放不下翻到上方（完整可见才采纳）', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    // 视口高 140：bottom-start 顶到 128+80=208 > 140 → 翻 top-start=100-80-8=12（12+80=92 ≤ 140 ✓）
    vi.stubGlobal('innerHeight', 140)
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('12px')
    expect(panel.style.left).toBe('40px') // start 对齐不因翻转改变
    wrapper.unmount()
  })

  it('flip-block：翻转后也放不下则维持原向（配合 max-height 自收缩）', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    // 视口高 90：top-start=12，12+80=92 > 90 → 不采纳，维持 bottom 128px
    vi.stubGlobal('innerHeight', 90)
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px')
    wrapper.unmount()
  })

  it('行轴夹紧：panel 宽超出视口时左贴 0，不越右缘', async () => {
    vi.stubGlobal('CSS', { supports: () => false })
    // 视口宽 100 < panel 200：left 40 → min(max(40,0), max(0,100-200)) = 0
    vi.stubGlobal('innerWidth', 100)
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.left).toBe('0px')
    wrapper.unmount()
  })

  // —— 原生路径已禁用（2026-08 真机取证，见组件注释）：CSS anchor 判定恒走回退 ——
  it('anchor-name 与 position-area(bottom left) 双探针均真 → 仍恒走 JS 回退（注入内联定位）', async () => {
    vi.stubGlobal('CSS', {
      supports: (prop: string, value?: string) =>
        prop === 'anchor-name: --a' || (prop === 'position-area' && value === 'bottom left'),
    })
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px')
    expect(panel.style.left).toBe('40px')
    expect(panel.style.margin).toBe('0px')
    expect(panel.style.visibility).toBe('')
    wrapper.unmount()
  })

  it('anchor-name 真但 position-area 假 → 判不支持，走回退路径（写内联定位）', async () => {
    // 模拟语法歧义浏览器：支持 anchor-name 但不认 position-area
    vi.stubGlobal('CSS', {
      supports: (prop: string) => prop === 'anchor-name: --a',
    })
    const wrapper = mountPopover()
    stubRect(wrapper.get('.popover-root__anchor').element, ANCHOR_RECT)
    stubRect(wrapper.get('[data-testid="popover-root-panel"]').element, PANEL_RECT)
    await wrapper.setProps({ open: true })
    await nextTick()
    const panel = wrapper.get('[data-testid="popover-root-panel"]').element as HTMLElement
    expect(panel.style.top).toBe('128px')
    expect(panel.style.left).toBe('40px')
    expect(panel.style.margin).toBe('0px')
    wrapper.unmount()
  })
})

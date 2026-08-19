/**
 * 中栏图标体系（redesign §3.2，ChatTopBar 定义）：零依赖内联 SVG，stroke 风格
 * 统一（2px 圆头），默认尺寸 18（--icon-sm）。消费方：ChatTopBar / ChatComposer /
 * ChatMessageList（跳底 FAB）/ MainShell（空态顶栏，替换 ☰/ⓘ 文本占位）。
 */
import { defineComponent, h, type VNodeArrayChildren } from 'vue'

function makeIcon(children: VNodeArrayChildren, opts?: { fill?: boolean }) {
  return defineComponent({
    name: 'IconGlyph',
    props: { size: { type: Number, default: 18 } },
    setup(props) {
      return () =>
        h(
          'svg',
          {
            width: props.size,
            height: props.size,
            viewBox: '0 0 24 24',
            fill: opts?.fill === true ? 'currentColor' : 'none',
            stroke: opts?.fill === true ? 'none' : 'currentColor',
            'stroke-width': 2,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
          },
          children,
        )
    },
  })
}

/** ☰ 菜单（打开左栏抽屉）。 */
export const IconMenu = makeIcon([h('path', { d: 'M4 6h16M4 12h16M4 18h16' })])

/** ⓘ 会话信息（打开右栏抽屉/面板）。 */
export const IconInfo = makeIcon([
  h('circle', { cx: 12, cy: 12, r: 9 }),
  h('path', { d: 'M12 11v5' }),
  h('path', { d: 'M12 8h.01' }),
])

/** 发送（纸飞机）。 */
export const IconSend = makeIcon([
  h('path', { d: 'M22 2 11 13' }),
  h('path', { d: 'M22 2 15 22l-4-9-9-4Z' }),
])

/** 停止（实心方块）。 */
export const IconStop = makeIcon([h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 })], {
  fill: true,
})

/** Agent（人形轮廓）。 */
export const IconAgent = makeIcon([
  h('circle', { cx: 12, cy: 8, r: 4 }),
  h('path', { d: 'M4 20c0-4 3.6-6 8-6s8 2 8 6' }),
])

/** 向下箭头（跳底 FAB）。 */
export const IconArrowDown = makeIcon([h('path', { d: 'M12 5v14M5 12l7 7 7-7' })])

/** 文件（右栏 FilesTab 列表行 / §4.1）。 */
export const IconFile = makeIcon([
  h('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z' }),
  h('path', { d: 'M14 2v6h6' }),
])

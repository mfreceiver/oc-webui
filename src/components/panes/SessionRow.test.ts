import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { SessionSkeleton, SessionStatusEntry } from '../../api/protocol'
import type { CompositeStatus } from '../../features/sessions/sessionIndexStore'
import { directoryColor, paletteForegroundColor } from '../../composables/useDirectoryColor'
import SessionRow from './SessionRow.vue'
import SessionActionMenu from './SessionActionMenu.vue'
import sessionRowSource from './SessionRow.vue?raw'

function makeSession(overrides: Partial<SessionSkeleton> = {}): SessionSkeleton {
  return {
    id: 'sess-abcdef123456',
    directory: '/home/mar/projects/foo',
    title: '修复登录问题',
    time: { updated: String(Date.now() - 60_000) },
    ...overrides,
  }
}

describe('SessionRow 徽标优先级（question/permission > retry > busy > 无）', () => {
  it('hasPending + retry + busy 同时成立时只显示待处理徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        hasPending: true,
        status: { type: 'retry' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-pending"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
  })

  it('hasPending + busy 时只显示待处理徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        hasPending: true,
        status: { type: 'busy' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-pending"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
  })

  it('无待处理时 retry 优先于 busy 的语义：retry 状态显示重试徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'retry' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-retry"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('重试中')
  })

  it('busy 状态显示 spinner 徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'busy' } satisfies SessionStatusEntry,
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-busy"] .spinner').exists()).toBe(true)
  })

  it('idle / 无状态且无待处理时不显示任何徽标', () => {
    const idle = mount(SessionRow, {
      props: { session: makeSession(), status: { type: 'idle' } satisfies SessionStatusEntry },
    })
    expect(idle.find('[data-testid="badge-pending"]').exists()).toBe(false)
    expect(idle.find('[data-testid="badge-retry"]').exists()).toBe(false)
    expect(idle.find('[data-testid="badge-busy"]').exists()).toBe(false)

    const bare = mount(SessionRow, { props: { session: makeSession() } })
    expect(bare.find('.session-row__badge').exists()).toBe(false)
  })
})

describe('SessionRow 选中态展开按钮', () => {
  it('选中行及其后代选中变体的展开按钮 hover 不覆盖 hash 色选中底', () => {
    expect(sessionRowSource).toMatch(
      /\.session-row--selected\s+\.session-row__expand:hover,[\s\S]*?\.session-row--selected\s+\.session-row__expand:focus-visible\s*\{[^}]*background:\s*transparent/,
    )
    expect(sessionRowSource).toMatch(
      /\.session-row__expand--descendant-selected:hover,[\s\S]*?\.session-row__expand--descendant-selected:focus-visible\s*\{[^}]*background:\s*var\(--session-selected/,
    )
  })

  it('后代选中三角基础态也用项目 hash 色选中底（进入子会话后不再是固定蓝）', () => {
    expect(sessionRowSource).toMatch(
      /\.session-row__expand--descendant-selected\s*\{[^}]*background:\s*var\(--session-selected, var\(--secondary-container\)\)/,
    )
  })

  it('选中高亮使用项目 hash 色：CSS 变量由 directory 色注入', () => {
    expect(sessionRowSource).toMatch(
      /\.session-row--selected,\s*\n\.session-row--selected:hover\s*\{[\s\S]*?background:\s*var\(--session-selected/,
    )
  })
})

describe('SessionRow 行内容与事件', () => {
  it('标题缺省时回退 id 前 8 位', () => {
    const session = makeSession()
    delete session.title
    const wrapper = mount(SessionRow, {
      props: { session },
    })
    expect(wrapper.find('.session-row__title').text()).toBe('sess-abc')
  })

  it('点击 emit select 且携带 id 与 directory', async () => {
    const session = makeSession()
    const wrapper = mount(SessionRow, { props: { session } })
    await wrapper.get('[data-testid="session-select"]').trigger('click')
    const events = wrapper.emitted('select')
    expect(events).toHaveLength(1)
    expect(events![0]).toEqual([{ id: session.id, directory: session.directory }])
  })

  it('使用非交互 wrapper + 独立选择/菜单按钮，菜单点击不触发 select', async () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    expect(wrapper.element.tagName).toBe('DIV')
    expect(wrapper.findAll('button')).toHaveLength(2)
    await wrapper.get('[data-testid="session-menu-trigger"]').trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).not.toBeNull()
    wrapper.unmount()
  })

  it('busy 时显示行内 spinner 并禁用菜单按钮', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession(), busy: true } })
    expect(wrapper.find('[data-testid="session-operation-spinner"]').exists()).toBe(true)
    expect((wrapper.get('[data-testid="session-menu-trigger"]').element as HTMLButtonElement).disabled).toBe(true)
  })

  it('抽屉关闭时关闭已打开的动作菜单', async () => {
    const wrapper = mount(SessionRow, {
      attachTo: document.body,
      props: { session: makeSession(), drawerOpen: true },
    })
    await wrapper.get('[data-testid="session-menu-trigger"]').trigger('click')
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).not.toBeNull()
    await wrapper.setProps({ drawerOpen: false })
    expect(document.body.querySelector('[data-testid="session-action-menu"]')).toBeNull()
    wrapper.unmount()
  })

  it('副标题包含目录 basename', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    expect(wrapper.find('.session-row__subtitle').text()).toContain('foo')
  })

  it('wire v4 数字 epoch ms time.updated → 副标题相对时间正确显示（非 —）', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession({ time: { updated: Date.now() - 90_000 } }) },
    })
    const subtitle = wrapper.find('.session-row__subtitle').text()
    expect(subtitle).toContain('1 min')
    expect(subtitle).not.toContain('-')
  })

  it('time.updated 兼容形状：ISO 字符串与纯数字字符串均正确；缺失 → —', () => {
    const iso = mount(SessionRow, {
      props: {
        session: makeSession({ time: { updated: new Date(Date.now() - 90_000).toISOString() } }),
      },
    })
    expect(iso.find('.session-row__subtitle').text()).toContain('1 min')
    const digitString = mount(SessionRow, {
      props: { session: makeSession({ time: { updated: String(Date.now() - 90_000) } }) },
    })
    expect(digitString.find('.session-row__subtitle').text()).toContain('1 min')
    const missing = mount(SessionRow, { props: { session: makeSession({ time: {} }) } })
    expect(missing.find('.session-row__subtitle').text()).toContain('-')
  })

  it('② 项目主题色点：目录名左侧 8px 圆点，同目录恒同色（与 hash 色同源 directoryColor）', () => {
    const a = mount(SessionRow, { props: { session: makeSession() } })
    const dot = a.find('[data-testid="session-project-dot"]')
    expect(dot.exists()).toBe(true)
    expect(dot.attributes('aria-hidden')).toBe('true')
    expect(dot.attributes('style')).toContain(`background-color: ${directoryColor('/home/mar/projects/foo')}`)
    // 色点为副标题（目录标注行）第一个子元素——缀在项目名左侧。
    expect(a.get('.session-row__subtitle').element.firstElementChild).toBe(dot.element)
    // 同目录另一行恒同色；样式尺寸 8px 圆形。
    const b = mount(SessionRow, { props: { session: makeSession({ title: '另一会话' }) } })
    expect(b.get('[data-testid="session-project-dot"]').attributes('style')).toBe(
      dot.attributes('style'),
    )
  })
})

describe('SessionRow 展开子会话 chevron（左栏改造需求 2）', () => {
  it('默认（未启用 expandable）不渲染 chevron，保留 chat 图标与两按钮布局', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    expect(wrapper.find('[data-testid="session-expand"]').exists()).toBe(false)
    expect(wrapper.find('.session-row__glyph').exists()).toBe(true)
    expect(wrapper.findAll('button')).toHaveLength(2)
  })

  it('点击行本体只 select 不触发展开；点击 chevron 只 toggleExpand 不误选', async () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: false },
    })
    await wrapper.get('[data-testid="session-select"]').trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
    expect(wrapper.emitted('toggleExpand')).toBeUndefined()

    await wrapper.get('[data-testid="session-expand"]').trigger('click')
    expect(wrapper.emitted('toggleExpand')).toHaveLength(1)
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('expanded 控制 chevron 方向与 aria-expanded；expandable 行隐藏 chat 图标', async () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: false },
    })
    expect(wrapper.get('[data-testid="session-expand"]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.session-row__glyph').exists()).toBe(false)
    await wrapper.setProps({ expanded: true })
    expect(wrapper.get('[data-testid="session-expand"]').attributes('aria-expanded')).toBe('true')
  })

  it('行首三角与已关联项目行统一：row-chevron 共享类 + 18px 三角（折叠▶/展开▼语义）', async () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: false },
    })
    const expandBtn = wrapper.get('[data-testid="session-expand"]')
    // 两区共享三角列类（列宽/颜色单一来源 style.css .row-chevron）
    expect(expandBtn.classes()).toContain('row-chevron')
    // 18px 三角（与 LinkedProjectsSection project-chevron 同尺寸 = --icon-sm）
    expect(expandBtn.get('svg').attributes('width')).toBe('18')
    expect(expandBtn.get('svg').attributes('height')).toBe('18')
    expect(expandBtn.attributes('aria-expanded')).toBe('false')
    // 展开态三角方向切换（chevron_right ▶ → expand_more ▼）
    const collapsedPath = expandBtn.get('svg path').attributes('d')
    await wrapper.setProps({ expanded: true })
    expect(expandBtn.get('svg path').attributes('d')).not.toBe(collapsedPath)
  })

  it('spinner 冻结修复：delay 由 SyncedSpinner 在元素挂载时采样（源码锁定，不逐渲染重算）', () => {
    // 旧用法 :style="syncedSpinnerStyle()" 每次渲染重写内联 animation-delay →
    // 浏览器 seek 运行中动画，高频重渲染下视觉冻结；条件 spinner 也不能用消费
    // 组件 setup 的陈旧采样（相位可差近 800ms）——统一走 SyncedSpinner 包装。
    expect(sessionRowSource).not.toContain('syncedSpinnerStyle')
    expect(sessionRowSource).toMatch(/<SyncedSpinner\b/)
  })
})

describe('SessionRow 需求⑦ descendantSelected 三角高亮', () => {
  it('descendantSelected + 未展开 → 三角有高亮 class', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: false, descendantSelected: true },
    })
    const expandBtn = wrapper.get('[data-testid="session-expand"]')
    expect(expandBtn.classes()).toContain('session-row__expand--descendant-selected')
  })

  it('descendantSelected + 已展开 → 三角无高亮 class（子行自身高亮负责指示）', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: true, descendantSelected: true },
    })
    const expandBtn = wrapper.get('[data-testid="session-expand"]')
    expect(expandBtn.classes()).not.toContain('session-row__expand--descendant-selected')
  })

  it('descendantSelected=false（默认）→ 三角无高亮 class', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), expandable: true, expanded: false },
    })
    const expandBtn = wrapper.get('[data-testid="session-expand"]')
    expect(expandBtn.classes()).not.toContain('session-row__expand--descendant-selected')
  })
})

describe('SessionRow 新 SessionActionMenu API 适配', () => {
  it('SessionActionMenu 接收 session prop 而非 session-id', () => {
    const session = makeSession()
    const wrapper = mount(SessionRow, { props: { session } })
    const menu = wrapper.findComponent(SessionActionMenu)
    expect(menu.props('session')).toStrictEqual(session)
  })

  it('SessionActionMenu 的 rename 事件原样向上转发', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    const menu = wrapper.findComponent(SessionActionMenu)
    const payload = { session: makeSession(), returnFocusEl: null as HTMLElement | null }
    menu.vm.$emit('rename', payload)
    expect(wrapper.emitted('rename')).toHaveLength(1)
    expect(wrapper.emitted('rename')![0]).toEqual([payload])
  })
})

describe('T8（ux-batch-d #6）composite 子树 busy 徽标 + #8 强制中止转发', () => {
  const idleRootBusyChildren: CompositeStatus = {
    selfBusy: false,
    busyChildCount: 2,
    busyChildTitleSamples: ['子任务甲', '子任务乙'],
    busyChildOverflowCount: 1,
  }

  it('selfBusy → 现有「运行中」徽标不变，不渲染「子任务」次要徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'busy' } satisfies SessionStatusEntry,
        composite: { selfBusy: true, busyChildCount: 3, busyChildTitleSamples: ['a'], busyChildOverflowCount: 2 },
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
  })

  it('idle 根 + busy 子树 → 与 selfBusy 相同的主 busy 旋转徽标；title 含子任务样本', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), composite: idleRootBusyChildren },
    })
    const busy = wrapper.find('[data-testid="badge-busy"]')
    expect(busy.exists()).toBe(true)
    expect(busy.find('.spinner').attributes('title')).toBe('运行中：子任务甲、子任务乙、另 1 个')
    expect(busy.find('.spinner').attributes('aria-label')).toBe('运行中：子任务甲、子任务乙、另 1 个')
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('子任务 2')
  })

  it('overflow=0 时主 busy 徽标 title 只有子任务样本（不附「另 N 个」）', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        composite: { selfBusy: false, busyChildCount: 1, busyChildTitleSamples: ['唯一子任务'], busyChildOverflowCount: 0 },
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"] .spinner').attributes('title')).toBe('运行中：唯一子任务')
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
  })

  it('topologyIncomplete 且无 busy 徽标 → 独立「?」徽标（title 子任务列表不完整）', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), topologyIncomplete: true },
    })
    const unknown = wrapper.find('[data-testid="badge-unknown"]')
    expect(unknown.exists()).toBe(true)
    expect(unknown.text()).toBe('?')
    expect(unknown.attributes('title')).toBe('子任务列表不完整')
  })

  it('topologyIncomplete + busy 子树主徽标在场 → 不再渲染「?」或次要徽标', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), topologyIncomplete: true, composite: idleRootBusyChildren },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
  })

  it('topologyComplete（incomplete=false）+ composite 缺席 → 正常无子任务，不渲染「?」也不渲染次要徽标', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), topologyIncomplete: false },
    })
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
  })

  it('SessionActionMenu force-abort → 原样上抛（rootId/directory）', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession(), composite: idleRootBusyChildren },
      global: {
        stubs: {
          SessionActionMenu: {
            props: ['open', 'anchor', 'session', 'disabled', 'composite'],
            emits: ['close', 'action', 'rename', 'force-abort'],
            template: `<button data-testid="stub-force-abort" @click="$emit('force-abort', { rootId: session.id, directory: session.directory })" />`,
          },
        },
      },
    })
    void wrapper.get('[data-testid="stub-force-abort"]').trigger('click')
    expect(wrapper.emitted('forceAbort')?.[0]).toEqual([
      { rootId: 'sess-abcdef123456', directory: '/home/mar/projects/foo' },
    ])
  })
})

describe('rev-sgpt B1 修复：composite.selfBusy 驱动主 busy 徽标（状态源矛盾用例，不同时传两个 busy 源）', () => {
  const selfBusyComposite: CompositeStatus = {
    selfBusy: true,
    busyChildCount: 0,
    busyChildTitleSamples: [],
    busyChildOverflowCount: 0,
  }

  it('status=null + composite.selfBusy=true → 主 busy 徽标出现；无子任务徽标、无「?」', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        composite: selfBusyComposite,
        topologyIncomplete: true,
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    // effective busy 在场时拓扑不完整也不得显示「?」（终审 B1 第 3 条）。
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
  })

  it('status.type=idle + composite.selfBusy=true → 同断言（陈旧 idle 不压住 composite 权威源）', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'idle' } satisfies SessionStatusEntry,
        composite: selfBusyComposite,
        topologyIncomplete: true,
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
  })

  it('composite 在场且 selfBusy=false → composite 为准：陈旧 status.type=busy 不再驱动主 busy 徽标', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession(),
        status: { type: 'busy' } satisfies SessionStatusEntry,
        composite: {
          selfBusy: false,
          busyChildCount: 0,
          busyChildTitleSamples: [],
          busyChildOverflowCount: 0,
        },
      },
    })
    expect(wrapper.find('[data-testid="badge-busy"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-sub"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="badge-unknown"]').exists()).toBe(false)
  })
})

describe('审计③/⑫：glyph 双变量注入 + 选中底 color-mix 化', () => {
  it('glyph 注入 --session-glyph/--session-glyph-light（图标档 3.05），不再注入裸 color', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    const glyphStyle = wrapper.get('.session-row__glyph').attributes('style') ?? ''
    expect(glyphStyle).toContain(`--session-glyph: ${directoryColor(makeSession().directory)}`)
    expect(glyphStyle).toContain(
      `--session-glyph-light: ${paletteForegroundColor(directoryColor(makeSession().directory), 3.05)}`,
    )
    expect(glyphStyle).not.toMatch(/(?:^|;)\s*color\s*:/)
  })

  it('选中底色经 color-mix 18% 透明混合，源码不再拼接 hex alpha（${...}2E）', () => {
    const wrapper = mount(SessionRow, { props: { session: makeSession() } })
    const rowStyle = wrapper.get('.session-row').attributes('style') ?? ''
    expect(rowStyle).toContain(
      `--session-selected: color-mix(in srgb, ${directoryColor(makeSession().directory)} 18%, transparent)`,
    )
    expect(sessionRowSource).not.toMatch(/\$\{directoryColor\([^)]*\)\}2E/)
  })
})

describe('SessionRow hideDirectoryMeta（目录模式：已关联项目展开的子会话行）', () => {
  it('超长紧凑标题只占可收缩标题列，活动时间及两个固定动作列仍保留', () => {
    const wrapper = mount(SessionRow, {
      props: {
        session: makeSession({
          title: '超长会话标题'.repeat(40),
          time: { updated: Date.now() - 90_000 },
        }),
        compact: true,
        hideDirectoryMeta: true,
        busy: true,
      },
    })

    expect(wrapper.get('.session-row__title').classes()).toContain('truncate-single')
    expect(wrapper.get('.session-row__activity')).toBeDefined()
    expect(wrapper.get('.session-row__status')).toBeDefined()
    expect(wrapper.get('[data-testid="session-operation-spinner"]')).toBeDefined()
    expect(wrapper.get('[data-testid="session-menu-trigger"]')).toBeDefined()
    expect(sessionRowSource).toMatch(
      /\.session-row--compact \.session-row__select\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) max-content/,
    )
    expect(sessionRowSource).toMatch(/\.session-row__select\s*\{[\s\S]*?flex:\s*1 1 0/)
    expect(sessionRowSource).toMatch(/\.session-row--compact \.session-row__status\s*\{[\s\S]*?flex:\s*0 0 var\(--pane-row-menu-hit\)/)
    expect(sessionRowSource).toMatch(/\.session-row__menu\s*\{[\s\S]*?flex:\s*0 0 var\(--pane-row-menu-hit\)/)
  })

  it('副标题只留相对时间：无 hash 色点、无目录名前缀', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession({ time: { updated: Date.now() - 90_000 } }), hideDirectoryMeta: true },
    })
    expect(wrapper.find('[data-testid="session-project-dot"]').exists()).toBe(false)
    const subtitle = wrapper.get('.session-row__subtitle')
    expect(subtitle.text()).toMatch(/^\d+ min$/)
    expect(subtitle.text()).not.toContain('·')
    expect(subtitle.text()).not.toContain('foo') // dirBasename 不再出现
  })

  it('默认（非目录模式）保留 hash 点与「目录 · 时间」副标题', () => {
    const wrapper = mount(SessionRow, {
      props: { session: makeSession({ time: { updated: Date.now() - 90_000 } }) },
    })
    expect(wrapper.find('[data-testid="session-project-dot"]').exists()).toBe(true)
    expect(wrapper.get('.session-row__subtitle').text()).toMatch(/^foo · \d+ min$/)
  })
})

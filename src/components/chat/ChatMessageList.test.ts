/**
 * ChatMessageList 组件测试（自 MessageView.test.ts #2 滚动套件迁移，P4）。
 * 本组件为纯展示组件（rows 经 props 传入），滚动行为断言与旧套件逐条对应：
 *  - 手动 fold toggle 锚点补偿（非锁底）/ 锁底跳过 / 代次守卫 / 切会话丢弃；
 *  - fold 自动展开（running 签名变化）锁底跟滚、解锁不打扰；
 *  - 跟底状态机（<80px 锁底 / FAB 回底）与 rev-1 F3 nextTick 复查竞态；
 *  - §3.8 自动分页（<200px 触发 loadMore + prepend 锚定补偿）；
 *  - 空态/恢复/横幅/流式重连/live 区块渲染与事件转发。
 *
 * happy-dom 无布局引擎：滚动几何以 defineProperty mock（见 stubScrollGeometry）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatMessageList, { type MessageRow } from './ChatMessageList.vue'
import { buildRenderBlocks, resetFoldExpansionForTests } from '../../chat/blocks'
import type { RawPart } from '../../chat/blocks'

/**
 * rev-1 F3（确定性竞态窗口）：组件内 nextTick 调用点为新内容 watcher 与 fold
 * 签名的 `.then(guard)`。hold 模式下 guard 冻结，测试注入用户上滚解锁后再释放
 * deferred——带复查的实现放弃滚底，删除复查则必红。默认 auto 直通真实 nextTick。
 */
const nextTickControl = vi.hoisted(() => ({
  mode: 'auto' as 'auto' | 'hold',
  deferred: null as null | { promise: Promise<void>; resolve: () => void },
}))

vi.mock('vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue')>()
  return {
    ...actual,
    nextTick: (() => {
      if (nextTickControl.mode === 'hold') {
        let resolve!: () => void
        const promise = new Promise<void>((r) => {
          resolve = r
        })
        nextTickControl.deferred = { promise, resolve }
        return promise
      }
      return actual.nextTick()
    }) as typeof actual.nextTick,
  }
})

/** 给滚动容器贴上可写的 mock 几何（原位覆盖原型 getter/setter）。 */
function stubScrollGeometry(
  el: HTMLElement,
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
): void {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
}

function toolRun(id: string, tool: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: 'tool', tool, state: { status: 'success' }, ...extra }
}

/** 文本行 fixture（默认 assistant 全宽行）。 */
function textRow(id: string, text: string, role = 'assistant'): MessageRow {
  return {
    key: id,
    id,
    role,
    time: '3 分钟前',
    clock: null,
    agent: null,
    model: null,
    providerID: null,
    tokens: null,
    blocks: buildRenderBlocks(
      [{ id: `${id}-p0`, type: 'text', text } as RawPart],
      { messageId: id },
    ),
    expandRefs: [],
  }
}

/** 含连续 ≥2 工具卡的行（折叠为 FoldBlock，渲染 tool-fold-bar）。 */
function foldRow(id: string, status: 'success' | 'running' = 'success'): MessageRow {
  const parts = [
    toolRun('p0', 'read', { state: { status, input: { path: '/a' } } }),
    toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'ls' } } }),
  ] as RawPart[]
  return {
    key: id,
    id,
    role: 'assistant',
    time: '3 分钟前',
    clock: null,
    agent: null,
    model: null,
    providerID: null,
    tokens: null,
    blocks: buildRenderBlocks(parts, { messageId: id }),
    expandRefs: [],
  }
}

function mountList(props: Record<string, unknown> = {}) {
  return mount(ChatMessageList, {
    props: {
      rows: [textRow('m1', '你好，世界')],
      sessionId: 'sess-abcdef123456',
      directory: '/p/alpha',
      mode: 'v2',
      selectedWireVersion: 2,
      tokenStreaming: false,
      hasMore: false,
      loadingMore: false,
      refreshing: false,
      recovering: false,
      bannerRecoveryError: null,
      bannerError: null,
      streamReconnecting: false,
      showLive: false,
      liveText: '',
      liveDone: false,
      liveTruncated: false,
      ...props,
    },
  })
}

beforeEach(() => {
  resetFoldExpansionForTests()
  nextTickControl.mode = 'auto'
  nextTickControl.deferred = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ChatMessageList #2：滚动锚定（自 MessageView 迁移）', () => {
  it('手动 fold toggle 在非锁底状态补偿锚点位移', async () => {
    const wrapper = mountList({ rows: [foldRow('anchor-fold')] })
    await flushPromises()
    const scroll = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(scroll, 2000, 500, 1000)
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()

    const anchor = wrapper.get('[data-testid="tool-fold-bar"]').element.parentElement as HTMLElement
    let top = 400
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect)
    const rafs: Array<FrameRequestCallback> = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafs.push(cb)
      return rafs.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 300
    await flushPromises()
    rafs.shift()!(0)
    rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(900)

    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 360
    await flushPromises()
    rafs.shift()!(0)
    rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(960)
    wrapper.unmount()
  })

  it('锁底 toggle 跳过补偿；连续 toggle 只应用最新代次；切会话清除挂起回调', async () => {
    const wrapper = mountList({ rows: [foldRow('anchor-fold')] })
    await flushPromises()
    const scroll = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(scroll, 2000, 500, 1500)
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()
    const anchor = wrapper.get('[data-testid="tool-fold-bar"]').element.parentElement as HTMLElement
    let top = 400
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect)
    const rafs: Array<FrameRequestCallback> = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafs.push(cb)
      return rafs.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    // 锁底：toggle 不走锚点补偿（由跟底机制负责）。
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 250
    await flushPromises()
    expect(rafs).toHaveLength(0)
    expect(scroll.scrollTop).toBe(2000)

    // 解锁后连续两次 toggle：仅最新代次生效。
    scroll.scrollTop = 1000
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 350
    await flushPromises()
    while (rafs.length > 0) rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(1100)

    // 在途补偿（不排空 rafs）遇切会话：代次 bump + 取消挂起回调，迟到回调丢弃；
    // 且切会话强制跳底（会话切换应停在最新位置，见下方专项测试）。
    top = 300
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    await flushPromises()
    expect(rafs.length).toBeGreaterThan(0)
    top = 250 // Δ=-50：若代次校验失效，drain 时写入 scrollTop-50
    await wrapper.setProps({ sessionId: 'sess-reset' })
    await flushPromises()
    while (rafs.length > 0) rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(2000) // 跳底后迟到回调不得拉离底部
    wrapper.unmount()
  })

  it('fold 自动展开（running 签名变化）仅在锁底状态跟滚，解锁后不打扰', async () => {
    const wrapper = mountList({ rows: [foldRow('running-fold')] })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 1500)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()

    // 锁底：fold 内出现 running part → 签名变化 → 自动滚底。
    await wrapper.setProps({ rows: [foldRow('running-fold', 'running')] })
    await flushPromises()
    expect(el.scrollTop).toBe(2000)

    // 解锁：签名再变（回 success）不打扰。
    el.scrollTop = 1000
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await wrapper.setProps({ rows: [foldRow('running-fold')] })
    await flushPromises()
    expect(el.scrollTop).toBe(1000)
    wrapper.unmount()
  })

  it('跟底状态机：距底 <80px 锁底；滚到中部解锁且悬浮「回到底部」；点击即回底并重新锁底', async () => {
    const wrapper = mountList()
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 1500) // 距底 0 → 锁底（默认 true）
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)

    el.scrollTop = 1000 // 中部：距底 500 ≥ 80 → 解锁
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)

    await wrapper.get('[data-testid="message-jump"]').trigger('click')
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('锁底时新行落地自动滚底；解锁（上翻）后新行不打扰；回底后恢复跟底', async () => {
    const wrapper = mountList({ rows: [] })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 1500, 500, 0)

    // 初始列表落地（rows 0→1）→ 自动置底。
    await wrapper.setProps({ rows: [textRow('m1', '你好，世界')] })
    await flushPromises()
    expect(el.scrollTop).toBe(1500)

    // 锁底：新行 push → 滚到新底。
    await wrapper.setProps({ rows: [textRow('m1', '你好，世界'), textRow('m2', '第二条')] })
    await flushPromises()
    expect(el.scrollTop).toBe(1500)

    // 上翻解锁 → 新行不打扰。
    el.scrollTop = 500
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
    await wrapper.setProps({
      rows: [textRow('m1', '你好，世界'), textRow('m2', '第二条'), textRow('m3', '第三条')],
    })
    await flushPromises()
    expect(el.scrollTop).toBe(500)

    // 回底 → 锁底恢复，后续新行继续跟底。
    await wrapper.get('[data-testid="message-jump"]').trigger('click')
    await flushPromises()
    expect(el.scrollTop).toBe(1500)
    await wrapper.setProps({
      rows: [
        textRow('m1', '你好，世界'),
        textRow('m2', '第二条'),
        textRow('m3', '第三条'),
        textRow('m4', '第四条'),
      ],
    })
    await flushPromises()
    expect(el.scrollTop).toBe(1500)
    wrapper.unmount()
  })

  it('rev-1 F3 竞态防御：锁底组新内容滚到新底；解锁组停留原位（nextTick 回调复查 atBottom）', async () => {
    // —— 锁底组：hold nextTick，新行到达后释放 → 复查 atBottom=true → 滚底。
    nextTickControl.mode = 'hold'
    const locked = mountList({ rows: [] })
    await flushPromises()
    const lockedEl = locked.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(lockedEl, 2000, 500, 1500)
    lockedEl.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await locked.setProps({ rows: [textRow('m1', 'A')] })
    await flushPromises()
    expect(nextTickControl.deferred).not.toBeNull()
    nextTickControl.deferred!.resolve()
    await flushPromises()
    nextTickControl.mode = 'auto'
    expect(lockedEl.scrollTop).toBe(2000)
    locked.unmount()

    // —— 解锁组：hold 期间用户上滚解锁，释放后复查 atBottom=false → 放弃滚底。
    nextTickControl.mode = 'hold'
    const unlocked = mountList({ rows: [] })
    await flushPromises()
    const unlockedEl = unlocked.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(unlockedEl, 2000, 500, 1500)
    unlockedEl.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await unlocked.setProps({ rows: [textRow('m1', 'A')] })
    await flushPromises()
    expect(nextTickControl.deferred).not.toBeNull()
    // 冻结期注入用户上滚（距底 900 ≥ 80 → 解锁）。
    unlockedEl.scrollTop = 600
    unlockedEl.dispatchEvent(new Event('scroll'))
    await flushPromises()
    nextTickControl.deferred!.resolve()
    await flushPromises()
    nextTickControl.mode = 'auto'
    expect(unlockedEl.scrollTop).toBe(600) // 复查放弃滚底：停留用户位置
    unlocked.unmount()
  })

  it('切会话后新会话消息落地强制跳底（不依赖锁底状态）；与「加载更早」前插补偿互不干扰', async () => {
    const wrapper = mountList({ rows: [textRow('a1', '旧会话消息')], hasMore: true })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    // 用户在旧会话上滚到中部（解锁，跳底 FAB 出现）。
    stubScrollGeometry(el, 2000, 500, 600)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)

    // 切会话（sessionId 变化）且新会话消息落地 → 强制跳底 + 重新锁底。
    await wrapper.setProps({
      sessionId: 'sess-newsession1',
      rows: [textRow('b1', '新会话一'), textRow('b2', '新会话二')],
    })
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)

    // 跳底后的「加载更早」prepend 仍走差值锚定（不跳位、不误触发会话跳底）。
    stubScrollGeometry(el, 2000, 500, 50)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.emitted('loadMore')).toHaveLength(1)
    stubScrollGeometry(el, 2600, 500, 50)
    await wrapper.setProps({
      rows: [textRow('b0', '更早'), textRow('b1', '新会话一'), textRow('b2', '新会话二')],
    })
    await flushPromises()
    expect(el.scrollTop).toBe(650)
    wrapper.unmount()
  })

  it('切会话后加载中（rows 清空）不提前跳底，落地非空才跳', async () => {
    const wrapper = mountList({ rows: [textRow('a1', '旧会话消息')] })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 600)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()

    // 切会话：旧消息被清空（加载中）——保持原位，不提前跳。
    await wrapper.setProps({ sessionId: 'sess-empty', rows: [] })
    await flushPromises()
    expect(el.scrollTop).toBe(600)

    // 新会话消息落地 → 跳底。
    stubScrollGeometry(el, 1800, 500, 600)
    await wrapper.setProps({ rows: [textRow('c1', '新消息')] })
    await flushPromises()
    expect(el.scrollTop).toBe(1800)
    wrapper.unmount()
  })

  it('重挂载（会话切换经 ChatView initialLoading v-if 卸载重建）时 rows 已就位：挂载即跳底', async () => {
    // hold nextTick：挂载期 onMounted 的跳底延迟到几何 stub 就绪后释放。
    nextTickControl.mode = 'hold'
    const wrapper = mountList({ rows: [textRow('m1', '你好，世界'), textRow('m2', '第二条')] })
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 0)
    expect(nextTickControl.deferred).not.toBeNull()
    nextTickControl.deferred!.resolve()
    await flushPromises()
    nextTickControl.mode = 'auto'
    expect(el.scrollTop).toBe(2000)
    wrapper.unmount()
  })
})

describe('ChatMessageList §3.8：自动分页与 prepend 锚定', () => {
  it('scrollTop <200 且 hasMore 触发 loadMore；守卫态不触发', async () => {
    // 触发：hasMore 且接近顶部。
    const wrapper = mountList({ hasMore: true })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 150)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.emitted('loadMore')).toHaveLength(1)
    wrapper.unmount()

    // 守卫：无 hasMore / loadingMore / refreshing / recovering / 距顶 ≥200。
    for (const props of [
      { hasMore: false },
      { hasMore: true, loadingMore: true },
      { hasMore: true, refreshing: true },
      { hasMore: true, recovering: true },
    ]) {
      const w = mountList(props)
      await flushPromises()
      const el2 = w.get('[data-testid="message-scroll"]').element as HTMLElement
      stubScrollGeometry(el2, 2000, 500, 150)
      el2.dispatchEvent(new Event('scroll'))
      await flushPromises()
      expect(w.emitted('loadMore')).toBeUndefined()
      w.unmount()
    }

    const far = mountList({ hasMore: true })
    await flushPromises()
    const farEl = far.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(farEl, 2000, 500, 250)
    farEl.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(far.emitted('loadMore')).toBeUndefined()
    far.unmount()
  })

  it('prepend 落地后 scrollTop += scrollHeight 差值（不跳位）', async () => {
    const wrapper = mountList({ hasMore: true })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 50)
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.emitted('loadMore')).toHaveLength(1)

    // 更早消息 prepend（行数 1→3），内容增高 600：scrollTop 补偿 50+600=650。
    stubScrollGeometry(el, 2600, 500, 50)
    await wrapper.setProps({
      rows: [textRow('m0a', '更早一'), textRow('m0b', '更早二'), textRow('m1', '你好，世界')],
    })
    await flushPromises()
    expect(el.scrollTop).toBe(650)
    wrapper.unmount()
  })
})

describe('ChatMessageList 渲染态与事件转发', () => {
  it('空态 / 恢复指示 / 双横幅 / 流式重连 / live 区块', async () => {
    const empty = mountList({ rows: [] })
    await flushPromises()
    expect(empty.get('[data-testid="message-empty"]').text()).toBe('暂无消息')
    empty.unmount()

    const recovering = mountList({ recovering: true })
    await flushPromises()
    expect(recovering.get('[data-testid="message-recovering"]').text()).toContain('重连恢复中')
    await recovering.get('[data-testid="message-force-retry"]').trigger('click')
    expect(recovering.emitted('retryRecovery')).toHaveLength(1)
    recovering.unmount()

    const banners = mountList({
      bannerRecoveryError: '恢复失败：冷启动重试也失败',
      bannerError: '刷新失败：网络错误',
    })
    await flushPromises()
    expect(banners.get('[data-testid="message-recovery-error"]').text()).toContain('恢复失败')
    expect(banners.get('[data-testid="message-banner-error"]').text()).toContain('刷新失败')
    await banners.get('[data-testid="message-recovery-retry"]').trigger('click')
    await banners.get('[data-testid="message-banner-retry"]').trigger('click')
    expect(banners.emitted('retryRecovery')).toHaveLength(1)
    expect(banners.emitted('retryRefresh')).toHaveLength(1)
    banners.unmount()

    const streaming = mountList({
      streamReconnecting: true,
      showLive: true,
      liveText: '半截输出',
      liveTruncated: true,
      loadingMore: true,
    })
    await flushPromises()
    expect(streaming.get('[data-testid="message-stream-reconnect"]').text()).toContain('重连中')
    expect(streaming.get('[data-testid="message-live-hint"]').text()).toContain('生成中')
    expect(streaming.text()).toContain('半截输出')
    expect(streaming.get('[data-testid="message-live-truncated"]').text()).toContain('已截断')
    expect(streaming.get('[data-testid="message-loading-more"]').text()).toContain('加载更早消息')
    streaming.unmount()
  })
})

/* =========================================================================
 * 需求①：卡片级展开（FrameworkNoticeCard 模式）——消息级「展开完整内容」
 * 机制已移除；长 text part（>200 字）与 reasoning 思考卡默认折叠，点击
 * 卡片级 toggle 展开/收起（纯本地折叠，零网络请求）。展开态由本组件级
 * Record 持有（key = blocks.ts cardKey），会话切换清空。
 * ======================================================================= */
describe('ChatMessageList 需求①：卡片级展开', () => {
  const LONG_TEXT = '长'.repeat(260)
  const LONG_THINK = '思'.repeat(200)

  /** reasoning part 行（正文 + 一个思考 part）。 */
  function reasoningRow(id: string, think: string = LONG_THINK): MessageRow {
    const parts = [
      { id: `${id}-p0`, type: 'text', text: '正文' } as RawPart,
      { id: `${id}-r0`, type: 'reasoning', text: think } as RawPart,
    ]
    return {
      key: id,
      id,
      role: 'assistant',
      time: '3 分钟前',
      clock: null,
      agent: null,
      model: null,
      providerID: null,
      tokens: null,
      blocks: buildRenderBlocks(parts, { messageId: id }),
      expandRefs: [],
    }
  }

  it('长 text 默认折叠：200 字摘要 + toggle；点击展开全文、再点收起（零网络）', async () => {
    const wrapper = mountList({ rows: [textRow('m-long', LONG_TEXT)] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    // 默认折叠：summarize 200 + 省略号；无消息级「展开完整内容」按钮。
    expect(item.get('[data-testid="message-text"]').text()).toHaveLength(201)
    expect(item.get('[data-testid="message-text"]').text().endsWith('…')).toBe(true)
    expect(item.get('[data-testid="message-text-toggle"]').text()).toBe('展开全文')
    expect(item.find('[data-testid="message-expand"]').exists()).toBe(false)
    // 展开：全文可见（fixture 无预计算 html → 纯文本全文分支）。
    await item.get('[data-testid="message-text-toggle"]').trigger('click')
    expect(item.get('[data-testid="message-text"]').text()).toBe(LONG_TEXT)
    expect(item.get('[data-testid="message-text-toggle"]').text()).toBe('收起')
    // 收起：回到摘要。
    await item.get('[data-testid="message-text-toggle"]').trigger('click')
    expect(item.get('[data-testid="message-text"]').text()).toHaveLength(201)
    wrapper.unmount()
  })

  it('user 长文本对称折叠/展开（UserMessageRow 同一卡片级机制）', async () => {
    const wrapper = mountList({ rows: [textRow('u-long', LONG_TEXT, 'user')] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    expect(item.get('[data-testid="message-text"]').text()).toHaveLength(201)
    await item.get('[data-testid="message-text-toggle"]').trigger('click')
    expect(item.get('[data-testid="message-text"]').text()).toBe(LONG_TEXT)
    wrapper.unmount()
  })

  it('思考卡（reasoning >120 字）卡片级折叠/展开：点击卡片 toggle 全文，零 ExpandCard', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-think')] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    // 默认折叠：摘要行 120 字 + …（bodyLines 路径），无 thinking-full。
    const card = item.get('[data-testid="part-card"]')
    expect(item.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(item.get('[data-testid="part-card-line"]').text()).toHaveLength(121)
    expect(item.get('[data-testid="part-card-line"]').text().endsWith('…')).toBe(true)
    // 点击卡片 → 展开全文 + 副标题切换「点击收起」。
    await card.trigger('click')
    expect(item.get('[data-testid="thinking-full"]').text()).toBe(LONG_THINK)
    expect(item.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(item.get('[data-testid="tool-card-subtitle"]').text()).toBe('点击收起')
    // 再点 → 折叠复位（纯本地折叠，全程序零 expand 网络请求——无 ExpandCard 渲染）。
    await card.trigger('click')
    expect(item.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(item.get('[data-testid="tool-card-subtitle"]').text()).toBe('点击展开')
    wrapper.unmount()
  })

  it('短思考（≤120 字）不可展开：无点击语义，正文摘要直显', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-short', '短思考')] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    await item.get('[data-testid="part-card"]').trigger('click')
    expect(item.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(item.get('[data-testid="part-card-line"]').text()).toBe('短思考')
    // 不可展开：无 toggle 副标题（空 subtitle 不渲染节点）。
    expect(item.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('展开态列表级持有：rows 同 cardKey 重建（权威刷新）仍保持展开', async () => {
    const wrapper = mountList({ rows: [textRow('m-hold', LONG_TEXT)] })
    await flushPromises()
    await wrapper.get('[data-testid="message-text-toggle"]').trigger('click')
    // 权威刷新：rows prop 整体替换（同 id → 同 cardKey）→ 展开态不丢。
    await wrapper.setProps({ rows: [textRow('m-hold', LONG_TEXT)] })
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe(LONG_TEXT)
    wrapper.unmount()
  })

  it('会话切换清空展开态：sessionId prop 变化 → 回到折叠摘要', async () => {
    const wrapper = mountList({ rows: [textRow('m-sess', LONG_TEXT)] })
    await flushPromises()
    await wrapper.get('[data-testid="message-text-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe(LONG_TEXT)
    await wrapper.setProps({ sessionId: 'sess-other789012' })
    expect(wrapper.get('[data-testid="message-text"]').text()).toHaveLength(201)
    wrapper.unmount()
  })
})

/**
 * ChatMessageList 组件测试（自 MessageView.test.ts #2 滚动套件迁移，P4）。
 * 本组件为纯展示组件（rows 经 props 传入），滚动行为断言与旧套件逐条对应：
 *  - 跟底状态机（<80px 锁底 / FAB 回底）与 rev-1 F3 nextTick 复查竞态；
 *  - §3.8 自动分页（<200px 触发 loadMore + prepend 锚定补偿）；
 *  - 空态/恢复/横幅/流式重连/live 区块渲染与事件转发。
 *
 * happy-dom 无布局引擎：滚动几何以 defineProperty mock（见 stubScrollGeometry）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - Vitest supplies node built-ins at runtime; app tsconfig omits node types.
import { readFile } from 'node:fs/promises'
import ChatMessageList, { type MessageRow } from './ChatMessageList.vue'
import UserMessageRow from './UserMessageRow.vue'
import { buildRenderBlocks } from '../../chat/blocks'
import type { RawPart } from '../../chat/blocks'

/**
 * rev-1 F3（确定性竞态窗口）：组件内 nextTick 调用点为新内容 watcher 与展开态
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

function mountList(props: Record<string, unknown> = {}) {
  return mount(ChatMessageList, {
    props: {
      rows: [textRow('m1', '你好，世界')],
      sessionId: 'sess-abcdef123456',
      directory: '/p/alpha',
      mode: 'v4',
      selectedWireVersion: 4,
      tokenStreaming: false,
      hasMore: false,
      loadingMore: false,
      refreshing: false,
      recovering: false,
      bannerRecoveryError: null,
      bannerError: null,
      streamReconnecting: false,
      replayDegraded: false,
      showLive: false,
      liveText: '',
      liveDone: false,
      liveTruncated: false,
      ...props,
    },
  })
}

beforeEach(() => {
  nextTickControl.mode = 'auto'
  nextTickControl.deferred = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ChatMessageList #2：滚动锚定（自 MessageView 迁移）', () => {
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
    // 图标 32×32；外框 64×64 圆角等边矩形（.chat-list__fab CSS 契约另有源码断言）。
    expect(wrapper.get('[data-testid="message-jump"] svg').attributes('width')).toBe('32')
    expect(wrapper.get('[data-testid="message-jump"] svg').attributes('height')).toBe('32')

    await wrapper.get('[data-testid="message-jump"]').trigger('click')
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('跳底 FAB 视觉契约：64×64 圆角等边矩形、水平居中、底部偏上；仅移动中出现，停止 1s 后渐隐', async () => {
    const source = await readFile('src/components/chat/ChatMessageList.vue', 'utf8')
    // 64×64 等边 + 大圆角（r-xl 16px 量级）。
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?width:\s*64px/)
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?height:\s*64px/)
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?border-radius:\s*var\(--r-xl\)/)
    // 水平居中 + 底部偏上（较原 bottom:--sp-3 上移）。
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?align-self:\s*center/)
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?bottom:\s*calc\(var\(--sp-4\)\s*\*\s*3\)/)
    // 显隐由 is-scrolling + 1s 渐隐类驱动（opacity 过渡），而非 showJumpToBottom 的硬 v-if。
    expect(source).toMatch(/\.chat-list__fab\s*\{[\s\S]*?transition:\s*opacity/)
  })

  it('跳底 FAB 仅滚动期间出现：停止滚动 1s 后渐隐（fake timers）；点击回底', async () => {
    vi.useFakeTimers()
    const wrapper = mountList({ rows: [textRow('m1', 'a')] })
    await flushPromises() // 先让 onMounted 强制跳底完成，避免其回调回写 atBottom。
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 1000) // 中部 → 解锁可见
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    const fab = wrapper.get('[data-testid="message-jump"]')
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
    expect(fab.classes()).toContain('is-live')

    // 停止 800ms（旧滚动条阈值）→ FAB 仍完全可见（独立 1s 阈值）。
    await vi.advanceTimersByTimeAsync(800)
    expect(wrapper.get('[data-testid="message-jump"]').classes()).toContain('is-live')

    // 停止满 1s → 渐隐开始（is-live 移除，opacity 过渡），300ms 后元素移除。
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-jump"]').classes()).not.toContain('is-live')
    await vi.advanceTimersByTimeAsync(300)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)

    // 重新滚动 → 再现；点击 → 回底并立即隐藏。
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await wrapper.get('[data-testid="message-jump"]').trigger('click')
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    vi.useRealTimers()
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

describe('ChatMessageList：live 流守卫与 forceScrollToBottom（发送后置底契约）', () => {
  it('解锁（上翻浏览历史）后 liveText 增长 / rows 增长均不改动 scrollTop', async () => {
    const wrapper = mountList({ showLive: true })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 600) // 距底 900 ≥ 80 → 解锁
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)

    // liveText 流式增长（watch 依赖含 liveText，与 rows 同一 atBottom 守卫）。
    await wrapper.setProps({ liveText: '流式半截输出' })
    await flushPromises()
    expect(el.scrollTop).toBe(600)

    // rows 增长同样不打扰浏览。
    await wrapper.setProps({ rows: [textRow('m1', '你好，世界'), textRow('m2', '新行')] })
    await flushPromises()
    expect(el.scrollTop).toBe(600)
    wrapper.unmount()
  })

  it('锁底时 liveText 增长 → 下一帧滚到底', async () => {
    const wrapper = mountList({ showLive: true })
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 1500) // 距底 0 → 锁底
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await wrapper.setProps({ liveText: '第一段流式' })
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    wrapper.unmount()
  })

  it('forceScrollToBottom()：解锁状态下调用 → 恢复锁底并滚到底（defineExpose 契约）', async () => {
    const wrapper = mountList()
    await flushPromises()
    const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 600) // 距底 900 → 解锁
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)

    const vm = wrapper.vm as unknown as { forceScrollToBottom?: () => void }
    expect(typeof vm.forceScrollToBottom).toBe('function')
    vm.forceScrollToBottom!()
    await flushPromises()
    // 置底完成 + atBottom 恢复 true（跳底 FAB 消失）。
    expect(el.scrollTop).toBe(2000)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)

    // 锁底已恢复：后续新行继续跟底。
    stubScrollGeometry(el, 2600, 500, 2000)
    await wrapper.setProps({ rows: [textRow('m1', '你好，世界'), textRow('m2', '新行')] })
    await flushPromises()
    expect(el.scrollTop).toBe(2600)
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
    // R6.1：recovering 是 warning 语义，不误挂 banner-error；按钮挂 btn-mini
    expect(recovering.get('[data-testid="message-recovering"]').classes()).not.toContain('banner-error')
    expect(recovering.get('[data-testid="message-force-retry"]').classes()).toContain('btn-mini')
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
    // R6.1：两个错误横幅均挂 banner-error，retry 按钮均挂 btn-mini
    expect(banners.get('[data-testid="message-recovery-error"]').classes()).toContain('banner-error')
    expect(banners.get('[data-testid="message-banner-error"]').classes()).toContain('banner-error')
    expect(banners.get('[data-testid="message-recovery-retry"]').classes()).toContain('btn-mini')
    expect(banners.get('[data-testid="message-banner-retry"]').classes()).toContain('btn-mini')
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

describe('聊天列宽度与溢出约束', () => {
  it('填满 chat-view 并保留少量正文内边距，且不会建立横向滚动', async () => {
    const source = await readFile('src/components/chat/ChatMessageList.vue', 'utf8')
    expect(source).toMatch(/\.chat-list\s*\{[\s\S]*?width:\s*100%/)
    expect(source).toMatch(/\.chat-list\s*\{[\s\S]*?min-width:\s*0/)
    expect(source).toMatch(/\.chat-list\s*\{[\s\S]*?overflow-x:\s*hidden/)
    expect(source).toMatch(/\.chat-list\s*\{[\s\S]*?scrollbar-gutter:\s*stable/)
    expect(source).toMatch(/\.chat-list\.is-scrolling::?-webkit-scrollbar-thumb/)
    expect(source).toMatch(/\.chat-list\s*\{[\s\S]*?padding:\s*var\(--sp-3\)\s+var\(--chat-inline-gutter\)\s+var\(--sp-4\)/)
  })

  it('WebKit 滚动条默认透明，仅在滚动期间着色', async () => {
    const source = await readFile('src/components/chat/ChatMessageList.vue', 'utf8')
    expect(source).toMatch(/\.chat-list::?-webkit-scrollbar-thumb\s*\{[\s\S]*?background-color:\s*transparent/)
    expect(source).toMatch(/\.chat-list\.is-scrolling::?-webkit-scrollbar-thumb\s*\{[\s\S]*?background-color:\s*color-mix/)
  })

  it('基础块不设标准 scrollbar 属性（Chromium 121+ 会因此忽略 ::-webkit-scrollbar 导致常驻）；Firefox 细滚动条仅作 @supports 降级', async () => {
    const source = await readFile('src/components/chat/ChatMessageList.vue', 'utf8')
    const baseBlock = source.match(/\.chat-list\s*\{[\s\S]*?\}/)![0]
    expect(baseBlock).not.toMatch(/scrollbar-width|scrollbar-color/)
    expect(source).toMatch(
      /@supports not selector\(::-webkit-scrollbar\)\s*\{[\s\S]*?scrollbar-width:\s*thin/,
    )
  })

  it('滚动时显示细滚动条，停止 800ms 后收起', async () => {
    vi.useFakeTimers()
    const wrapper = mountList()
    const list = wrapper.get('[data-testid="message-scroll"]')
    await list.trigger('scroll')
    expect(list.classes()).toContain('is-scrolling')
    await vi.advanceTimersByTimeAsync(800)
    expect(list.classes()).not.toContain('is-scrolling')
    wrapper.unmount()
  })
})

/* =========================================================================
 * 需求①：卡片级展开（FrameworkNoticeCard 模式）——消息级全文展开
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

  it('长 assistant text 默认完整展示，且不再提供展开全文按钮', async () => {
    const wrapper = mountList({ rows: [textRow('m-long', LONG_TEXT)] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    expect(item.get('[data-testid="message-text"]').text()).toBe(LONG_TEXT)
    expect(item.find('[data-testid="message-text-toggle"]').exists()).toBe(false)
    expect(item.find('[data-testid="message-expand"]').exists()).toBe(false)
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

  it('思考卡（reasoning >50 字）卡片级折叠/展开：点击卡片 toggle 全文，零 ExpandCard', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-think')] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    // 默认折叠：副标题显示首行 50 字 + …，无 thinking-full。
    const card = item.get('[data-testid="part-card"]')
    expect(item.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(item.get('[data-testid="tool-card-subtitle"]').text()).toHaveLength(51)
    expect(item.get('[data-testid="tool-card-subtitle"]').text().endsWith('…')).toBe(true)
    // 点击卡片 → 展开全文；chevron 是唯一提示。
    await card.trigger('click')
    expect(item.get('[data-testid="thinking-full"]').text()).toBe(LONG_THINK)
    expect(item.find('[data-testid="part-card-line"]').exists()).toBe(false)
    expect(item.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    // 再点 → 折叠复位（纯本地折叠，全程序零 expand 网络请求——无 ExpandCard 渲染）。
    await card.trigger('click')
    expect(item.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(item.get('[data-testid="tool-card-subtitle"]').text()).toHaveLength(51)
    wrapper.unmount()
  })

  it('短思考显示为副标题，仍可展开标题查看全文', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-short', '短思考')] })
    await flushPromises()
    const item = wrapper.get('[data-testid="message-item"]')
    expect(item.get('[data-testid="tool-card-subtitle"]').text()).toBe('短思考')
    await item.get('[data-testid="part-card"]').trigger('click')
    expect(item.get('[data-testid="thinking-full"]').text()).toBe('短思考')
    expect(item.get('[data-testid="part-card"]').classes()).toContain('tool-card--expanded')
    // 展开态不重复渲染副标题。
    expect(item.find('[data-testid="tool-card-subtitle"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('展开态列表级持有：rows 同 cardKey 重建（权威刷新）仍保持展开', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-hold')] })
    await flushPromises()
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    // 权威刷新：rows prop 整体替换（同 id → 同 cardKey）→ 展开态不丢。
    await wrapper.setProps({ rows: [reasoningRow('m-hold')] })
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe(LONG_THINK)
    wrapper.unmount()
  })

  it('会话切换清空展开态：sessionId prop 变化 → 回到思考摘要', async () => {
    const wrapper = mountList({ rows: [reasoningRow('m-sess')] })
    await flushPromises()
    await wrapper.get('[data-testid="part-card"]').trigger('click')
    expect(wrapper.get('[data-testid="thinking-full"]').text()).toBe(LONG_THINK)
    await wrapper.setProps({ sessionId: 'sess-other789012' })
    expect(wrapper.find('[data-testid="thinking-full"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toHaveLength(51)
    wrapper.unmount()
  })
})

describe('ChatMessageList F-021（sseReplay 降级提示）', () => {
  it('replayDegraded 且流式中 → 常显弱化提示；非流式不显示', () => {
    const streaming = mountList({ replayDegraded: true, tokenStreaming: true })
    expect(streaming.get('[data-testid="message-replay-degraded"]').text()).toContain('不支持流式断点续传')
    const idle = mountList({ replayDegraded: true, tokenStreaming: false })
    expect(idle.find('[data-testid="message-replay-degraded"]').exists()).toBe(false)
  })
})

describe('T10（ux-batch-d #13）：revert/fork 事件转发', () => {
  it('user 行渲染撤回/分支钮；assistant 行无泄漏', () => {
    const w = mountList({
      rows: [textRow('u1', '用户输入', 'user'), textRow('a1', '回复')],
    })
    expect(w.find('[data-testid="message-revert-btn"]').exists()).toBe(true)
    expect(w.find('[data-testid="message-fork-btn"]').exists()).toBe(true)
    const assistantRoot = w.findAll('[data-testid="message-item"]')[1]
    expect(assistantRoot.attributes('can-fork')).toBeUndefined()
    expect(assistantRoot.attributes('actions-disabled')).toBeUndefined()
    w.unmount()
  })

  it('UserMessageRow revert/fork → 同名转发（messageID 原样）', async () => {
    const w = mountList({ rows: [textRow('u1', '用户输入', 'user')] })
    await w.get('[data-testid="message-revert-btn"]').trigger('click')
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    expect(w.emitted('revert')).toEqual([['u1']])
    expect(w.emitted('fork')).toEqual([['u1']])
    w.unmount()
  })

  it('actionsDisabled/canFork 透传到 user 行', () => {
    const w = mountList({
      rows: [textRow('u1', '用户输入', 'user')],
      actionsDisabled: true,
      canFork: false,
    })
    const userRow = w.findComponent(UserMessageRow)
    expect(userRow.props('disabled')).toBe(true)
    expect(userRow.props('canFork')).toBe(false)
    expect(w.find('[data-testid="message-fork-btn"]').exists()).toBe(false)
    w.unmount()
  })
})

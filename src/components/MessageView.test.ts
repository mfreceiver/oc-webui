/**
 * MessageView 组件测试：mock @/api/endpoints（组件内部创建 useMessages）。
 * 覆盖：骨架渲染（文本/placeholder 混合/长文本截断 ~200 字）、placeholder 展开
 * （点击→full 文本、失败→独立错误+重试成功）、加载更早（前插+游标尽隐藏）、
 * loading/empty/error 态（含重试）、directory 透传、back 预留 emit。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MessageView from './MessageView.vue'
import { getMessageFull, getMessages } from '../api/endpoints'
import type { MessageSkeleton, Page } from '../api/protocol'

vi.mock('../api/endpoints', () => ({
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
}))

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString()
}

/** 文本消息骨架（单个 text part）。 */
function textMsg(id: string, text: string, role = 'user'): MessageSkeleton {
  return {
    info: { id, role, time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
    parts: [{ id: `${id}-p0`, type: 'text', text }],
  }
}

/** 无 renderable 内容的消息骨架：sidecar 追加 thin_placeholder_* part（skeleton.py:448-452）。 */
function placeholderMsg(id: string, role = 'assistant'): MessageSkeleton {
  return {
    info: { id, role, time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
    parts: [
      {
        id: `thin_placeholder_${id}`,
        messageID: id,
        type: 'text',
        text: '…',
        hasFull: true,
        omitted: ['parts'],
      },
    ],
  }
}

function pageOf(items: MessageSkeleton[], nextCursor: string | null = null): Page<MessageSkeleton> {
  return { items, nextCursor, complete: nextCursor === null }
}

function mountView(props: { sessionId?: string; directory?: string } = {}) {
  return mount(MessageView, {
    props: {
      sessionId: props.sessionId ?? 'sess-abcdef123456',
      directory: props.directory ?? '/work', // F2：必填非空
    },
  })
}

beforeEach(() => {
  vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '你好，世界')]))
  vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('MessageView', () => {
  it('renders mixed skeletons: text summary, role/time header, placeholder row, session id shorthand', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([textMsg('m1', '你好，世界'), placeholderMsg('m2')]))
    const wrapper = mountView()
    await flushPromises()
    // 头部：会话 id 缩略（前 12 位）
    expect(wrapper.get('[data-testid="message-sid"]').text()).toContain('sess-abcdef1')
    expect(wrapper.get('[data-testid="message-sid"]').attributes('title')).toBe(
      'sess-abcdef123456',
    )
    const items = wrapper.findAll('[data-testid="message-item"]')
    expect(items).toHaveLength(2)
    // 文本消息：role + 相对时间 + 文本摘要
    expect(items[0]!.get('[data-testid="message-role"]').text()).toBe('user')
    expect(items[0]!.get('[data-testid="message-time"]').text()).toBe('3 分钟前')
    expect(items[0]!.get('[data-testid="message-text"]').text()).toBe('你好，世界')
    // placeholder 消息：占位行 + 加载全文按钮（R4：正常态非错误）
    expect(items[1]!.get('[data-testid="message-placeholder"]').text()).toContain('[未展开消息]')
    expect(items[1]!.get('[data-testid="message-expand"]').text()).toBe('加载全文')
    expect(wrapper.find('[data-testid="message-expand-error"]').exists()).toBe(false)
  })

  it('truncates skeleton text summaries to ~200 chars', async () => {
    const long = 'A'.repeat(250) + 'TAIL'
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', long)]))
    const wrapper = mountView()
    await flushPromises()
    const text = wrapper.get('[data-testid="message-text"]').text()
    expect(text).toHaveLength(201) // 200 + 省略号
    expect(text.endsWith('…')).toBe(true)
    expect(text).not.toContain('TAIL')
  })

  it('expanding a placeholder replaces it with the full message text', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m2', '这是 m2 的完整全文'))
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    expect(getMessageFull).toHaveBeenCalledWith('sess-abcdef123456', 'm2', '/work')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-placeholder"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('这是 m2 的完整全文')
    expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(1)
  })

  it('expansion failure shows an independent error with a retry that succeeds', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockRejectedValueOnce(new Error('展开失败 503'))
      .mockResolvedValueOnce(textMsg('m2', '重试后的全文'))
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    await flushPromises()
    const err = wrapper.get('[data-testid="message-expand-error"]')
    expect(err.text()).toContain('展开失败 503')
    expect(err.text()).toContain('重试')
    expect(wrapper.get('[data-testid="message-placeholder"]').text()).toContain('[未展开消息]') // skeleton 原样
    expect(wrapper.find('[data-testid="message-error"]').exists()).toBe(false) // 非列表级错误
    await wrapper.get('[data-testid="message-expand-retry"]').trigger('click')
    await flushPromises()
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-expand-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('重试后的全文')
  })

  it('load-more prepends older messages above and hides at cursor exhaustion', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
    const wrapper = mountView()
    await flushPromises()
    const more = wrapper.get('[data-testid="message-load-more"]')
    expect(more.text()).toBe('加载更早消息')
    await more.trigger('click')
    expect(getMessages).toHaveBeenLastCalledWith('sess-abcdef123456', {
      before: 'cur-1',
      limit: 50,
      directory: '/work',
    })
    await flushPromises()
    const items = wrapper.findAll('[data-testid="message-item"]')
    expect(items).toHaveLength(3)
    expect(items[0]!.get('[data-testid="message-text"]').text()).toBe('一') // 更旧在最上
    expect(items[2]!.get('[data-testid="message-text"]').text()).toBe('三') // 最新在底
    expect(wrapper.find('[data-testid="message-load-more"]').exists()).toBe(false) // 游标尽
  })

  it('shows the empty state for a session without messages', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-empty"]').text()).toBe('暂无消息')
    expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(0)
  })

  it('shows the loading state while the initial fetch is pending', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>(() => {}))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-loading"]').text()).toBe('加载中…')
    expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(0)
  })

  it('initial failure shows the error state and retry recovers', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('sidecar 不可达'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-error"]').text()).toContain('sidecar 不可达')
    expect(wrapper.find('[data-testid="message-item"]').exists()).toBe(false)
    await wrapper.get('[data-testid="message-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('一')
  })

  it('passes the directory prop through to page fetches and expansion', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    const wrapper = mountView({ directory: '/work' })
    await flushPromises()
    expect(getMessages).toHaveBeenCalledWith('sess-abcdef123456', {
      limit: 50,
      directory: '/work',
    })
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    expect(getMessageFull).toHaveBeenCalledWith('sess-abcdef123456', 'm2', '/work')
  })

  it('emits back from the header button (reserved for the integration lane)', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="message-back"]').trigger('click')
    expect(wrapper.emitted('back')).toHaveLength(1)
  })

  it('shows the recovery indicator during an exposed onResync cold-start (F1)', async () => {
    vi.useFakeTimers()
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false)
    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 节流窗口到期 → 冷启动在途
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(true)
    release(pageOf([textMsg('m1', '一')])) // 恢复完成（单页：无 drain、无展开）
    await flushPromises()
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false)
  })

  it('recovery failure shows a recovery banner whose retry re-runs the full cold-start (F2)', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '将被删'), textMsg('m2', '二')]))
      .mockRejectedValueOnce(new Error('恢复失败 503'))
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二新')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).toContain('将被删')

    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 冷启动失败 → recoveryError
    const banner = wrapper.get('[data-testid="message-recovery-error"]')
    expect(banner.text()).toContain('恢复失败 503')
    expect(wrapper.find('[data-testid="message-banner-error"]').exists()).toBe(false) // 分立
    expect(wrapper.text()).toContain('将被删') // 过渡显示旧数据

    await wrapper.get('[data-testid="message-recovery-retry"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-recovery-error"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('将被删') // 重删消息消失（完整恢复，非 refresh 降级）
    expect(wrapper.text()).toContain('二新')
  })

  it('plain refresh failure keeps the normal banner retry path, no cold-start (F2)', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')]))
      .mockRejectedValueOnce(new Error('刷新失败 500'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一新')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000) // digest 刷新失败 → 普通 error
    expect(wrapper.get('[data-testid="message-banner-error"]').text()).toContain('刷新失败 500')
    expect(wrapper.find('[data-testid="message-recovery-error"]').exists()).toBe(false) // 分立

    await wrapper.get('[data-testid="message-banner-retry"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-banner-error"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('一新')
    expect(getMessages).toHaveBeenCalledTimes(3) // 初始+失败刷新+重试刷新：无 drain（非冷启动）
  })

  it('disables the expand button while an authority load is in flight (F1)', async () => {
    vi.useFakeTimers()
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')]))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="message-expand"]').attributes('disabled')).toBeUndefined()

    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复在途
    expect(wrapper.get('[data-testid="message-expand"]').attributes('disabled')).toBeDefined()

    release(pageOf([placeholderMsg('m2')], null)) // 恢复完成
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="message-expand"]').attributes('disabled')).toBeUndefined()
  })

  it('shows a force-retry button during a hung recovery and it restarts the recovery (F1)', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')])) // 初始
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // 恢复 A 挂起
      .mockResolvedValue(pageOf([textMsg('m9', '权威')])) // 强制重试启动的恢复 B
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复 A 启动且永不结算
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-recovery-error"]').exists()).toBe(false) // 挂起态：无 recoveryError
    const force = wrapper.find('[data-testid="message-force-retry"]') // 兜底出口常显
    expect(force.exists()).toBe(true)
    expect(force.attributes('disabled')).toBeUndefined()

    await force.trigger('click') // retryRecovery：bumpSeq 接管挂起的 A
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 初始 + 挂起 A + 接管 B
    expect(wrapper.text()).toContain('权威')
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false) // B 完成结算
    expect(wrapper.find('[data-testid="message-force-retry"]').exists()).toBe(false)
  })

  it('empty session keeps a recovery outlet while a recovery hangs: banner visible, force-retry clickable, disappears after B lands (F2 rev9)', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // 空会话
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // 恢复 A 永挂
      .mockResolvedValueOnce(pageOf([textMsg('m9', '断线期间到达')], null)) // 强制重试的恢复 B
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="message-empty"]').text()).toBe('暂无消息') // 空态正常

    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复 A 挂起
    // F2：空列表不得吞掉恢复指示——横幅与强制重试必须可见（无 disabled）
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(true)
    const force = wrapper.get('[data-testid="message-force-retry"]')
    expect(force.attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="message-error"]').exists()).toBe(false) // 无误导错误态

    await force.trigger('click') // retryRecovery：bumpSeq 接管挂起的 A
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 空首页 + 挂起 A + 接管 B
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('断线期间到达') // B 权威落地
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-force-retry"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-empty"]').exists()).toBe(false) // 已非空
  })

  it('empty session with a hung recovery hides the empty wording until it settles (F2 rev9)', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((): void => {})) // 恢复永挂
      .mockResolvedValueOnce(pageOf([])) // 强制重试后确认仍空
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    ;(wrapper.vm as unknown as { onResync(): void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000) // 恢复挂起中：列表内容不可信 → 空态文案暂不展示
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-empty"]').exists()).toBe(false)

    await wrapper.get('[data-testid="message-force-retry"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-empty"]').text()).toBe('暂无消息') // B 确认仍空
  })
})

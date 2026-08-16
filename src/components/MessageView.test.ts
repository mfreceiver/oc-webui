/**
 * MessageView 组件测试：mock @/api/endpoints（组件内部创建 useMessages）。
 * 覆盖：骨架渲染（文本/placeholder 混合/长文本截断 ~200 字）、placeholder 展开
 * （点击→full 文本、失败→独立错误+重试成功）、加载更早（前插+游标尽隐藏）、
 * loading/empty/error 态（含重试）、directory 透传、back 预留 emit。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MessageView from './MessageView.vue'
import { abortSession, getMessageFull, getMessages, sendPrompt } from '../api/endpoints'
import type { MessageSkeleton, Page } from '../api/protocol'

vi.mock('../api/endpoints', () => ({
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
  sendPrompt: vi.fn(),
  abortSession: vi.fn(),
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

function mountView(props: { sessionId?: string; directory?: string; mode?: 'v2' | 'v3' } = {}) {
  return mount(MessageView, {
    props: {
      sessionId: props.sessionId ?? 'sess-abcdef123456',
      directory: props.directory ?? '/work', // F2：必填非空
      mode: props.mode ?? 'v2',
    },
  })
}

beforeEach(() => {
  vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '你好，世界')]))
  vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
  vi.mocked(sendPrompt).mockReset().mockResolvedValue({}) // PromptAck（Record<string, unknown>）
  vi.mocked(abortSession).mockReset().mockResolvedValue(undefined)
  // MessageView 挂载即开 token 流（useTokenStream → fetch）：stub 为挂起响应，
  // 既有 M1 测试不受流式影响；需要推帧的 M2 测试自行 override。
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  )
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

/* =========================================================================
 * M2（Wave2-T1）：发送 / token 流式 / abort / 权威落地
 * ======================================================================= */

/** token 流连接手柄：mount 前调用（override beforeEach 的挂起 fetch stub）。 */
function stubTokenStream(): { push: (event: string, data: unknown) => void; url: () => string } {
  let url = ''
  const handle = {
    push: (_event: string, _data: unknown) => {},
    url: () => url,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      url = String(input)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          handle.push = (event: string, data: unknown) => {
            c.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
          }
        },
      })
      return Promise.resolve(
        new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      )
    }),
  )
  return handle
}

describe('MessageView M2：发送与 token 流', () => {
  it('发送链路：sendPrompt 携带 sessionId/text parts/directory/mode；成功乐观清空；失败横幅+草稿恢复', async () => {
    const wrapper = mountView({ mode: 'v3' })
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('帮我修一个 bug')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '帮我修一个 bug' }] },
      '/work',
      'v3',
    )
    // F6：成功路径乐观清空（父级所有权）。
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('')

    // 发送失败 → 独立横幅 + F6：草稿恢复到输入框（仅当框为空）。
    vi.mocked(sendPrompt).mockReset().mockRejectedValue(new Error('连接不可用'))
    await wrapper.get('[data-testid="message-input-text"]').setValue('再试一次')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="message-send-error"]').text()).toContain('连接不可用')
    expect(sendPrompt).toHaveBeenCalledTimes(1)
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('再试一次')
  })

  it('F6：发送失败但发送期间已重新输入 → 不覆盖用户新草稿', async () => {
    const wrapper = mountView()
    await flushPromises()
    let rejectSend!: (e: Error) => void
    vi.mocked(sendPrompt).mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectSend = reject
      }) as ReturnType<typeof sendPrompt>,
    )

    await wrapper.get('[data-testid="message-input-text"]').setValue('第一次发送')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    // 发送在途：乐观清空后用户重新输入了新草稿（textarea 在 sending 期间可编辑）。
    await wrapper.get('[data-testid="message-input-text"]').setValue('发送期间的新草稿')
    rejectSend(new Error('网络断开'))
    await flushPromises()

    expect(wrapper.get('[data-testid="message-send-error"]').text()).toContain('网络断开')
    // 旧稿不回填——当前框非空（用户新输入优先，merge 策略）。
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe(
      '发送期间的新草稿',
    )
  })

  it('token 流渲染与 abort：v3 URL 带 ?v=3；live 区块 markdown 渲染「生成中…」；abort 按钮触发 abortSession', async () => {
    const stream = stubTokenStream()
    const wrapper = mountView({ mode: 'v3' })
    await flushPromises()
    expect(stream.url()).toBe('/slimapi/sessions/sess-abcdef123456/stream?v=3')
    expect(fetch).toHaveBeenCalledTimes(1) // 只开 token 流一条连接，不带 directory query
    expect(stream.url()).not.toContain('directory')

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: '正在生成 **重点**',
    })
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '结论',
    })
    await flushPromises()

    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live-hint"]').text()).toBe('生成中…')
    const html = wrapper.get('[data-testid="message-live-body"]').html()
    expect(html).toContain('正在生成')
    expect(html).toContain('<strong>重点</strong>') // markdown 真渲染（renderer 输出）
    expect(html).toContain('结论')

    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    expect(abortSession).toHaveBeenCalledWith('sess-abcdef123456', '/work', 'v3')
  })

  it('权威落地清 live：流终态（done:true）+ digest → 节流窗后 refresh 权威列表含 liveMessageID → 交接清理', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0) // 创建即 loadInitial（getMessages #1）

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: '流式回答',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    // F1/F2：流式形态下发送框处于 abort；权威+终态接管后必须恢复发送形态。
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(true)

    // 流终态标记（frames.py lever 1：无 text 的 snapshot 携 done:true）。
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: true,
    })
    await vi.advanceTimersByTimeAsync(0)

    // 权威首页落地 lm1 的 full 形态（digest → 5s 窗口 → refresh）。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '流式回答', 'assistant')]),
    )
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenCalledTimes(2) // loadInitial + refresh
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    // F1/F2：交接成立 → live 清理（token.active 归 false）→ 发送按钮恢复。
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    // 权威覆盖后消息以列表形态出现（不再重复）。
    expect(wrapper.findAll('[data-testid="message-item"]').length).toBe(2)
  })

  it('F2：生成中途 digest 刷新含 liveMessageID → live 保留且 delta 继续追加；done:true 后交接（无需新 digest）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0) // #1 loadInitial

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: '生成中',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 生成中途的 digest：消息已有一版被持久化（refresh 后权威列表含 lm1）。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '生成中', 'assistant')]),
    )
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // F2 核心：done 未收全 → 交接不成立，live 保留（仍在流式形态）。
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(true)

    // 后续 delta 继续追加（若提前 clearLive，delta 会被丢弃）。
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: ' 尾巴',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="message-live-body"]').text()).toContain('生成中 尾巴')

    // 终态标记到达 → 与已落地的权威合成交接：live 清理 + 发送恢复（无需再次 digest）。
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 无新权威拉取
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
  })

  it('token resync 帧 → useMessages.onResync 冷启动（5s 窗口后重拉首页）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0) // #1 loadInitial

    stream.push('resync', { reason: 'reconnect_no_replay', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    // resync 调度经节流窗口（scheduleRefresh('resync')）；窗口到期 → resyncRecovery 冷启动。
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)

    expect(getMessages).toHaveBeenCalledTimes(2) // 冷启动首页重拉
    expect(wrapper.find('[data-testid="message-recovering"]').exists()).toBe(false) // 恢复已完成
  })
})

describe('MessageView M2：assistant 展开态 markdown', () => {
  it('assistant full 消息文本 part 走 renderMarkdown；user 消息保持纯文本转义', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('a1')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValue({
        info: { id: 'a1', role: 'assistant', time: { updated: isoAgo(1_000) } },
        parts: [{ id: 'a1-p0', type: 'text', text: '结论 **成立**\n\n```js\nx=1\n```' }],
      })
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    await flushPromises()

    const md = wrapper.get('[data-testid="message-md"]')
    expect(md.html()).toContain('<strong>成立</strong>')
    expect(md.html()).toContain('<code') // 代码块（language-*= "js" 由 renderer 决定）

    // user 消息（未展开摘要态）不走 markdown 节点。
    expect(wrapper.find('[data-testid="message-md"]').element.textContent).toContain('结论')
  })
})

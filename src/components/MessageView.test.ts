/**
 * MessageView 组件测试：mock @/api/endpoints（组件内部创建 useMessages）。
 * 覆盖：骨架渲染（文本/placeholder 混合/长文本截断 ~200 字）、placeholder 展开
 * （点击→full 文本、失败→独立错误+重试成功）、加载更早（前插+游标尽隐藏）、
 * loading/empty/error 态（含重试）、directory 透传、back 预留 emit。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MessageView from './MessageView.vue'
import { abortSession, getAgents, getCommands, getExpand, getMessageFull, getMessages, sendPrompt } from '../api/endpoints'
import type { AgentEntry, MessageSkeleton, Page } from '../api/protocol'
import { resetFoldExpansionForTests } from '../chat/blocks'

// 终审 F2：mock 工厂改为 importOriginal 展开——parseFileContentHref（点击拦截
// 反解）与 getFileContent（FileViewer 真实拉取）必须走真实实现，页面级用例方能
// 断言「点击 → 规范 /slimapi/file/content?directory=&path= 请求」全链路；其余
// API 端点维持 vi.fn 覆盖（useMessages/catalogs 等不受网络影响）。
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
  getExpand: vi.fn(),
  sendPrompt: vi.fn(),
  abortSession: vi.fn(),
  // M3：并行 api lane 未合并——运行时由 mock 提供（useCatalogs 经命名空间导入调用）。
  getAgents: vi.fn(),
  getCommands: vi.fn(),
}))

/**
 * rev-1 终判 F3（确定性竞态窗口）：组件内唯一的 nextTick 调用点是新内容
 * watcher 的 `.then(guard)`（MessageView.vue watch [rows.length, liveText]）。
 * 测试将 nextTick 置于 hold 模式——返回受控 deferred promise，guard 冻结
 * 在微任务队列外；测试在冻结期注入用户上滚解锁，再释放 deferred。此时：
 * - 带复查（现行实现）：guard 见 atBottom=false → 放弃滚底 → scrollTop 停留；
 * - 删除复查（回归 `.then(scrollToBottom)`）：释放即滚底 → scrollTop 被拉回
 *   底部 → 断言必红。回归区分力由此构造性保证，不依赖微任务时序推演。
 * 默认 'auto' 直通真实 nextTick，对文件内其余 68 个测试零影响。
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
  vi.mocked(getExpand).mockReset()
  vi.mocked(sendPrompt).mockReset().mockResolvedValue({}) // PromptAck（Record<string, unknown>）
  vi.mocked(abortSession).mockReset().mockResolvedValue(undefined)
  // M3：catalog 默认空成功（个别测试自行 override）。
  vi.mocked(getAgents).mockReset().mockResolvedValue([])
  vi.mocked(getCommands).mockReset().mockResolvedValue([])
  // rev-1 MINOR-2：Wave 2 用例共享模块级 Fold 状态——顶层统一重置，
  // 消除 anchor-fold 等跨用例键的顺序依赖（独立运行/随机排序安全）。
  resetFoldExpansionForTests()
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
      limit: 20, // #3（近期优先）：首屏 loadInitial = INITIAL_LIMIT 20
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
function stubTokenStream(): {
  push: (event: string, data: unknown) => void
  pushBatch: (frames: Array<{ event: string; data: unknown }>) => void
  url: () => string
} {
  let url = ''
  const handle = {
    push: (_event: string, _data: unknown) => {},
    pushBatch: (_frames: Array<{ event: string; data: unknown }>) => {},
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
          handle.pushBatch = (frames: Array<{ event: string; data: unknown }>) => {
            c.enqueue(
              new TextEncoder().encode(
                frames.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
              ),
            )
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
    expect(wrapper.get('[data-testid="message-input-abort"]').text()).toContain('确认停止？')
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    expect(abortSession).toHaveBeenCalledWith('sess-abcdef123456', '/work', 'v3')
  })

  it('F2：p1 done→中途 digest→p2→session_idle 立即重取终稿后才交接', async () => {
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

    // p1 的 done 只是 part 终态，不能交接。
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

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
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // p2 在 digest 之后才到，仍须保留 live/abort。
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p1',
      done: false,
      text: '第二 part',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(true)

    // upstream idle 才是 generation 终态；它还必须立即重取权威终稿，不能
    // 直接把中途 digest 的旧正文交接出去。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '权威终稿：第二 part', 'assistant')]),
    )
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // loadInitial + 中途 digest + session_idle 直通刷新
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="message-item"]').length).toBe(2)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-text"]').text()).toContain(
      '权威终稿：第二 part',
    )
  })

  it('F2：session_idle 先到或 digest 先到均可交接；新 turn 首个 snapshot 重置终态', async () => {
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

    // digest 先到，session_idle 尚未到 → 交接不成立，live 保留。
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

    // 新 turn 开始时 snapshot 会把旧 generation 终态拉回 false。
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm2',
      partID: 'p0',
      done: false,
      text: '新 turn',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // session_idle 先于 digest：仍立即重取；此时列表尚未含 lm2，所以不交接。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm2', '新 turn 终稿', 'assistant')]),
    )
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 新 turn 的 session_idle 直通刷新
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-text"]').text()).toContain(
      '新 turn 终稿',
    )
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
  })

  it('F2：session_idle 刷新失败保留 live，重试成功后才交接权威终稿', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好，世界')]))
      .mockRejectedValueOnce(new Error('权威刷新失败'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '重试后的终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: '最新 live',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live-body"]').text()).toContain('最新 live')
    expect(wrapper.get('[data-testid="message-banner-error"]').text()).toContain('权威刷新失败')

    await wrapper.get('[data-testid="message-banner-retry"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-text"]').text()).toContain(
      '重试后的终稿',
    )
  })

  it('F2：session_idle 先到且列表为空时直通刷新落地消息，之后 digest 不影响已交接终稿', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', '空列表后的权威终稿', 'assistant')]))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', '空列表后的权威终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.pushBatch([
      {
        event: 'message.part.snapshot',
        data: {
          sessionID: 'sess-abcdef123456',
          messageID: 'lm1',
          partID: 'p0',
          done: false,
          text: 'live 草稿',
        },
      },
      { event: 'resync', data: { reason: 'session_idle', sessionID: 'sess-abcdef123456' } },
    ])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('空列表后的权威终稿')

    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('空列表后的权威终稿')
  })

  it('F10：恢复响应早于 session_idle 且不含终稿，恢复完成后必须补 idle 后 fresh read 才交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseRecovery!: (p: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表')]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseRecovery = resolve)))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'idle 后终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'live 草稿',
    })
    await flushPromises()

    ;(wrapper.vm as unknown as { onResync: () => void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)

    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    releaseRecovery(pageOf([textMsg('m1', '旧列表')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-text"]').text()).toContain(
      'idle 后终稿',
    )
  })

  it('F12：初始失败→pending resync→loadInitial 成功后仍补 idle 后 fresh read', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('初始加载失败'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'loadInitial 结果', 'assistant')]))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'idle 后最终结果', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-error"]').exists()).toBe(true)

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'live 草稿',
    })
    await vi.advanceTimersByTimeAsync(0)
    ;(wrapper.vm as unknown as { onResync: () => void }).onResync()
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-text"]').text()).toContain(
      'idle 后最终结果',
    )
  })

  it('F11/F13：idle 后 fresh page 不含 live ID 时不交接，即使 merge 列表保留旧 live', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('live', '旧列表 live')]))
      .mockResolvedValueOnce(pageOf([textMsg('other', '其他消息')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'live',
      partID: 'p0',
      done: false,
      text: 'live 内容',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-item"]').text()).toContain('旧列表 live')
  })

  it('F14：连续 session_idle 使旧 fresh read 失效，并用新 idle 的 fresh 证据交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseFirst!: (p: ReturnType<typeof pageOf>) => void
    let releaseSecond!: (p: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseSecond = resolve)))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'live',
    })
    await vi.advanceTimersByTimeAsync(0)

    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    releaseFirst(pageOf([textMsg('lm1', '旧 idle 结果', 'assistant')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    releaseSecond(pageOf([textMsg('lm1', '新 idle 终稿', 'assistant')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('新 idle 终稿')
  })

  it('F14：旧 idle read 结算于新 turn 后零污染且必须补发新 turn 的 fresh read', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseOld!: (p: ReturnType<typeof pageOf>) => void
    let releaseNew!: (p: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseNew = resolve)))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: '旧 turn',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm2',
      partID: 'p0',
      done: false,
      text: '新 turn',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    releaseOld(pageOf([textMsg('lm1', '旧终稿', 'assistant')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    releaseNew(pageOf([textMsg('lm2', '新 turn 终稿', 'assistant')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('新 turn 终稿')
  })

  it('F16：resyncRecovery 作废同代次 idle read 后经节流补发并交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let rejectIdle!: (error: Error) => void
    let releaseRecovery!: (page: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(
        () => new Promise((_, reject) => (rejectIdle = reject)),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseRecovery = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F16 终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F16 live',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)

    ;(wrapper.vm as unknown as { onResync: () => void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // Recovery settles first; its authority result is not I1 evidence, and the
    // still-in-flight idle read must prevent a duplicate compensation request.
    releaseRecovery(pageOf([]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // bumpSeq made the idle read stale even though its idle generation matches.
    rejectIdle(new Error('idle read invalidated by recovery'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(getMessages).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('F16 终稿')
  })

  it('F16：idle read 先失败时 recovery 结算不双发，补偿只发一次', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let rejectIdle!: (error: Error) => void
    let releaseRecovery!: (page: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(
        () => new Promise((_, reject) => (rejectIdle = reject)),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseRecovery = resolve)),
      )
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F16 唯一补偿终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F16 live',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)

    ;(wrapper.vm as unknown as { onResync: () => void }).onResync()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // Fail the stale idle read before recovery settles. Its retry is delayed;
    // recovery settlement must not issue a second immediate read.
    rejectIdle(new Error('idle read invalidated by recovery'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    releaseRecovery(pageOf([]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('F16 唯一补偿终稿')
  })

  it('F17：retry 等待中遇到新 idle 时取消旧 timer，避免提前触发新代次请求', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockRejectedValueOnce(new Error('第一次 idle 读失败'))
      .mockRejectedValueOnce(new Error('第二次 idle 读失败'))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F17 终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F17 live',
    })
    await vi.advanceTimersByTimeAsync(0)

    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1_000)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // 旧 timer 的截止点（t=5000）不应抢跑新 idle 的 retry（t=6000）。
    await vi.advanceTimersByTimeAsync(3_999)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('F17 终稿')
  })

  it('F17：组件卸载取消 retry timer，不再触发 authority read', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockRejectedValueOnce(new Error('卸载前 idle 读失败'))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F17 live',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
  })

  it('F18：旧 idle read 晚到时不绕过 retry 退避，timer 到期后只补发一次', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseOld!: (page: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld = resolve)),
      )
      .mockRejectedValueOnce(new Error('新 idle 读失败'))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F18 终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F18 live',
    })
    await vi.advanceTimersByTimeAsync(0)

    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1_000)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)

    // 新代次失败已排队退避；旧请求晚到不能立即绕过该 timer。
    releaseOld(pageOf([]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('F18 终稿')
  })

  it('F18：多个旧代次请求连续晚到时仍只保留一个退避补发', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseOld1!: (page: ReturnType<typeof pageOf>) => void
    let releaseOld2!: (page: ReturnType<typeof pageOf>) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld1 = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld2 = resolve)),
      )
      .mockRejectedValueOnce(new Error('最新 idle 读失败'))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F18 唯一补发终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      done: false,
      text: 'F18 live',
    })
    await vi.advanceTimersByTimeAsync(0)

    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_000)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)

    releaseOld1(pageOf([]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    releaseOld2(pageOf([]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4)

    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toContain('F18 唯一补发终稿')
  })

  it('N1：truncated live part 显示非破坏性提示并保持 live 区块可见', async () => {
    const stream = stubTokenStream()
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '过长内容',
    })
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      truncated: true,
      done: false,
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live-truncated"]').text()).toContain('实时预览已截断')
  })

  it('N3：abort 失败显示错误与重试；成功/重试成功清除提示', async () => {
    const stream = stubTokenStream()
    vi.mocked(abortSession)
      .mockReset()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValueOnce(undefined)
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '生成中',
    })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('HTTP 503')
    expect(wrapper.get('[data-testid="message-abort-retry"]').text()).toContain('重试中止')

    await wrapper.get('[data-testid="message-abort-retry"]').trigger('click')
    await flushPromises()
    expect(abortSession).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(false)
  })

  it('N3：abort 失败后新 turn 清除旧错误，旧重试不再发 session 级 abort', async () => {
    const stream = stubTokenStream()
    vi.mocked(abortSession).mockReset().mockRejectedValueOnce(new Error('HTTP 503'))
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '旧 turn',
    })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(true)

    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm2',
      partID: 'p0',
      text: '新 turn',
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(false)
    expect(abortSession).toHaveBeenCalledTimes(1)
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

  it('highlighter 就绪后已渲染的 assistant markdown 自动获得 Shiki 高亮', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('shiki-a1')]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValue({
        info: { id: 'shiki-a1', role: 'assistant', time: { updated: isoAgo(1_000) } },
        parts: [{ id: 'shiki-a1-p0', type: 'text', text: '```python\nprint(42)\n```' }],
      })

    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    await flushPromises()

    expect(wrapper.get('[data-testid="message-md"]').html()).toContain('class="shiki')
  })
})

/* =========================================================================
 * M3（Wave 1）：agent 选择器接线（M5 起 command 清单移除——仅 agent）
 * ======================================================================= */

describe('MessageView M3：agent 选择器', () => {
  it('挂载即按需加载当前目录 agent catalog；picker 渲染 agent 选项（hidden 过滤）；不再请求 command', async () => {
    vi.mocked(getAgents).mockResolvedValue([
      { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
      { name: 'ghost', hidden: true },
    ])
    const wrapper = mountView()
    await flushPromises()

    expect(getAgents).toHaveBeenCalledWith('/work')
    // M5：command 清单移除——UI 挂载不再发起 /slimapi/command 请求。
    expect(getCommands).not.toHaveBeenCalled()
    const options = wrapper.get('[data-testid="picker-agent-select"]').findAll('option')
    expect(options).toHaveLength(2) // 默认项 + build（ghost hidden 过滤）
    expect(options[1]!.text()).toContain('build')
    expect(wrapper.find('[data-testid="picker-command-item"]').exists()).toBe(false)
  })

  it('选择 agent → MessageInput chip 展示；发送透传 agent；chip 清除后再发送不带 agent', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="picker-agent-select"]').setValue('build')
    expect(wrapper.get('[data-testid="message-input-agent-chip"]').text()).toContain('build')

    await wrapper.get('[data-testid="message-input-text"]').setValue('第一条')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '第一条' }], agent: 'build' },
      '/work',
      'v2',
    )

    await wrapper.get('[data-testid="message-input-agent-chip"]').trigger('click')
    expect(wrapper.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)
    await wrapper.get('[data-testid="message-input-text"]').setValue('第二条')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '第二条' }] }, // agent 已清除 → 无该字段
      '/work',
      'v2',
    )
  })

  it('sessionId 变化重置 selectedAgent（会话边界）', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="picker-agent-select"]').setValue('build')
    expect(wrapper.get('[data-testid="message-input-agent-chip"]').text()).toContain('build')

    await wrapper.setProps({ sessionId: 'sess-nextsession1' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)
    // catalog 随目录（非会话）——agent 列表保持可用。
    expect(wrapper.get('[data-testid="picker-agent-select"]').findAll('option')).toHaveLength(2)
  })

  it('directory 变化重拉 catalog（§6.1 资源目录绑定）', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(getAgents).toHaveBeenLastCalledWith('/work')

    await wrapper.setProps({ directory: '/repo2' })
    await flushPromises()
    expect(getAgents).toHaveBeenLastCalledWith('/repo2')
  })

  it('catalog 加载失败 → 横幅可重试；成功后横幅消失', async () => {
    vi.mocked(getAgents)
      .mockRejectedValueOnce(new Error('catalog 503'))
      .mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-catalog-error"]').text()).toContain('catalog 503')

    await wrapper.get('[data-testid="message-catalog-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-catalog-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="picker-agent-select"]').findAll('option')).toHaveLength(2)
  })

  it('F4：跨目录切换重置 agent 选择；catalog 未就绪期 sendPrompt 不带 agent 字段', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()
    // A 目录（/work）已就绪：选中 build。
    await wrapper.get('[data-testid="picker-agent-select"]').setValue('build')
    expect(wrapper.get('[data-testid="message-input-agent-chip"]').text()).toContain('build')

    // 切目录 B：catalog 挂起在途 → 未就绪；selectedAgent 为目录派生状态，
    // 随目录切换重置（sessionId 未变也重置——目录边界独立于会话边界）。
    let releaseB!: (v: AgentEntry[]) => void
    vi.mocked(getAgents)
      .mockReset()
      .mockImplementationOnce(() => new Promise<AgentEntry[]>((resolve) => (releaseB = resolve)))
    await wrapper.setProps({ directory: '/repo2' })
    await flushPromises()
    // UI 诚实：A 的选项已清空（仅默认项）+ loading 期间选择器禁用 + chip 消失。
    expect(wrapper.get('[data-testid="picker-agent-select"]').findAll('option')).toHaveLength(1)
    expect(wrapper.get('[data-testid="picker-agent-select"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="message-input-agent-chip"]').exists()).toBe(false)

    await wrapper.get('[data-testid="message-input-text"]').setValue('hi')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: 'hi' }] }, // !loaded → 不带 agent（防陈旧 agent 附到 B 目录写请求）
      '/repo2',
      'v2',
    )

    // B 落地（不含 build）：catalog 就绪，但 selectedAgent 已随目录重置——
    // 未重新选择前发送仍不带 agent。
    releaseB([{ name: 'plan' }])
    await flushPromises()
    expect(wrapper.get('[data-testid="picker-agent-select"]').findAll('option')).toHaveLength(2)
    await wrapper.get('[data-testid="message-input-text"]').setValue('again')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: 'again' }] }, // 选择已随目录重置 → 不带 agent
      '/repo2',
      'v2',
    )
  })
})

/* =========================================================================
 * M3（Wave 2 Lane B）：errorCopy 接线 / serverMerge 透传 / token 流重连提示
 * ======================================================================= */
import { ApiError } from '../api/client'

describe('MessageView M3 Wave2：errorCopy 接线', () => {
  it('发送失败文案走 errorCopy：ApiError(network_error) → 中文映射', async () => {
    vi.mocked(sendPrompt)
      .mockReset()
      .mockRejectedValue(
        new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/prompt', httpStatus: 0 }),
      )
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('帮我修一个 bug')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()

    const banner = wrapper.get('[data-testid="message-send-error"]').text()
    expect(banner).toContain('发送失败')
    expect(banner).toContain('网络不可达，请检查 tailnet 连接')
    expect(banner).not.toContain('网络请求失败 /slimapi/prompt')
  })

  it('中止失败文案走 errorCopy：ApiError(network_error) → 中文映射', async () => {
    const stream = stubTokenStream()
    vi.mocked(abortSession)
      .mockReset()
      .mockRejectedValue(
        new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/abort', httpStatus: 0 }),
      )
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.snapshot', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '生成中',
    })
    await flushPromises()

    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    await flushPromises()

    const banner = wrapper.get('[data-testid="message-abort-error"]').text()
    expect(banner).toContain('中止失败')
    expect(banner).toContain('网络不可达，请检查 tailnet 连接')
  })
})

describe('MessageView M3 Wave2：token 流重连提示（重连 UX 补强）', () => {
  it('流断开（lastError 非空 && generation 未终态）→ 「流式连接中断，重连中…」；重连成功后消失', async () => {
    vi.useFakeTimers()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (): Promise<Response> => {
        calls += 1
        if (calls === 1) {
          return { ok: false, status: 500, statusText: 'Internal Server Error' } as unknown as Response
        }
        return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }),
    )
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    // 首连失败 → lastError 非空、liveDone=false → 提示可见。
    expect(wrapper.find('[data-testid="message-stream-reconnect"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-stream-reconnect"]').text()).toContain('流式连接中断，重连中')

    // 退避 1s → 重连成功（lastError 清空）→ 提示消失。
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-stream-reconnect"]').exists()).toBe(false)
  })
})

describe('MessageView M3 Wave2：serverMerge 透传（doMock useMessages 契约锁定）', () => {
  afterEach(() => {
    vi.doUnmock('../composables/useMessages')
    vi.resetModules()
  })

  /** 局部 doMock useMessages（真实实现包裹 spy），重导入 MessageView 后断言透传形状。 */
  async function mountWithSpy(props: { serverMerge?: boolean }) {
    vi.resetModules()
    vi.doMock('../composables/useMessages', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../composables/useMessages')>()
      return { useMessages: vi.fn(actual.useMessages) }
    })
    const { default: MessageViewFresh } = await import('./MessageView.vue')
    const { useMessages } = await import('../composables/useMessages')
    const wrapper = mount(MessageViewFresh, {
      props: { sessionId: 'sess-abcdef123456', directory: '/work', mode: 'v2', ...props },
    })
    await flushPromises()
    return { wrapper, useMessages: vi.mocked(useMessages) }
  }

  it('serverMerge prop → useMessages opts.serverMerge === true', async () => {
    const { wrapper, useMessages } = await mountWithSpy({ serverMerge: true })
    expect(useMessages).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverMerge: true, directory: expect.anything() }),
    )
    wrapper.unmount()
  })

  it('缺省不传 serverMerge → opts.serverMerge === false（缺省等价现状）', async () => {
    const { wrapper, useMessages } = await mountWithSpy({})
    expect(useMessages).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ serverMerge: false, directory: expect.anything() }),
    )
    wrapper.unmount()
  })
})

/* ---------------------------------------------------------------------------
 * M4B（m4-plan §3）：工具卡片折叠——MessageView 接线（grouper 驱动渲染）。
 * ------------------------------------------------------------------------- */

/** 工具消息骨架（parts 由用例给全量 part 形状，assistant 轮）。 */
function toolMsg(id: string, parts: Array<Record<string, unknown>>): MessageSkeleton {
  return {
    info: { id, role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
    parts: parts as MessageSkeleton['parts'],
  }
}

function toolRun(id: string, tool: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: 'tool', tool, state: { status: 'success' }, ...extra }
}

describe('MessageView M4B：工具卡片折叠', () => {
  beforeEach(() => {
    // 模块级展开记忆跨用例隔离。
    resetFoldExpansionForTests()
  })

  it('连续 tool ≥2 折叠为折叠条（类别+计数），缺省不显示卡片', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read', { state: { status: 'success', input: { path: '/w/a.ts' } } }),
          toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'pnpm test' } } }),
          toolRun('p2', 'read', { state: { status: 'success', input: { path: '/w/b.ts' } } }),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(0)
    expect(wrapper.find('[data-testid="tool-fold-cat-READS"]').text()).toContain('2')
    expect(wrapper.find('[data-testid="tool-fold-cat-SHELL"]').text()).toContain('1')
    wrapper.unmount()
  })

  it('点击折叠条展开 → 逐 part 卡片（含摘要）；再点收起', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read', { state: { status: 'success', input: { path: '/w/a.ts' } } }),
          toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'pnpm test' } } }),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    const bar = wrapper.find('[data-testid="tool-fold-bar"]')
    await bar.trigger('click')
    const cards = wrapper.findAll('[data-testid="part-card"]')
    expect(cards.length).toBe(2)
    const titles = cards.map((c) => c.find('[data-testid="tool-card-title"]').text())
    expect(titles).toEqual(['/w/a.ts', 'pnpm test'])
    await wrapper.find('[data-testid="tool-fold-bar"]').trigger('click')
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(0)
    wrapper.unmount()
  })

  it('Fold 内 omitted tool 展开后缓存回填，收起再展开不重复请求（MINOR-1）', async () => {
    const ref = {
      category: 'part_state_input_full',
      messageID: 'mt',
      partID: 'p1',
      href: '/expand/input',
    } as const
    vi.mocked(getMessages).mockResolvedValue(pageOf([
      toolMsg('mt', [
        toolRun('p0', 'read'),
        toolRun('p1', 'bash', { state: { status: 'success', input: null }, expandRefs: [ref] }),
      ]),
    ]))
    const result = { category: ref.category, messageID: ref.messageID, partID: ref.partID, data: { input: { command: 'pnpm test' } } }
    vi.mocked(getExpand).mockResolvedValue(result)
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    expect(wrapper.get('[data-testid="expand-card"]')).toBeTruthy()
    await wrapper.get('[data-testid="expand-action"]').trigger('click')
    await flushPromises()
    expect(getExpand).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(false)
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    expect(wrapper.find('[data-testid="expand-action"]').exists()).toBe(false)
    const titles = wrapper.findAll('[data-testid="tool-card-title"]')
    expect(titles[titles.length - 1]?.text()).toBe('pnpm test')
    expect(getExpand).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('单 tool 不折叠：直接渲染一张工具卡片（无折叠条）', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [toolRun('p0', 'read', { state: { input: { path: '/w/only.ts' } } })]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(false)
    const cards = wrapper.findAll('[data-testid="part-card"]')
    expect(cards.length).toBe(1)
    expect(cards[0]!.find('[data-testid="tool-card-title"]').text()).toBe('/w/only.ts')
    wrapper.unmount()
  })

  it('text 硬缝：text 打断折叠段，两侧各自独立卡片', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read'),
          { id: 'p1', type: 'text', text: '中间说明' },
          toolRun('p2', 'bash'),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(2)
    expect(wrapper.find('[data-testid="message-text"]').text()).toBe('中间说明')
    wrapper.unmount()
  })

  it('reasoning 硬缝：独立 THINKING 卡片且打断折叠段', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read'),
          { id: 'p1', type: 'reasoning', text: '先想想' },
          toolRun('p2', 'bash'),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(false)
    const cards = wrapper.findAll('[data-testid="part-card"]')
    expect(cards.length).toBe(3)
    expect(cards[1]!.find('[data-testid="tool-card-title"]').text()).toBe('思考')
    expect(cards[1]!.text()).toContain('先想想')
    wrapper.unmount()
  })

  it('question tool part 隐藏且不打断折叠（跨 hidden 连续折叠）', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read'),
          toolRun('p1', 'question'),
          toolRun('p2', 'bash'),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(true)
    await wrapper.find('[data-testid="tool-fold-bar"]').trigger('click')
    // question 隐藏：展开后只有 read/bash 两张卡
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(2)
    wrapper.unmount()
  })

  it('task 独立 ToolRun：不折叠（与相邻 tool 各自成卡）', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        toolMsg('mt', [
          toolRun('p0', 'read'),
          toolRun('p1', 'task', {
            state: { status: 'running', input: { description: '分析代码库' } },
          }),
          toolRun('p2', 'bash'),
        ]),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(false)
    const cards = wrapper.findAll('[data-testid="part-card"]')
    expect(cards.length).toBe(3)
    expect(cards[1]!.find('[data-testid="tool-card-title"]').text()).toBe('分析代码库')
    wrapper.unmount()
  })

  it('展开记忆跨组件重建：卸载重挂后仍展开', async () => {
    const msg = toolMsg('mt', [
      toolRun('p0', 'read', { state: { input: { path: '/w/a.ts' } } }),
      toolRun('p1', 'bash', { state: { input: { command: 'ls' } } }),
    ])
    vi.mocked(getMessages).mockResolvedValue(pageOf([msg]))
    const first = mountView()
    await flushPromises()
    await first.find('[data-testid="tool-fold-bar"]').trigger('click')
    expect(first.findAll('[data-testid="part-card"]').length).toBe(2)
    first.unmount()

    // 组件重建（同消息 → 同 foldKey）不重置展开记忆。
    const second = mountView()
    await flushPromises()
    expect(second.findAll('[data-testid="part-card"]').length).toBe(2)
    second.unmount()
  })

  it('既有弱标签行为保留：非 tool/text/reasoning part 渲染 [type]', async () => {
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([toolMsg('mt', [{ id: 'p0', type: 'step-start' }])]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-part-tag"]').text()).toBe('[step-start]')
    wrapper.unmount()
  })

  it('无 type 的 thin placeholder：渲染 [未展开消息]+加载全文且可展开（rev BLOCKER-1）', async () => {
    // fixture 对齐 useMessages.test.ts placeholderMsg：parts 无 type/text，
    // 仅 {id:'thin_placeholder_*', messageID}——按 type 判定会落 [part] 弱标签。
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([toolMsg('m1', [{ id: 'thin_placeholder_m1', messageID: 'm1' }])]),
    )
    const wrapper = mountView()
    await flushPromises()
    // 不落弱标签；渲染占位行 + 展开入口。
    const tags = wrapper.findAll('[data-testid="message-part-tag"]')
    expect(tags.map((t) => t.text())).not.toContain('[part]')
    const ph = wrapper.get('[data-testid="message-placeholder"]')
    expect(ph.text()).toContain('[未展开消息]')
    // 按钮可点 → 触发 /full 拉取（beforeEach 默认 getMessageFull→textMsg('m1','全文')）。
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    expect(getMessageFull).toHaveBeenCalledWith('sess-abcdef123456', 'm1', '/work')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-placeholder"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('全文')
    wrapper.unmount()
  })

  it('消息无 id：连续 tool 平铺不折叠（rev MAJOR-1：展开记忆键不稳定的消息禁用折叠）', async () => {
    const noIdMsg = {
      info: { role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(60_000) } },
      parts: [
        toolRun('p0', 'read', { state: { status: 'success', input: { path: '/w/a.ts' } } }),
        toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'ls' } } }),
      ],
    } as MessageSkeleton
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([noIdMsg]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(2)
    wrapper.unmount()
  })

  it('展开记忆跨分页前插稳定：prepend 旧消息后 fold 仍展开（rev MAJOR-1）', async () => {
    const msg = toolMsg('mt', [
      toolRun('p0', 'read', { state: { input: { path: '/w/a.ts' } } }),
      toolRun('p1', 'bash', { state: { input: { command: 'ls' } } }),
    ])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([msg], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m0', '更早')], null))
    const wrapper = mountView()
    await flushPromises()
    await wrapper.find('[data-testid="tool-fold-bar"]').trigger('click')
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(2)
    // 加载更早：旧消息前插（行索引整体后移），foldKey=mt|p0 不受影响。
    await wrapper.get('[data-testid="message-load-more"]').trigger('click')
    await flushPromises()
    const items = wrapper.findAll('[data-testid="message-item"]')
    expect(items).toHaveLength(2) // m0 前插成功
    expect(wrapper.find('[data-testid="tool-fold-bar"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="part-card"]').length).toBe(2) // 仍展开
    wrapper.unmount()
  })
})

describe('MessageView #2：限高内滚（滚动容器与跟底）', () => {
  // happy-dom 无布局引擎：滚动几何（scrollHeight/scrollTop/clientHeight）恒 0。
  // 跟底相关断言以 mock 三级几何 + 派发原生 scroll 事件驱动状态机（atBottom /
  // 悬浮按钮 / scrollToBottom 目标值）。content-visibility（#3 渲染 lazy）与
  // overflow-anchor（前插锚定）为浏览器渲染行为，happy-dom 不支持——前者已
  // 在样式注释声明降级语义，后者经 Chrome 原生 overflow-anchor 生效，均不在
  // 此单测（行为依赖运行时浏览器）。

  /** 给滚动容器贴上可写的 mock 几何（原位覆盖原型 getter/setter）。 */
  function stubScrollGeometry(el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop: number): void {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
    Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
  }

  it('手动展开/折叠在非锁底状态补偿 FoldBar 锚点位移', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([toolMsg('anchor-fold', [
      toolRun('p0', 'read', { state: { status: 'success', input: { path: '/a' } } }),
      toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'ls' } } }),
    ])]))
    const wrapper = mountView()
    await flushPromises()
    const scroll = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(scroll, 2000, 500, 1000)
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()

    const anchor = wrapper.get('[data-testid="tool-fold-bar"]').element.parentElement as HTMLElement
    let top = 400
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top } as DOMRect))
    const rafs: Array<FrameRequestCallback> = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafs.push(cb); return rafs.length })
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

  it('手动 toggle 锁底时跳过补偿，连续 toggle 只应用最新代次，切会话清除挂起回调', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([toolMsg('anchor-fold', [
      toolRun('p0', 'read', { state: { status: 'success', input: { path: '/a' } } }),
      toolRun('p1', 'bash', { state: { status: 'success', input: { command: 'ls' } } }),
    ])]))
    const wrapper = mountView()
    await flushPromises()
    const scroll = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(scroll, 2000, 500, 1500)
    scroll.scrollTop = 1500
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()
    const anchor = wrapper.find('[data-testid="tool-fold-bar"]').element.parentElement as HTMLElement
    let top = 400
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() => ({ top } as DOMRect))
    const rafs: Array<FrameRequestCallback> = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafs.push(cb); return rafs.length })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 250
    await flushPromises()
    expect(rafs).toHaveLength(0)
    expect(scroll.scrollTop).toBe(2000) // 锁底由跟底机制负责，不走锚点补偿

    scroll.scrollTop = 1000
    scroll.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    top = 350
    await flushPromises()
    while (rafs.length > 0) rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(1100)

    // —— rev-1 MINOR-1：真实验证切会话使挂起补偿失效 ——
    // 前段结束后 rafs 已排空、scrollTop=1100（解锁态）。再发起一次 toggle 但
    // **不排空 rafs**（制造在途补偿），改变锚元素 top 使 Δ≠0，随后切会话：
    // 代次 bump + 取消挂起回调。
    top = 300
    await wrapper.get('[data-testid="tool-fold-bar"]').trigger('click')
    await flushPromises()
    expect(rafs.length).toBeGreaterThan(0) // 存在挂起的 nextTick/rAF 补偿链
    top = 250 // Δ = -50：若代次校验失效，drain 时将写入 scrollTop-50
    await wrapper.setProps({ sessionId: 'sess-reset' })
    await flushPromises()
    // 切会话后新数据与旧同构（rows.length 不变→初始滚底 watch 不触发），
    // scrollTop 停留在 1100。排空迟到的补偿回调——代次校验必须丢弃，
    // 否则 1100-50=1050。
    while (rafs.length > 0) rafs.shift()!(0)
    expect(scroll.scrollTop).toBe(1100)
    expect(rafs).toHaveLength(0)
    wrapper.unmount()
  })

  it('运行中 fold 自动展开时仅在锁底状态滚动，解锁后不打扰', async () => {
    vi.useFakeTimers()
    const geom = new WeakMap<object, number>()
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 2000,
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 500,
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) { return geom.get(this) ?? 0 },
      set(this: HTMLElement, value: number) { geom.set(this, value) },
    })
    try {
      const folded = toolMsg('running-fold', [
        toolRun('p0', 'bash', { state: { status: 'success', input: { command: 'old' } } }),
        toolRun('p1', 'read', { state: { status: 'success', input: { path: '/old' } } }),
      ])
      const running = toolMsg('running-fold', [
        toolRun('p0', 'bash', { state: { status: 'running', input: { command: 'new' } } }),
        toolRun('p1', 'read', { state: { status: 'success', input: { path: '/new' } } }),
      ])
      vi.mocked(getMessages).mockReset()
        .mockResolvedValueOnce(pageOf([folded]))
        .mockResolvedValueOnce(pageOf([running]))
        .mockResolvedValueOnce(pageOf([folded]))
        .mockResolvedValueOnce(pageOf([running]))
      const wrapper = mountView()
      await flushPromises()
      const el = wrapper.get('[data-testid="message-scroll"]').element as HTMLElement
      el.scrollTop = 1500
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({ sessionID: 'sess-abcdef123456' })
      await vi.advanceTimersByTimeAsync(6_000)
      await flushPromises()
      expect(el.scrollTop).toBe(2000)

      el.scrollTop = 1000
      el.dispatchEvent(new Event('scroll'))
      await flushPromises()
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({ sessionID: 'sess-abcdef123456' })
      await vi.advanceTimersByTimeAsync(6_000)
      await flushPromises()
      expect(el.scrollTop).toBe(1000)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTop
    }
  })

  it('列表渲染后滚动容器存在，既有 testid 保留；初始 loading 全屏态无滚动容器', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-scroll"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-item"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-back"]').exists()).toBe(true)
    wrapper.unmount()

    // 初始加载挂起：全屏「加载中…」态不渲染滚动容器
    let release!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages).mockReset().mockImplementationOnce(
      () => new Promise<Page<MessageSkeleton>>((resolve) => (release = resolve)),
    )
    const loading = mountView()
    await flushPromises()
    expect(loading.find('[data-testid="message-loading"]').exists()).toBe(true)
    expect(loading.find('[data-testid="message-scroll"]').exists()).toBe(false)
    release(pageOf([textMsg('m1', '你好')]))
    await flushPromises()
    await flushPromises()
    expect(loading.find('[data-testid="message-scroll"]').exists()).toBe(true)
    loading.unmount()
  })

  it('跟底状态机：距底 <80px 锁底；滚到中部解锁且悬浮「回到底部」；点击即回底并重新锁底', async () => {
    const wrapper = mountView()
    await flushPromises()
    const el = wrapper.find('[data-testid="message-scroll"]').element as HTMLElement
    stubScrollGeometry(el, 2000, 500, 1500) // 距底 0 → 锁底（默认 true）
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)

    el.scrollTop = 1000 // 中部：距底 500 ≥ 80 → 解锁
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)

    await wrapper.get('[data-testid="message-jump"]').trigger('click') // 回底
    await flushPromises()
    expect(el.scrollTop).toBe(2000)
    expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('锁底时新消息落地自动滚底；解锁（上翻）后新消息不打扰；回底后恢复跟底', async () => {
    vi.useFakeTimers()
    // 切会话会重进 initialLoading 全屏态 → 滚动容器卸载重建：几何 mock 必须挂
    // 在原型上（每个新节点继承），不能像前两个测试那样打在旧实例上。
    const geom = new WeakMap<object, { st: number }>()
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return 1500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return 500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.st ?? 0
      },
      set(this: HTMLElement, v: number) {
        geom.set(this, { st: v })
      },
    })
    try {
      const wrapper = mountView()
      await flushPromises()
      const scroll0 = wrapper.find('[data-testid="message-scroll"]').element as HTMLElement
      expect(scroll0.scrollTop).toBe(1500) // 初始列表落地 → 自动置底

      // 切会话（重新进入）→ 新会话列表落地后自动滚到底部
      vi.mocked(getMessages).mockResolvedValue(
        pageOf([textMsg('m1', '你好，世界'), textMsg('m2', '第二条')]),
      )
      await wrapper.setProps({ sessionId: 'sess-other' })
      await flushPromises()
      await flushPromises()
      const el = wrapper.find('[data-testid="message-scroll"]').element as HTMLElement
      expect(el).not.toBe(scroll0) // 容器随 loading 全屏态重建（行为契约）
      expect(el.scrollTop).toBe(1500) // 切会话初始置底

      // 上翻解锁
      el.scrollTop = 500 // 距底 500 ≥ 80 → 解锁
      el.dispatchEvent(new Event('scroll'))
      await flushPromises()
      expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
      // digest 新消息 → 5s trailing 刷新落地 → 解锁期不自动滚底
      vi.mocked(getMessages).mockResolvedValue(
        pageOf([textMsg('m1', '你好，世界'), textMsg('m2', '新消息'), textMsg('m3', '又一条')]),
      )
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
        sessionID: 'sess-other',
      })
      await vi.advanceTimersByTimeAsync(6_000)
      await flushPromises()
      expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(3)
      expect(el.scrollTop).toBe(500) // 不打扰：停留原位
      // 手动回底 → 锁底恢复；接下来的消息会继续自动跟底
      await wrapper.get('[data-testid="message-jump"]').trigger('click')
      await flushPromises()
      expect(el.scrollTop).toBe(1500)
      expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(false)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      // 清理原型覆盖，避免污染同文件其它测试
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTop
    }
  })

  it('rev-1 F3 竞态防御：锁底组新内容滚到新底；解锁组新内容停留原位（nextTick 回调复查 atBottom）', async () => {
    vi.useFakeTimers()
    // 同上一测试：切会话会重建容器 → prototype 级几何，各元素独立值。
    // 注：Vue scheduler 的 watch 回调与 nextTick 回调在同一微任务翻车内排
    // 队执行，测试环境无法在两者之间精确注入用户滚动事件（窗口不可分割）。
    // 竞态语义以下列二分验证：锁底组（新内容到达 → 滚到新底）与解锁组
    // （新内容到达 → 停留原位）。生产防御（rev-1 F1）为 nextTick 回调内
    // 复查 `atBottom` 才滚底——即使回调执行时用户已上滚解锁，也放弃滚底。
    const geom = new WeakMap<object, { sh: number; ch: number; st: number }>()
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.sh ?? 1500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.ch ?? 500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.st ?? 0
      },
      set(this: HTMLElement, v: number) {
        const g = geom.get(this) ?? { sh: 1500, ch: 500, st: 0 }
        geom.set(this, { ...g, st: v })
      },
    })
    try {
      const wrapper = mountView()
      await flushPromises()
      const el = wrapper.find('[data-testid="message-scroll"]').element as HTMLElement
      expect(el.scrollTop).toBe(1500) // 初始列表落地 → 自动置底

      // —— 锁底组：新内容撑高 → 自动滚到新底（F1 修复不破坏跟底）
      let resolveLocked!: (p: Page<MessageSkeleton>) => void
      vi.mocked(getMessages).mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (resolveLocked = resolve)),
      )
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
        sessionID: 'sess-abcdef123456',
      })
      await vi.advanceTimersByTimeAsync(5_000) // trailing 到期 → refresh 发起，fetch 挂起
      resolveLocked(pageOf([textMsg('m1', '你好，世界'), textMsg('m2', '第二条')]))
      geom.set(el, { sh: 2400, ch: 500, st: 1500 }) // 内容变多：scrollHeight 增长
      await flushPromises()
      expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(2)
      expect(el.scrollTop).toBe(2400) // 锁底 → 滚到新底部

      // —— 解锁组：上翻解锁后新内容到达 → 停留原位（回调已调度也放弃滚底）
      el.scrollTop = 500 // 解锁：距底 1400 ≥ 80
      el.dispatchEvent(new Event('scroll'))
      await flushPromises() // 响应式渲染刷新：jump 按钮依 computed 出现
      expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
      let resolveUnlocked!: (p: Page<MessageSkeleton>) => void
      vi.mocked(getMessages).mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (resolveUnlocked = resolve)),
      )
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
        sessionID: 'sess-abcdef123456',
      })
      await vi.advanceTimersByTimeAsync(5_000) // trailing 到期 → refresh 发起，fetch 挂起
      resolveUnlocked(
        pageOf([textMsg('m1', '你好，世界'), textMsg('m2', '第二条'), textMsg('m3', '又一条')]),
      )
      geom.set(el, { sh: 3200, ch: 500, st: 500 }) // 内容继续变多
      await flushPromises()
      expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(3)
      expect(el.scrollTop).toBe(500) // 解锁中 → 不滚底（F1 防御生效）
      expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true)
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTop
    }
  })

  it('rev-1 终判 F3（确定性窗口）：guard 冻结期解锁 → 释放后放弃滚底（删除复查必红）', async () => {
    vi.useFakeTimers()
    // 几何 stub 同款（prototype 级；本测试无 remount，但保持一致性）
    const geom = new WeakMap<object, { sh: number; ch: number; st: number }>()
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.sh ?? 1500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.ch ?? 500
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: HTMLElement) {
        return geom.get(this)?.st ?? 0
      },
      set(this: HTMLElement, v: number) {
        const g = geom.get(this) ?? { sh: 1500, ch: 500, st: 0 }
        geom.set(this, { ...g, st: v })
      },
    })
    try {
      vi.mocked(getMessages)
        .mockReset()
        .mockResolvedValue(pageOf([textMsg('m1', '你好，世界'), textMsg('m2', '第二条')]))
      const wrapper = mountView()
      await flushPromises()
      const el = wrapper.find('[data-testid="message-scroll"]').element as HTMLElement
      expect(el.scrollTop).toBe(1500) // 初始置底 → 锁底态

      // —— hold 模式：组件内 nextTick() 返回受控 deferred（guard 冻结）
      nextTickControl.mode = 'hold'
      nextTickControl.deferred = null

      let resolveNew!: (p: Page<MessageSkeleton>) => void
      vi.mocked(getMessages).mockImplementationOnce(
        () => new Promise<Page<MessageSkeleton>>((resolve) => (resolveNew = resolve)),
      )
      ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
        sessionID: 'sess-abcdef123456',
      })
      await vi.advanceTimersByTimeAsync(5_000) // trailing 到期 → refresh 发起
      resolveNew(
        pageOf([
          textMsg('m1', '你好，世界'),
          textMsg('m2', '第二条'),
          textMsg('m3', '又一条'),
          textMsg('m4', '第四条'),
        ]),
      )
      await flushPromises() // watcher 已执行：锁底确认 → nextTick() 冻结 → guard 挂在 deferred 上

      // 窗口建立铁证：watcher 确实调度了 guard（deferred 已被领取）
      expect(nextTickControl.deferred).not.toBeNull()

      // —— 竞态窗口内（guard 冻结中）：用户上滚解锁（1500-600-500=400 ≥ 80）
      el.scrollTop = 600
      el.dispatchEvent(new Event('scroll'))
      await flushPromises()
      expect(wrapper.find('[data-testid="message-jump"]').exists()).toBe(true) // atBottom=false

      // —— 释放 guard：复查 atBottom=false → 放弃滚底。
      // 回归区分力（构造性）：若删除组件内复查（回归 .then(scrollToBottom)），
      // 释放即执行 el.scrollTop = scrollHeight(1500) ≠ 600 → 断言必红。
      nextTickControl.deferred!.resolve()
      await flushPromises()
      expect(wrapper.findAll('[data-testid="message-item"]')).toHaveLength(4)
      expect(el.scrollTop).toBe(600) // 停留原位
      wrapper.unmount()
    } finally {
      nextTickControl.mode = 'auto'
      nextTickControl.deferred = null
      vi.useRealTimers()
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollTop
    }
  })
})

/* =========================================================================
 * B5b-3 终审 F2：file 链接点击 → FileViewer 生产消费通路（页面级）。
 * 链路：真实 markdown file 链接（renderer 开关开启产出 <a>）→ MessageView
 * 点击委托拦截（preventDefault，不发生浏览器原始 JSON 导航）→ FileViewer
 * （真实 getFileContent → detectApiMode → modeGet v3）→ fetch 规范
 * /slimapi/file/content?path=&v=3&directory= 请求。五分类逐例覆盖。
 * ======================================================================= */

describe('MessageView B5b-3 F2：file 链接点击 → FileViewer', () => {
  // stubEnv 无文件级复位（仅 unstubAllGlobals）——本 describe 内自复位。
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const ORIGIN = 'http://localhost:3000' // happy-dom 默认 origin（fileEndpointProbe 同源判定）
  const FILE_LINK_MD =
    '[打开文件](/slimapi/file/content?directory=%2Fwork&path=docs%2Fa.txt)'
  const VERSIONS_V3 = { current: 3, available: [3] }

  interface RecordedRequest {
    url: string
    headers: Record<string, string>
  }
  let calls: RecordedRequest[] = []

  function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
    return new Response(JSON.stringify(body), { status: init.status ?? 200 })
  }

  function installFileFetch(content: () => Response): void {
    calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          headers: (init?.headers as Record<string, string> | undefined) ?? {},
        })
        const path = url.split('?')[0]
        if (path === '/slimapi/versions') return jsonResponse(VERSIONS_V3)
        if (path === '/slimapi/file/content') return content()
        return jsonResponse({}, { status: 404 })
      }),
    )
  }

  function pathOf(url: string): string {
    return url.split('?')[0]
  }

  function queryOf(url: string): URLSearchParams {
    const i = url.indexOf('?')
    return new URLSearchParams(i === -1 ? '' : url.slice(i + 1))
  }

  /** 挂载含 file 链接的 assistant full 消息（真实 renderer 渲染 markdown）。 */
  async function mountWithFileLink(md: string = FILE_LINK_MD) {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([placeholderMsg('f1')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue({
      info: { id: 'f1', role: 'assistant', time: { updated: isoAgo(1_000) } },
      parts: [{ id: 'f1-p0', type: 'text', text: md }],
    })
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="message-expand"]').trigger('click')
    await flushPromises()
    return wrapper
  }

  /**
   * 点击 md 区锚点，返回 defaultPrevented 观测。
   * 观测点 = 组件根元素（VTU 默认挂脱离树，事件不达 document；根元素晚于
   * message-md 容器委托处理器收到冒泡，defaultPrevented 已定）。
   */
  async function clickFileAnchor(wrapper: ReturnType<typeof mountView>): Promise<boolean> {
    let defaultPrevented = false
    const observer = (e: Event) => {
      defaultPrevented = e.defaultPrevented
    }
    wrapper.element.addEventListener('click', observer)
    try {
      await wrapper.get('[data-testid="message-md"] a').trigger('click')
    } finally {
      wrapper.element.removeEventListener('click', observer)
    }
    return defaultPrevented
  }

  it('开关默认关闭：file 链接不渲染为可点击 <a>（现状维持，renderer gate）', async () => {
    const wrapper = await mountWithFileLink()
    expect(wrapper.find('[data-testid="message-md"] a').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('外链点击不拦截（无 file-panel，默认导航不被 preventDefault）', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink('[外部](https://example.com/x)')
    const prevented = await clickFileAnchor(wrapper)
    expect(prevented).toBe(false)
    expect(wrapper.find('[data-testid="file-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('text 分类：点击 → FileViewer 挂载 + 规范请求 + 无原始导航 + 文本预览', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink()
    installFileFetch(() => jsonResponse({ type: 'text', content: '文件内容 ABC' }))

    const prevented = await clickFileAnchor(wrapper)
    await flushPromises()

    expect(prevented).toBe(true) // preventDefault：不发生浏览器原始 JSON 导航
    expect(window.location.href).toBe(`${ORIGIN}/`) // 页面未跳转
    expect(wrapper.find('[data-testid="file-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('text')
    expect(wrapper.get('[data-testid="file-text"]').text()).toBe('文件内容 ABC')

    // 规范请求：modeGet v3 → /slimapi/file/content?path=…&v=3&directory=…
    const contentCall = calls.find((c) => pathOf(c.url) === '/slimapi/file/content')
    expect(contentCall).toBeDefined()
    expect(queryOf(contentCall!.url).get('directory')).toBe('/work')
    expect(queryOf(contentCall!.url).get('path')).toBe('docs/a.txt')
    expect(queryOf(contentCall!.url).get('v')).toBe('3')

    // 关闭面板卸载 FileViewer
    await wrapper.get('[data-testid="file-panel-close"]').trigger('click')
    expect(wrapper.find('[data-testid="file-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('图片分类：真 base64 png wire 形态 → data URL 预览', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink()
    installFileFetch(() =>
      jsonResponse({ type: 'binary', content: PNG_B64, encoding: 'base64', mimeType: 'image/png' }),
    )

    await clickFileAnchor(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('image')
    const img = wrapper.get('[data-testid="file-image"]')
    expect(img.attributes('src')).toBe(`data:image/png;base64,${PNG_B64}`) // 仅 data URL 白名单
    wrapper.unmount()
  })

  it('普通 binary（白名单外 svg）：不预览，提供下载按钮', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink()
    installFileFetch(() =>
      jsonResponse({
        type: 'binary',
        content: btoa('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        encoding: 'base64',
        mimeType: 'image/svg+xml',
      }),
    )

    await clickFileAnchor(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('download')
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('未知 metadata（缺失 mimeType）：fail-safe 降级提示，无预览无下载', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink()
    installFileFetch(() =>
      jsonResponse({ type: 'binary', content: btoa('raw-bytes'), encoding: 'base64' }),
    )

    await clickFileAnchor(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('unsupported')
    expect(wrapper.get('[data-testid="file-unsupported"]').text()).toContain('mimeType')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="file-image"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('413 response_too_large：错误提示 + 指引（非下载）', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const wrapper = await mountWithFileLink()
    installFileFetch(() =>
      jsonResponse(
        { code: 'response_too_large', message: 'response exceeds max_response_bytes' },
        { status: 413 },
      ),
    )

    await clickFileAnchor(wrapper)
    await flushPromises()

    expect(wrapper.get('[data-testid="file-viewer"]').attributes('data-state')).toBe('failed')
    const errText = wrapper.get('[data-testid="file-error"]').text()
    expect(errText).toContain('大小')
    expect(wrapper.find('[data-testid="file-download"]').exists()).toBe(false) // 413 非下载
    wrapper.unmount()
  })
})

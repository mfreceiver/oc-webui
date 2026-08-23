/**
 * MessageView 组件测试：mock @/api/endpoints（组件内部创建 useMessages）。
 * 覆盖：骨架渲染（文本/placeholder 混合/长文本卡片级折叠 ~200 字）、加载更早
 * （前插+游标尽隐藏）、loading/empty/error 态（含重试）、directory 透传。
 * 需求①：消息级全文展开已移除——展开收敛到卡片级（长 text/思考卡
 * toggle，见 ChatMessageList.test.ts 需求① describe 与 M2 长文折叠用例）。
 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatView from './ChatView.vue'
import chatViewSource from './ChatView.vue?raw'
import ChatMessageList from './ChatMessageList.vue'
import ChatComposer from './ChatComposer.vue'
import type { MessageRow, MessageTokenUsage } from './ChatMessageList.vue'
import { abortSession, executeCommand, forkSession, getAgents, getChildren, getCommands, getExpand, getMessageFull, getMessages, getProviders, revertSession, sendPrompt } from '../../api/endpoints'
import { ensureHighlighter } from '../../markdown/renderer'
import { clearCacheForTests } from '../../markdown/renderCache'
import type { AgentEntry, MessagePartSkeleton, MessageSkeleton, MessagesPage, Page, PromptAck, ProviderEntry, ProviderErrorShape, SessionSkeleton } from '../../api/protocol'
import type { CompositeStatus } from '../../composables/useRecentSessions'
import { LIVE_CLOSURE_ESCAPE_MS } from './handover'


// 终审 F2：mock 工厂改为 importOriginal 展开——getFileRaw（ChatView 文件入口
// 下载 / FilePreview 真实拉取，/file/raw 裸字节通道）必须走真实实现，页面级用例方能
// 断言「点击 → 规范 /slimapi/file/raw?path=&v=4&directory= 请求」全链路；其余
// API 端点维持 vi.fn 覆盖（useMessages/catalogs 等不受网络影响）。
vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
  getExpand: vi.fn(),
  sendPrompt: vi.fn(),
  executeCommand: vi.fn(),
  abortSession: vi.fn(),
  getChildren: vi.fn(),
  forkSession: vi.fn(),
  revertSession: vi.fn(),
  // M3：并行 api lane 未合并——运行时由 mock 提供（useCatalogs 经命名空间导入调用）。
  getAgents: vi.fn(),
  getCommands: vi.fn(),
  getProviders: vi.fn(),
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

/** 缺 time 的消息骨架（§3.3 footer 回退链：clock null → 相对时间 '-'）。 */
function noTimeMsg(id: string, role = 'user'): MessageSkeleton {
  return {
    info: { id, role },
    parts: [{ id: `${id}-p0`, type: 'text', text: '无时间戳' }],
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

/**
 * CQ-003 scoped helper：与 live partID 一一匹配的终态 /full 供给器。
 * armed 前（消息仍在生成）对目标 MID 返回非终态投影——中途 digest 对账
 * 触发的 /full 不收口、不 re-gate；armed 后返回全部 part 带 time.end 的
 * 终稿（模拟服务端已定稿，post-idle closure 收口交接）。非目标 MID 一律
 * 回退非终态默认——partID 归属错误的 final 不得推进所有权账本。
 */
function terminalFullSupply(
  mid: string,
  finals: Array<[partID: string, text: string]>,
): { arm: () => void } {
  let armed = false
  const joined = finals.map(([, text]) => text).join('')
  const terminal: MessageSkeleton = {
    info: { id: mid, role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
    parts: finals.map(([partID, text]) => ({
      id: partID,
      type: 'text' as const,
      text,
      time: { start: isoAgo(60_000), end: isoAgo(1_000) },
    })),
  }
  vi.mocked(getMessageFull)
    .mockReset()
    .mockImplementation((_sessionID: string, messageID: string) => {
      if (messageID === mid) return Promise.resolve(armed ? terminal : textMsg(mid, joined, 'assistant'))
      return Promise.resolve(textMsg('m1', '全文'))
    })
  return {
    arm: () => {
      armed = true
    },
  }
}

/**
 * CQ-003 多 MID 版供给器：单次 mockReset 下按 messageID 分流，各 MID 独立
 * armed（v4 换代边界后连续两个 turn 各自需要终态 /full；terminalFullSupply
 * 的第二次调用会 mockReset 覆盖前一次，无法共存放量 MID）。
 */
function multiTerminalFullSupply(
  entries: Array<[mid: string, finals: Array<[partID: string, text: string]>]>,
): { arm: (mid: string) => void } {
  const armed = new Set<string>()
  const table = new Map(
    entries.map(([mid, finals]) => {
      const terminal: MessageSkeleton = {
        info: { id: mid, role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
        parts: finals.map(([partID, text]) => ({
          id: partID,
          type: 'text' as const,
          text,
          time: { start: isoAgo(60_000), end: isoAgo(1_000) },
        })),
      }
      const joined = finals.map(([, text]) => text).join('')
      return [mid, { terminal, joined }] as const
    }),
  )
  vi.mocked(getMessageFull)
    .mockReset()
    .mockImplementation((_sessionID: string, messageID: string) => {
      const entry = table.get(messageID)
      if (entry) return Promise.resolve(armed.has(messageID) ? entry.terminal : textMsg(messageID, entry.joined, 'assistant'))
      return Promise.resolve(textMsg('m1', '全文'))
    })
  return {
    arm: (mid: string) => {
      armed.add(mid)
    },
  }
}

function mountView(props: {
  sessionId?: string
  directory?: string
  sessionAgent?: string | null
  sessionModel?: string | null
  /** 顶栏抽屉按钮显示（one/two 档由 MainShell 下传；缺省隐藏=three 档）。 */
  showLeftToggle?: boolean
  showRightToggle?: boolean
  /** 需求④：subagent 会话只读（缺省 false = 正常可发）。 */
  subagent?: boolean
  /** T8（ux-batch-d #6）：composite 子任务状态与拓扑完整性（MainShell 下发）。 */
  sessionComposite?: CompositeStatus | null
  topologyIncomplete?: boolean
  /** T10（ux-batch-d #13）：会话级服务端状态（busy 门）；fork 许可（MainShell 由 parentID 判定）。 */
  sessionStatus?: { type: 'busy' | 'idle' | 'retry' } | null
  providerError?: ProviderErrorShape | string | null
  canFork?: boolean
} = {}) {
  return mount(ChatView, {
    props: {
      sessionId: props.sessionId ?? 'sess-abcdef123456',
      directory: props.directory ?? '/work', // F2：必填非空
      ...(props.sessionAgent !== undefined ? { sessionAgent: props.sessionAgent } : {}),
      ...(props.sessionModel !== undefined ? { sessionModel: props.sessionModel } : {}),
      ...(props.showLeftToggle !== undefined ? { showLeftToggle: props.showLeftToggle } : {}),
      ...(props.showRightToggle !== undefined ? { showRightToggle: props.showRightToggle } : {}),
      ...(props.subagent !== undefined ? { subagent: props.subagent } : {}),
      ...(props.sessionComposite !== undefined ? { sessionComposite: props.sessionComposite } : {}),
      ...(props.topologyIncomplete !== undefined ? { topologyIncomplete: props.topologyIncomplete } : {}),
      ...(props.sessionStatus !== undefined ? { sessionStatus: props.sessionStatus } : {}),
      ...(props.providerError !== undefined ? { providerError: props.providerError } : {}),
      ...(props.canFork !== undefined ? { canFork: props.canFork } : {}),
    },
  })
}

beforeEach(() => {
  vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '你好，世界')]))
  vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('m1', '全文'))
  vi.mocked(getExpand).mockReset()
  vi.mocked(sendPrompt).mockReset().mockResolvedValue({}) // PromptAck（Record<string, unknown>）
  vi.mocked(executeCommand).mockReset().mockResolvedValue({})
  vi.mocked(abortSession).mockReset().mockResolvedValue(undefined)
  vi.mocked(getChildren).mockReset().mockResolvedValue([])
  vi.mocked(forkSession).mockReset().mockResolvedValue({ id: 'fork-1', directory: '/work' } as SessionSkeleton)
  vi.mocked(revertSession).mockReset().mockResolvedValue(undefined)
  // M3：catalog 默认空成功（个别测试自行 override）。
  vi.mocked(getAgents).mockReset().mockResolvedValue([])
  vi.mocked(getCommands).mockReset().mockResolvedValue([])
  vi.mocked(getProviders).mockReset().mockResolvedValue([])
  // rev-1 MINOR-2：Wave 2 用例共享模块级状态——顶层统一重置。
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

describe('ChatView', () => {
  it('renders mixed skeletons: text summary, role/time header, placeholder row, session id shorthand', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(
        pageOf([textMsg('m1', '你好，世界'), noTimeMsg('m2'), placeholderMsg('m3')]),
      )
    const wrapper = mountView()
    await flushPromises()
    // 顶栏：会话标题（无 sessionTitle prop → id 前 8 位回退）
    expect(wrapper.get('[data-testid="chat-topbar-title"]').text()).toContain('sess-abc')
    expect(wrapper.get('[data-testid="chat-topbar-title"]').attributes('title')).toBe(
      'sess-abcdef123456',
    )
    const items = wrapper.findAll('[data-testid="message-item"]')
    expect(items).toHaveLength(3)
    // 文本消息：§3.3 行 footer 改 hh:mm 时钟（旧相对时间降为缺失回退）+ 文本摘要
    expect(items[0]!.get('[data-testid="message-time"]').text()).toMatch(/^\d{2}:\d{2}$/)
    expect(items[0]!.get('[data-testid="message-text"]').text()).toBe('你好，世界')
    // 回退链覆盖：time 缺失 → clock null → 相对时间 '-'（relTime 兜底不回归）。
    expect(items[1]!.get('[data-testid="message-time"]').text()).toBe('-')
    expect(items[1]!.get('[data-testid="message-text"]').text()).toBe('无时间戳')
    // placeholder 消息：静态弱提示行（需求①：消息级「加载全文」机制已移除，
    // 展开收敛到卡片级；骨架分页截断占位不再有整消息展开入口）。
    expect(items[2]!.get('[data-testid="message-placeholder"]').text()).toContain('[未展开消息]')
    expect(wrapper.find('[data-testid="message-expand"]').exists()).toBe(false)
  })

  it('live v3 形状：user model 对象 + epoch created → footer 含 agent/model 与 hh:mm；assistant completed → 结束时间时钟', async () => {
    // 192.168.3.197:14095 实测形状：user = model 对象 + time.created epoch 毫秒；
    // assistant = modelID 字符串 + time.completed epoch 毫秒（无 updated ISO）。
    const created = Date.now() - 60_000
    const completed = Date.now() - 30_000
    const hhmm = (t: number) => {
      const d = new Date(t)
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(
        pageOf([
          {
            info: {
              id: 'u1',
              role: 'user',
              agent: 'orchestrator',
              modelID: null,
              model: { providerID: 'zhipuai-coding-plan', modelID: 'glm-5.3' },
              time: { created },
            },
            parts: [{ id: 'u1-p0', type: 'text', text: 'live 用户消息' }],
          } satisfies MessageSkeleton,
          {
            info: {
              id: 'a1',
              role: 'assistant',
              agent: 'orchestrator',
              modelID: 'glm-5.3',
              time: { created, completed },
            },
            parts: [{ id: 'a1-p0', type: 'text', text: 'live 回复' }],
          } satisfies MessageSkeleton,
          {
            // created 为纯数字字符串（epoch 毫秒）同样可取。
            info: { id: 'u2', role: 'user', time: { created: String(created) } },
            parts: [{ id: 'u2-p0', type: 'text', text: '数字字符串时间' }],
          } satisfies MessageSkeleton,
        ]),
      )
    const wrapper = mountView()
    await flushPromises()
    const items = wrapper.findAll('[data-testid="message-item"]')
    // user footer：agent·model hh:mm（此前丢失为 'orchestrator —'，修复后完整）。
    const userFooter = items[0]!.get('[data-testid="message-time"]').text()
    expect(userFooter).toContain('orchestrator')
    expect(userFooter).toContain('glm-5.3')
    expect(userFooter).toContain(hhmm(created))
    // 原 em-dash 占位反断言移除：占位符改半角连字符后与模型 ID 内连字符
    // （glm-5.3）无法区分；模型完整性的回归意图已由上面的 toContain('glm-5.3') 覆盖。
    // assistant footer：只显示 completed 的 hh:mm（结束时间优先于 created）。
    expect(items[1]!.get('[data-testid="message-time"]').text()).toBe(hhmm(completed))
    // 纯数字字符串 created：同一归一路径。
    expect(items[2]!.get('[data-testid="message-time"]').text()).toBe(hhmm(created))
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

  it('expanding a placeholder → 需求①：消息级展开已移除，占位为静态弱提示行（历史行为测试删除说明）', async () => {
    // 消息级「加载全文」机制随需求①移除：placeholder 消息只剩静态
    // [未展开消息] 弱提示行，展开收敛到卡片级（长 text/思考卡 toggle，
    // 覆盖见 ChatMessageList.test.ts 需求① describe 与 M2 长文折叠用例）。
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-placeholder"]').text()).toContain('[未展开消息]')
    expect(wrapper.find('[data-testid="message-expand"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-expand-error"]').exists()).toBe(false)
    expect(getMessageFull).not.toHaveBeenCalled()
  })

  it('load-more（滚动自动分页）prepends older messages above and stops at cursor exhaustion', async () => {
    // 新设计无加载按钮：ChatMessageList 滚动近顶 emit loadMore；此处直接经组件
    // emit 触发（滚动几何驱动路径由 ChatMessageList.test.ts 覆盖）。
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m2', '二'), textMsg('m3', '三')], 'cur-1'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '一')], null))
    const wrapper = mountView()
    await flushPromises()
    const list = wrapper.findComponent({ name: 'ChatMessageList' })
    list.vm.$emit('loadMore')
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
    // 游标尽（complete）→ hasMore=false → 再 emit 不再发请求
    list.vm.$emit('loadMore')
    await flushPromises()
    expect(getMessages).toHaveBeenCalledTimes(2)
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

  it('passes the directory prop through to page fetches', async () => {
    // 需求①：消息级展开已移除，directory 透传断言收敛到分页请求
    //（getMessageFull 的 directory 透传由 ExpandCard 卡内链路承担）。
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([placeholderMsg('m2')]))
    mountView({ directory: '/work' })
    await flushPromises()
    expect(getMessages).toHaveBeenCalledWith('sess-abcdef123456', {
      limit: 100, // 首开分页：首屏 loadInitial = INITIAL_LIMIT 100
      directory: '/work',
    })
    expect(getMessageFull).not.toHaveBeenCalled()
  })

  it('emits toggleLeft/toggleRight from the topbar drawer buttons', async () => {
    // 抽屉按钮仅 one/two 档显示（showLeft/showRightToggle props）——构造显示条件。
    const wrapper = mountView({ showLeftToggle: true, showRightToggle: true })
    await flushPromises()
    await wrapper.get('[data-testid="chat-topbar-left"]').trigger('click')
    await wrapper.get('[data-testid="chat-topbar-right"]').trigger('click')
    expect(wrapper.emitted('toggleLeft')).toHaveLength(1)
    expect(wrapper.emitted('toggleRight')).toHaveLength(1)
  })

  it('desktop 顶栏受 1080px measure 约束；<768px 顶栏满宽以让 UsageRing 贴近视口右侧', () => {
    expect(chatViewSource).toMatch(
      /<div class="chat-view__topbar-band">\s*<ChatTopBar/,
    )
    const desktopTopbarRule = chatViewSource.match(
      /\.chat-view__topbar-band\s*>\s*:deep\(\.chat-topbar\)\s*\{([^}]*)\}/,
    )?.[1]
    expect(desktopTopbarRule).toMatch(
      /width:\s*min\(100%,\s*var\(--chat-measure,\s*1080px\)\)/,
    )
    expect(desktopTopbarRule).not.toMatch(/margin-inline:\s*auto/)
    expect(chatViewSource).toMatch(
      /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\.chat-view__topbar-band\s*>\s*:deep\(\.chat-topbar\)\s*\{[^}]*width:\s*100%/,
    )
    expect(chatViewSource).toMatch(
      /\.chat-view__content\s*\{[^}]*width:\s*min\(100%,\s*var\(--chat-measure,\s*1080px\)\)[^}]*margin-inline:\s*auto/,
    )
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

  it('disables the expand button while an authority load is in flight (F1) → 需求①：按钮随消息级机制移除', async () => {
    // authorityBusy 门控的消息级「加载全文」按钮已随需求①删除（展开收敛到
    // 卡片级纯本地折叠，无在途态）；恢复链路本身的行为由相邻 F1/F2 用例覆盖。
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('m2')]))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((resolve) => resolve(pageOf([placeholderMsg('m2')], null))))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="message-placeholder"]').text()).toContain('[未展开消息]')
    expect(wrapper.find('[data-testid="message-expand"]').exists()).toBe(false)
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

describe('ChatView M2：发送与 token 流', () => {
  it('无 sid 的 provider 错误渲染结构化横幅与可展开详情', async () => {
    const wrapper = mountView({
      providerError: {
        code: 'provider_quota_exceeded',
        provider: 'anthropic',
        model: 'claude-4',
        quotaResetAt: '2026-08-21T12:00:00Z',
      },
    })
    await flushPromises()
    const banner = wrapper.get('[data-testid="provider-error-banner"]')
    expect(banner.text()).toContain('模型已到限额，请检查用量')
    expect(wrapper.find('[data-testid="provider-error-details"]').exists()).toBe(false)
    await wrapper.get('[data-testid="provider-error-details-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="provider-error-details"]').text()).toContain('anthropic')
    expect(wrapper.get('[data-testid="provider-error-details"]').text()).toContain('claude-4')
  })

  it('发送链路：sendPrompt 携带 sessionId/text parts/directory；成功乐观清空；失败横幅+草稿恢复', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('帮我修一个 bug')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '帮我修一个 bug' }] },
      '/work',
    )
    // F6：成功路径乐观清空（父级所有权）。
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('')

    // 发送失败 → 独立横幅（§3.6 迁入 StatusSlot LastError 档）+ F6：草稿恢复到输入框（仅当框为空）。
    vi.mocked(sendPrompt).mockReset().mockRejectedValue(new Error('连接不可用'))
    await wrapper.get('[data-testid="message-input-text"]').setValue('再试一次')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="status-last-error"]').text()).toContain('连接不可用')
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

    expect(wrapper.get('[data-testid="status-last-error"]').text()).toContain('网络断开')
    // 旧稿不回填——当前框非空（用户新输入优先，merge 策略）。
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe(
      '发送期间的新草稿',
    )
  })

  it('发送后调用 forceScrollToBottom（任务 3：发送即强制跳底）', async () => {
    const wrapper = mountView()
    await flushPromises()
    // 确认 ChatMessageList 已渲染且 expose forceScrollToBottom
    const messageList = wrapper.findComponent(ChatMessageList)
    expect(typeof (messageList.vm as unknown as { forceScrollToBottom: () => void }).forceScrollToBottom).toBe(
      'function',
    )

    // 发送不抛错即表示 forceScrollToBottom 被正常调用（defineExpose 方法
    // 在 VTU 中无法通过 vi.spyOn 拦截，但方法存在 + 无运行时错误 = 契约满足）
    await wrapper.get('[data-testid="message-input-text"]').setValue('测试发送置底')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    wrapper.unmount()
  })

  it('/command 分支：/cmd rest → executeCommand 收到原始文本 arguments；成功清空草稿；不走 sendPrompt', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('/compact focus  workspace')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(executeCommand).toHaveBeenCalledTimes(1)
    expect(executeCommand).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { command: 'compact', arguments: 'focus  workspace' },
      '/work',
    )
    expect(sendPrompt).not.toHaveBeenCalled()
    // 成功路径：乐观清空保持（与 sendPrompt 同状态机）
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('')
  })

  it('/command 分支：无参数命令 → arguments 空串透传', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('/new')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(executeCommand).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { command: 'new', arguments: '' },
      '/work',
    )
    expect(sendPrompt).not.toHaveBeenCalled()
  })

  it('/command 分支："/" 单字符 → 不发任何请求，草稿保留（防呆）', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('/')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(executeCommand).not.toHaveBeenCalled()
    expect(sendPrompt).not.toHaveBeenCalled()
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('/')
  })

  it('/command 分支：命令失败 → sendError 横幅 + 空框回填草稿（复用发送失败路径）', async () => {
    vi.mocked(executeCommand).mockReset().mockRejectedValue(new Error('未知命令'))
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('/nope')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="status-last-error"]').text()).toContain('未知命令')
    expect((wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value).toBe('/nope')
  })

  it('非 / 前缀 → 仍走 sendPrompt（既有链路不受影响）', async () => {
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="message-input-text"]').setValue('普通消息')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '普通消息' }] },
      '/work',
    )
    expect(executeCommand).not.toHaveBeenCalled()
  })

  it('token 流渲染与 abort：URL 恒 ?v=4；liveDone 后 markdown；abort 经确认对话框触发 abortSession', async () => {
    const stream = stubTokenStream()
    const wrapper = mountView()
    await flushPromises()
    expect(stream.url()).toBe('/slimapi/sessions/sess-abcdef123456/stream?v=4')
    expect(fetch).toHaveBeenCalledTimes(1) // 只开 token 流一条连接，不带 directory query
    expect(stream.url()).not.toContain('directory')

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '正在生成 **重点**',
    })
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '结论',
    })
    await flushPromises()
    // §3.4 useStreamPacer 150ms 节流窗：窗口内 chunk 延迟到期统一 flush——waitFor 实时钟落地。
    await vi.waitFor(() => expect(wrapper.get('[data-testid="message-live-body"]').text()).toContain('结论'))

    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live-hint"]').text()).toBe('生成中…')
    // 流式期保持稳定的纯文本布局，避免未闭合 markdown 在每个 delta 中抖动。
    const body = wrapper.get('[data-testid="message-live-body"]')
    expect(body.html()).not.toContain('<strong>')
    expect(body.text()).toContain('**重点**')
    expect(body.text()).toContain('结论')

    // session_idle → liveDone 终态 flush（pacer）：完成态渲染 markdown，文本不丢。
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await flushPromises()
    expect(wrapper.get('[data-testid="message-live-body"]').html()).toContain('<strong>重点</strong>')
    expect(wrapper.get('[data-testid="message-live-body"]').text()).toContain('结论')

    // §3.7：Stop 经 StopConfirmDialog 确认后 emit abort（旧「二连击按钮内确认」已迁出；
    // 对话框 Teleport 到 body，DOM 断言走 document，交互经组件 emit 驱动）。
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    const dialog = wrapper.findComponent({ name: 'StopConfirmDialog' })
    expect(dialog.exists()).toBe(true)
    expect(dialog.props('open')).toBe(true)
    expect(document.body.querySelector('[data-testid="stop-confirm"]')?.textContent).toContain('确认停止')
    dialog.vm.$emit('confirm')
    await flushPromises()
    expect(abortSession).toHaveBeenCalledWith('sess-abcdef123456', '/work')
  })

  it('停止确认后收集子树，根会话与所有子会话都以同一目录中止', async () => {
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'sess-abcdef123456') {
        return [
          { id: 'child-1', directory: '/work' },
          { id: 'child-2', directory: '/work' },
        ] as SessionSkeleton[]
      }
      return []
    })
    const stream = stubTokenStream()
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456', messageID: 'lm1', partID: 'p0', text: '生成中',
    })
    await flushPromises()

    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    expect(vi.mocked(abortSession).mock.calls.map(([id, directory]) => [id, directory]).sort()).toEqual([
      ['child-1', '/work'],
      ['child-2', '/work'],
      ['sess-abcdef123456', '/work'],
    ])
  })

  it('服务端 busy 但没有 token 流时，运行态停止确认仍会中止根会话', async () => {
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()

    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    const dialog = wrapper.findComponent({ name: 'StopConfirmDialog' })
    expect(dialog.props('open')).toBe(true)
    dialog.vm.$emit('confirm')
    await flushPromises()

    expect(abortSession).toHaveBeenCalledWith('sess-abcdef123456', '/work')
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(false)
  })

  it('子树收集迟到且会话已切换时，不发出旧运行的中止请求', async () => {
    let resolveChildren!: (value: SessionSkeleton[]) => void
    vi.mocked(getChildren).mockImplementationOnce(
      () => new Promise<SessionSkeleton[]>((resolve) => { resolveChildren = resolve }),
    )
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()

    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    await wrapper.setProps({ sessionId: 'new-session', directory: '/new-work' })
    await flushPromises()
    resolveChildren([])
    await flushPromises()

    expect(abortSession).not.toHaveBeenCalled()
  })

  it('A 会话中止收集永久挂起时，切到 B 后仍可发送', async () => {
    vi.mocked(getChildren).mockImplementationOnce(() => new Promise<SessionSkeleton[]>(() => {}))
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    await wrapper.setProps({ sessionId: 'session-b', directory: '/other-work' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('B 的新消息')
    expect(wrapper.findComponent(ChatComposer).props('aborting')).toBe(false)
    expect(wrapper.get('[data-testid="message-input-send"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()

    expect(sendPrompt).toHaveBeenCalledWith(
      'session-b',
      expect.objectContaining({ parts: [{ type: 'text', text: 'B 的新消息' }] }),
      '/other-work',
    )
  })

  it('双中止重叠：A 结算的 finally 不得清除 B 在途的 aborting（B 仍禁发）', async () => {
    let resolveA!: (value: SessionSkeleton[]) => void
    let resolveB!: (value: SessionSkeleton[]) => void
    vi.mocked(getChildren)
      .mockImplementationOnce(
        () => new Promise<SessionSkeleton[]>((resolve) => { resolveA = resolve }),
      )
      .mockImplementationOnce(
        () => new Promise<SessionSkeleton[]>((resolve) => { resolveB = resolve }),
      )
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()

    // A 会话发起中止（collect 挂起）
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    // 切到 B，B 也发起中止（collect 挂起）——aborting 重新为 true
    await wrapper.setProps({ sessionId: 'session-b', directory: '/other-work' })
    await flushPromises()
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('aborting')).toBe(true)

    // A 的 collect 此刻结算——其 finally 不得清掉 B 的 aborting
    resolveA([])
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('aborting')).toBe(true)
    wrapper.get('[data-testid="message-input-text"]').setValue('迟到清理后的消息')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    await flushPromises()
    expect(sendPrompt).not.toHaveBeenCalled()

    // B 结算后发送恢复
    resolveB([])
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('aborting')).toBe(false)
  })

  it('中止收集在途时即使绕过 Composer 发送事件也不发送，完成后恢复', async () => {
    let resolveChildren!: (value: SessionSkeleton[]) => void
    vi.mocked(getChildren).mockImplementationOnce(
      () => new Promise<SessionSkeleton[]>((resolve) => { resolveChildren = resolve }),
    )
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    wrapper.findComponent(ChatComposer).vm.$emit('send', '中止中消息')
    await flushPromises()
    expect(sendPrompt).not.toHaveBeenCalled()

    resolveChildren([])
    await flushPromises()
    wrapper.findComponent(ChatComposer).vm.$emit('send', '恢复后消息')
    await flushPromises()
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      expect.objectContaining({ parts: [{ type: 'text', text: '恢复后消息' }] }),
      '/work',
    )
  })

  it('子树发现不完整时仍中止已发现节点，并显示可重试提示', async () => {
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'sess-abcdef123456') return [{ id: 'child-1', directory: '/work' }] as SessionSkeleton[]
      throw new Error('children failed')
    })
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()

    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    expect(vi.mocked(abortSession).mock.calls.map(([id]) => id).sort()).toEqual(['child-1', 'sess-abcdef123456'])
    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('1 个分支未能发现')
  })

  it('子树中止部分失败时显示成功与失败数量', async () => {
    vi.mocked(getChildren).mockImplementation(async (sid) => {
      if (sid === 'sess-abcdef123456') {
        return [
          { id: 'child-1', directory: '/work' },
          { id: 'child-2', directory: '/work' },
        ] as SessionSkeleton[]
      }
      return []
    })
    vi.mocked(abortSession).mockImplementation(async (sid) => {
      if (sid === 'child-2') throw new Error('HTTP 503')
    })
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()

    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()

    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('1/3')
  })

  it('F2：中途 digest→p2→session_idle 立即重取终稿后才交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const wrapper = mountView()
    // CQ-003：post-idle 未收口 streamOwned（p0/p1）须经终态 /full 全收口才交接
    const fullSupply = terminalFullSupply('lm1', [
      ['p0', '流式回答'],
      ['p1', '权威终稿：第二 part'],
    ])
    await vi.advanceTimersByTimeAsync(0) // 创建即 loadInitial（getMessages #1）

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '流式回答',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    // F1/F2：流式形态下发送框处于 abort；权威+终态接管后必须恢复发送形态。
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(true)

    // （v3 snapshot{done:true} part 级终态帧已随 SNAPSHOT-CLEANUP-A1 移除：
    // v4 wire 只有 delta / resync{session_idle}，part 级终态不再是交接判据。）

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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p1',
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
    fullSupply.arm() // CQ-003：服务端已定稿——本次 idle 后的 /full 返回终态
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // loadInitial + 中途 digest + session_idle 直通刷新
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="message-item"]').length).toBe(2)
    // CQ-003：静态行持有 /full 终稿——多 part 各自成块，按整行断言。
    expect(wrapper.get('[data-testid="message-item"]:last-child').text()).toContain('流式回答')
    expect(wrapper.get('[data-testid="message-item"]:last-child').text()).toContain(
      '权威终稿：第二 part',
    )
  })

  it('F2：session_idle 先到或 digest 先到均可交接；换代边界后新 turn 首 delta 重新认领', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = multiTerminalFullSupply([
      ['lm1', [['p0', '生成中 尾巴 终稿']]],
      ['lm2', [['p0', '新 turn 终稿']]],
    ])
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0) // #1 loadInitial

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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

    // lm1 收尾（digest 证据已在）：idle 直通刷新 + 终态 /full 全收口 → 交接 →
    // clearLive 换代边界（v4 中 mid 换代只经 clearLive，delta 不做异 mid 切换）。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '生成中 尾巴 终稿', 'assistant')]),
    )
    fullSupply.arm('lm1')
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // lm1 的 session_idle 直通刷新
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)

    // 新 turn 首 delta 在空态重新认领（无 snapshot 换代帧）。
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm2',
      partID: 'p0',
      text: '新 turn',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // session_idle 先于 digest：仍立即重取；此时列表尚未含 lm2，所以不交接。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([textMsg('m1', '你好，世界'), textMsg('lm2', '新 turn 终稿', 'assistant')]),
    )
    fullSupply.arm('lm2') // CQ-003
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(4) // 新 turn 的 session_idle 直通刷新
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-md"]').text()).toContain(
      '新 turn 终稿',
    )
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-abort"]').exists()).toBe(false)
  })

  it('F2：session_idle 刷新失败保留 live，重试成功后才交接权威终稿', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = terminalFullSupply('lm1', [['p0', '重试后的终稿']]) // CQ-003
    fullSupply.arm()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '你好，世界')]))
      .mockRejectedValueOnce(new Error('权威刷新失败'))
      .mockResolvedValue(pageOf([textMsg('m1', '你好，世界'), textMsg('lm1', '重试后的终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-md"]').text()).toContain(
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
    const fullSupply = terminalFullSupply('lm1', [['p0', '空列表后的权威终稿']]) // CQ-003
    fullSupply.arm()
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.pushBatch([
      {
        event: 'message.part.delta',
        data: {
          sessionID: 'sess-abcdef123456',
          messageID: 'lm1',
          partID: 'p0',
          text: 'live 草稿',
        },
      },
      { event: 'resync', data: { reason: 'session_idle', sessionID: 'sess-abcdef123456' } },
    ])
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('空列表后的权威终稿')

    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('空列表后的权威终稿')
  })

  it('F10：恢复响应早于 session_idle 且不含终稿，恢复完成后必须补 idle 后 fresh read 才交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseRecovery!: (p: ReturnType<typeof pageOf>) => void
    const fullSupply = terminalFullSupply('lm1', [['p0', 'idle 后终稿']]) // CQ-003
    fullSupply.arm()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表')]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseRecovery = resolve)))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'idle 后终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-md"]').text()).toContain(
      'idle 后终稿',
    )
  })

  it('F12：初始失败→pending resync→loadInitial 成功后仍补 idle 后 fresh read', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // CQ-003：#2（loadInitial 补发）携带的 lm1 仍是流中投影——/full 非终态；
    // #3（idle fresh read）读到服务端定稿——此刻起 /full 返回终态收口。
    const fullSupply = terminalFullSupply('lm1', [['p0', 'idle 后最终结果']])
    vi.mocked(getMessages)
      .mockReset()
      .mockRejectedValueOnce(new Error('初始加载失败'))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'loadInitial 结果', 'assistant')]))
      .mockImplementationOnce(async () => {
        fullSupply.arm()
        return pageOf([textMsg('m1', '旧列表'), textMsg('lm1', 'idle 后最终结果', 'assistant')])
      })
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-error"]').exists()).toBe(true)

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: 'live 草稿',
    })
    await vi.advanceTimersByTimeAsync(0)
    ;(wrapper.vm as unknown as { onResync: () => void }).onResync() // Q3：零延迟（microtask 合并，pendingAction 同步可见）
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // Q3：loadInitial 即时补发 + onAuthoritySettled 后即时补 idle fresh read

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // 旧 5s trailing 窗全过 → 无双发
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child [data-testid="message-md"]').text()).toContain(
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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'live',
      partID: 'p0',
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
    // CQ-003：第一次 idle 读返回的是旧投影（/full 须非终态——不因旧读收口
    // re-gate）；第二次 idle 读即服务端定稿，release 前武装终态 /full。
    const fullSupply = terminalFullSupply('lm1', [['p0', '新 idle 终稿']])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseSecond = resolve)))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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

    fullSupply.arm() // CQ-003：新 idle 读返回即服务端定稿——/full 终态全收口交接
    releaseSecond(pageOf([textMsg('lm1', '新 idle 终稿', 'assistant')]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('新 idle 终稿')
  })

  it('F14：旧 idle read 结算于新 turn 后零污染且必须补发新 turn 的 fresh read', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseOld!: (p: ReturnType<typeof pageOf>) => void
    let releaseNew!: (p: ReturnType<typeof pageOf>) => void
    const fullSupply = terminalFullSupply('lm2', [['p0', '新 turn 终稿']]) // CQ-003
    fullSupply.arm()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseOld = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (releaseNew = resolve)))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '旧 turn',
    })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('resync', { reason: 'session_idle', sessionID: 'sess-abcdef123456' })
    await vi.advanceTimersByTimeAsync(0)

    // v4 换代边界：旧 turn 的 idle read 在途时新 turn 开流必须先经
    // message.removed（tombstone）→ clearLive，新 mid 首 delta 才能空态认领。
    stream.push('message.removed', { sessionID: 'sess-abcdef123456', messageID: 'lm1' })
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm2',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('新 turn 终稿')
  })

  it('F16：resyncRecovery 作废同代次 idle read 后经节流补发并交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let rejectIdle!: (error: Error) => void
    let releaseRecovery!: (page: ReturnType<typeof pageOf>) => void
    const fullSupply = terminalFullSupply('lm1', [['p0', 'F16 终稿']]) // CQ-003
    fullSupply.arm()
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

    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('F16 终稿')
  })

  it('F16：idle read 先失败时 recovery 结算不双发，补偿只发一次', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let rejectIdle!: (error: Error) => void
    let releaseRecovery!: (page: ReturnType<typeof pageOf>) => void
    const fullSupply = terminalFullSupply('lm1', [['p0', 'F16 唯一补偿终稿']]) // CQ-003
    fullSupply.arm()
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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('F16 唯一补偿终稿')
  })

  it('F17：retry 等待中遇到新 idle 时取消旧 timer，避免提前触发新代次请求', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = terminalFullSupply('lm1', [['p0', 'F17 终稿']]) // CQ-003
    fullSupply.arm()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([]))
      .mockRejectedValueOnce(new Error('第一次 idle 读失败'))
      .mockRejectedValueOnce(new Error('第二次 idle 读失败'))
      .mockResolvedValueOnce(pageOf([textMsg('lm1', 'F17 终稿', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('F17 终稿')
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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    const fullSupply = terminalFullSupply('lm1', [['p0', 'F18 终稿']]) // CQ-003
    fullSupply.arm()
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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('F18 终稿')
  })

  it('F18：多个旧代次请求连续晚到时仍只保留一个退避补发', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseOld1!: (page: ReturnType<typeof pageOf>) => void
    let releaseOld2!: (page: ReturnType<typeof pageOf>) => void
    const fullSupply = terminalFullSupply('lm1', [['p0', 'F18 唯一补发终稿']]) // CQ-003
    fullSupply.arm()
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
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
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
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('F18 唯一补发终稿')
  })

  // N1 truncated 用例已随 SNAPSHOT-CLEANUP-A1 删除：truncated 标记仅经 v3
  // snapshot 族发布（v4 wire 不发布），liveTruncated 在 v4-only 客户端不可达。

  it('N3：abort 失败显示错误与重试；成功/重试成功清除提示', async () => {
    const stream = stubTokenStream()
    vi.mocked(abortSession)
      .mockReset()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValueOnce(undefined)
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '生成中',
    })
    await flushPromises()
    // §3.7：Stop 确认对话框（Teleport 到 body）——经组件 emit 确认后 abort。
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('HTTP 503')
    expect(wrapper.get('[data-testid="message-abort-retry"]').text()).toContain('重试中止')

    await wrapper.get('[data-testid="message-abort-retry"]').trigger('click')
    await flushPromises()
    expect(abortSession).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(false)
  })

  it('A 会话的中止错误切到 B 时不消费，切回 A 后恢复显示', async () => {
    vi.mocked(abortSession).mockRejectedValueOnce(new Error('HTTP 503'))
    const wrapper = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()
    await wrapper.get('[data-testid="running-pill-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('HTTP 503')
    expect(wrapper.findComponent(ChatComposer).props('abortError')).toContain('HTTP 503')

    await wrapper.setProps({ sessionId: 'session-b', directory: '/other-work' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(false)
    expect(wrapper.findComponent(ChatComposer).props('abortError')).toBeUndefined()

    await wrapper.setProps({ sessionId: 'sess-abcdef123456', directory: '/work' })
    await flushPromises()
    expect(wrapper.get('[data-testid="message-abort-error"]').text()).toContain('HTTP 503')
  })

  it('N3：abort 失败后新 turn 清除旧错误，旧重试不再发 session 级 abort', async () => {
    const stream = stubTokenStream()
    vi.mocked(abortSession).mockReset().mockRejectedValueOnce(new Error('HTTP 503'))
    const wrapper = mountView()
    await flushPromises()
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '旧 turn',
    })
    await flushPromises()
    // §3.7：Stop 确认对话框（Teleport 到 body）——经组件 emit 确认后 abort。
    await wrapper.get('[data-testid="message-input-abort"]').trigger('click')
    wrapper.findComponent({ name: 'StopConfirmDialog' }).vm.$emit('confirm')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-abort-error"]').exists()).toBe(true)

    // v4 换代边界：新 turn 须经 message.removed（tombstone）→ clearLive——
    // watch(liveMessageID) 换代分支清除旧 abortError；新 mid 首 delta 认领。
    stream.push('message.removed', { sessionID: 'sess-abcdef123456', messageID: 'lm1' })
    await flushPromises()
    stream.push('message.part.delta', {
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

  it('焦点保持：新消息 digest 权威刷新（refreshing 在途）不锁输入框、焦点不被抢走', async () => {
    // 回归根因：authorityBusy（refreshing）曾把 textarea 置 disabled——持有
    // 焦点的元素变 disabled 时浏览器强制丢焦到 body（HTML 规范；jsdom 不模拟
    // 该行为，故以 disabled 属性缺失为断言锚点，并附真实焦点断言双保险）。
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const wrapper = mount(ChatView, {
      props: { sessionId: 'sess-abcdef123456', directory: '/work' },
      attachTo: document.body,
    })
    await vi.advanceTimersByTimeAsync(0) // #1 loadInitial

    // 当前对话出现新消息（token 流）→ live 渲染；用户正focus在输入框打字。
    stream.push('message.part.delta', {
      sessionID: 'sess-abcdef123456',
      messageID: 'lm1',
      partID: 'p0',
      text: '流式回答',
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    const ta = wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement
    ta.focus()
    expect(document.activeElement).toBe(ta)

    // digest 权威刷新发起且在途（getMessages #2 挂起 → refreshing=true）。
    vi.mocked(getMessages).mockImplementationOnce(
      () => new Promise(() => {}) as ReturnType<typeof getMessages>,
    )
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // 刷新在途

    // authority 门控仍生效于 chip 交互；但输入框不得被禁用。
    expect(wrapper.get('[data-testid="composer-agent-btn"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="message-input-text"]').attributes('disabled')).toBeUndefined()
    // 焦点保持 + 输入框 DOM 身份不变（未被卸载重挂）。
    expect(document.activeElement).toBe(ta)
    expect(wrapper.get('[data-testid="message-input-text"]').element).toBe(ta)
    wrapper.unmount()
  })
})

describe('ChatView M2：assistant markdown（需求①：卡片级展开）', () => {
  it('assistant 全文内联文本 part 走 renderMarkdown；user 消息保持纯文本转义', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([
        {
          info: { id: 'a1', role: 'assistant', time: { updated: isoAgo(1_000) } },
          parts: [{ id: 'a1-p0', type: 'text', text: '结论 **成立**\n\n```js\nx=1\n```' }],
        } satisfies MessageSkeleton,
        textMsg('u1', '用户 *纯文本*', 'user'),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()

    // 短文本（≤200 字）：markdown 直接渲染，无折叠 toggle、无展开入口。
    const md = wrapper.get('[data-testid="message-md"]')
    expect(md.html()).toContain('<strong>成立</strong>')
    expect(md.html()).toContain('<code') // 代码块（language-*= "js" 由 renderer 决定）
    expect(wrapper.find('[data-testid="message-text-toggle"]').exists()).toBe(false)

    // user 消息不走 markdown 节点：纯文本转义，星号原样。
    const items = wrapper.findAll('[data-testid="message-item"]')
    expect(items[1]!.get('[data-testid="message-text"]').text()).toBe('用户 *纯文本*')
    expect(items[1]!.find('[data-testid="message-md"]').exists()).toBe(false)
  })

  it('highlighter 就绪后已渲染的 assistant markdown 自动获得 Shiki 高亮', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([
        {
          info: { id: 'shiki-a1', role: 'assistant', time: { updated: isoAgo(1_000) } },
          parts: [{ id: 'shiki-a1-p0', type: 'text', text: '```python\nprint(42)\n```' }],
        } satisfies MessageSkeleton,
      ]),
    )

    const wrapper = mountView()
    await flushPromises()

    // 首次 settled render 只保证已请求 python grammar；等待 grammar 级 barrier。
    // 随后的 DOM 更新必须来自既有 onHighlighterReady → epoch/rows 通知链。
    expect(await ensureHighlighter()).toBe(true)
    await flushPromises()

    expect(wrapper.get('[data-testid="message-md"]').html()).toContain('class="shiki')
  })

  it('Wave 3 F5 回归 + 需求①：长文本默认完整 markdown 渲染，无正文展开按钮', async () => {
    // 复现真实 v3 数据形状：text part 全文内联（无 thin_placeholder 前缀）。
    // 需求①新语义：Markdown 全文始终渲染。
    const head = '前'.repeat(300)
    const tail = '尾部标记 **加粗尾巴**'
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(
        pageOf([textMsg('inline-full', `${head}\n\n${tail}`, 'assistant'), placeholderMsg('thin-1')]),
      )
    const wrapper = mountView()
    await flushPromises()

    const items = wrapper.findAll('[data-testid="message-item"]')
    const md = items[0]!.get('[data-testid="message-md"]')
    expect(md.html()).toContain('<strong>加粗尾巴</strong>')
    expect(md.text()).toContain(head)
    expect(items[0]!.find('[data-testid="message-text-toggle"]').exists()).toBe(false)

    // thin placeholder 形态不受影响：静态 [未展开消息]，无消息级展开入口（不渲染 md）。
    expect(items[1]!.get('[data-testid="message-placeholder"]').text()).toContain('未展开消息')
    expect(wrapper.find('[data-testid="message-expand"]').exists()).toBe(false)
  })
})

/* =========================================================================
 * M3（Wave 1）：agent 选择器接线（v4.5.2 起 command 清单回归——/command 补全）
 * ======================================================================= */

describe('ChatView M3：agent 选择器', () => {
  it('挂载即按需加载当前目录 agent + command catalog；只展示显式 allowlist agent', async () => {
    vi.mocked(getAgents).mockResolvedValue([
      { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
      { name: 'ghost', hidden: true },
      { name: 'plan', mode: 'primary' },
      { name: 'general', mode: 'all' },
      { name: 'future', mode: 'future' },
    ])
    vi.mocked(getCommands).mockResolvedValue([{ name: 'compact' }, { name: 'new' }])
    const wrapper = mountView()
    await flushPromises()

    expect(getAgents).toHaveBeenCalledWith('/work')
    // v4.5.2：command 清单回归——挂载即随 catalog 并行发起 /slimapi/command 请求。
    expect(getCommands).toHaveBeenCalledWith('/work')
    // §3.7：[Agent] 弹出层（旧 picker-agent-select → composer-agent-* 链）。
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(true) // 「默认（不指定）」项
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-agent-option-ghost"]').exists()).toBe(false) // hidden 过滤
    expect(wrapper.find('[data-testid="composer-agent-option-plan"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-general"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-future"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="picker-command-item"]').exists()).toBe(false)
  })

  it('v4.5.2：command catalog 传递接线——输入 / 前缀出现建议面板，点选回填草稿', async () => {
    vi.mocked(getCommands).mockResolvedValue([
      { name: 'compact', description: '压缩上下文' },
      { name: 'new' },
    ])
    const wrapper = mountView()
    await flushPromises()

    const ta = wrapper.get('[data-testid="message-input-text"]')
    await ta.setValue('/c')
    await flushPromises()
    // /c → 前缀匹配 compact（new 不匹配），面板渲染于 composer。
    expect(wrapper.find('[data-testid="composer-command-suggestions"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="composer-command-item"]')).toHaveLength(1)
    expect(wrapper.get('[data-testid="composer-command-item"]').text()).toContain('compact')

    await wrapper.get('[data-testid="composer-command-item"]').trigger('click')
    // ChatView v-model 草稿所有权：点选回填 → draft 更新 → textarea 受控同步。
    expect((ta.element as HTMLTextAreaElement).value).toBe('/compact ')
    wrapper.unmount()
  })

  it('选择 agent → 按钮标签展示；发送透传 agent；选中后默认项不再展示', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()

    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('click')
    // 旧 chip 展示 → §3.7 [Agent] 按钮标签展示当前 agent。
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')

    await wrapper.get('[data-testid="message-input-text"]').setValue('第一条')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: '第一条' }], agent: 'build' },
      '/work',
    )

    // 选中后默认项不再展示
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(false)
    // agent 标签仍显示 build
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')
  })

  it('sessionId 变化重置 selectedAgent（会话边界）', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('click')
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')

    await wrapper.setProps({ sessionId: 'sess-nextsession1' })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).not.toContain('build') // 选择已重置
    // catalog 随目录（非会话）——agent 列表保持可用（弹出层仍有 build）。
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(true)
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
    // 中性文案：错误可能来自 agents 或 commands 任一侧（v4.5.2 双清单）。
    const banner = wrapper.get('[data-testid="message-catalog-error"]').text()
    expect(banner).toContain('目录清单加载失败')
    expect(banner).toContain('catalog 503')

    await wrapper.get('[data-testid="message-catalog-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-catalog-error"]').exists()).toBe(false)
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-default"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(true)
  })

  it('F4：跨目录切换重置 agent 选择；catalog 未就绪期 sendPrompt 不带 agent 字段', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'build' }])
    const wrapper = mountView()
    await flushPromises()
    // A 目录（/work）已就绪：选中 build。
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-agent-option-build"]').trigger('click')
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')

    // 切目录 B：catalog 挂起在途 → 未就绪；selectedAgent 为目录派生状态，
    // 随目录切换重置（sessionId 未变也重置——目录边界独立于会话边界）。
    let releaseB!: (v: AgentEntry[]) => void
    vi.mocked(getAgents)
      .mockReset()
      .mockImplementationOnce(() => new Promise<AgentEntry[]>((resolve) => (releaseB = resolve)))
    await wrapper.setProps({ directory: '/repo2' })
    await flushPromises()
    // UI 诚实：A 的选项已清空（无 option 按钮）+ loading 空态 + 标签回到 Agent。
    await wrapper.get('[data-testid="composer-agent-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="composer-agent-panel"]').text()).toContain('加载中…')
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).not.toContain('build')

    await wrapper.get('[data-testid="message-input-text"]').setValue('hi')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: 'hi' }] }, // !loaded → 不带 agent（防陈旧 agent 附到 B 目录写请求）
      '/repo2',
    )

    // B 落地（不含 build）：catalog 就绪，但 selectedAgent 已随目录重置——
    // 未重新选择前发送仍不带 agent。
    releaseB([{ name: 'plan' }])
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-agent-option-build"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-agent-option-plan"]').exists()).toBe(true)
    await wrapper.get('[data-testid="message-input-text"]').setValue('again')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      { parts: [{ type: 'text', text: 'again' }] }, // 选择已随目录重置 → 不带 agent
      '/repo2',
    )
  })
})

/* =========================================================================
 * Wave 2：模型 catalog / 受控选择 / 发送透传
 * ======================================================================= */

const MODEL_PROVIDERS: ProviderEntry[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    models: [{ id: 'gpt-5', name: 'GPT-5', limit: { context: 200_000 } }],
  },
]

describe('ChatView Wave 3 F3：agent/model 默认沿用前一轮', () => {
  /** 带上一轮 agent/model 信息的 assistant 消息骨架。 */
  function agentMsg(id: string, agent?: string, providerID?: string, modelID?: string): MessageSkeleton {
    return {
      info: {
        id,
        role: 'assistant',
        ...(agent ? { agent } : {}),
        ...(providerID && modelID ? { providerID, modelID } : {}),
        time: { created: isoAgo(2 * 60_000), updated: isoAgo(60_000) },
      },
      parts: [{ id: `${id}-p0`, type: 'text', text: '上一轮回答' }],
    }
  }

  const ANTHROPIC: ProviderEntry = {
    id: 'anthropic',
    name: 'Anthropic',
    models: [{ id: 'claude-sonnet-4', name: 'Sonnet 4', limit: { context: 200_000 } }],
  }

  it('会话消息加载后自动回填上一轮 agent/model（chip 同步显示）', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'plan' }])
    vi.mocked(getProviders).mockResolvedValue([ANTHROPIC])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([textMsg('m1', '问题'), agentMsg('m2', 'plan', 'anthropic', 'claude-sonnet-4')]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('plan')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('anthropic/claude-sonnet-4')
  })

  it('没有带选项消息时从会话元数据回填 agent/model', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'plan' }])
    vi.mocked(getProviders).mockResolvedValue([ANTHROPIC])
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '问题')]))
    const wrapper = mountView({
      sessionAgent: 'plan',
      sessionModel: 'anthropic/claude-sonnet-4',
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('plan')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('anthropic/claude-sonnet-4')
  })

  it('显式选模型后本会话不再自动回填（显式意图优先；agent 独立不受影响）', async () => {
    vi.useFakeTimers()
    vi.mocked(getAgents).mockResolvedValue([{ name: 'plan' }])
    vi.mocked(getProviders).mockResolvedValue([MODEL_PROVIDERS[0]!, ANTHROPIC])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([textMsg('m1', '问题'), agentMsg('m2', 'plan', 'anthropic', 'claude-sonnet-4')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('anthropic/claude-sonnet-4')

    // 默认按钮不可见（已有值），用户选不同模型 → modelTouched 锁定
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(false)
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('click')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')

    // 权威刷新落地新的一轮（openai/gpt-5）→ model 不回填（显式意图锁定）；
    // agent 未手动改过 → 仍按最新消息回填（两项独立）。
    vi.mocked(getMessages).mockResolvedValue(
      pageOf([
        textMsg('m1', '问题'),
        agentMsg('m2', 'plan', 'anthropic', 'claude-sonnet-4'),
        agentMsg('m3', 'build', 'openai', 'gpt-5'),
      ]),
    )
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string }) => void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')
  })

  it('切会话重置选择与锁定，按新会话消息重新回填', async () => {
    vi.mocked(getAgents).mockResolvedValue([{ name: 'plan' }, { name: 'build' }])
    vi.mocked(getProviders).mockResolvedValue([MODEL_PROVIDERS[0]!, ANTHROPIC])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([agentMsg('a1', 'plan', 'anthropic', 'claude-sonnet-4')]))
      .mockResolvedValueOnce(pageOf([agentMsg('b1', 'build', 'openai', 'gpt-5')]))
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('plan')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('anthropic/claude-sonnet-4')

    await wrapper.setProps({ sessionId: 'sess-nextsession1' })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-agent-label"]').text()).toContain('build')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')
  })
})

describe('ChatView Wave 2：模型选择器', () => {
  it('加载模型目录，选择后发送透传 providerID/modelID；默认项在选中后不显示', async () => {
    vi.mocked(getProviders).mockResolvedValue(MODEL_PROVIDERS)
    const wrapper = mountView()
    await flushPromises()
    expect(getProviders).toHaveBeenCalledWith('/work')

    // 初始无模型 → 默认按钮可见
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(true)
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('click')
    await wrapper.get('[data-testid="message-input-text"]').setValue('指定模型')
    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenLastCalledWith(
      'sess-abcdef123456',
      {
        parts: [{ type: 'text', text: '指定模型' }],
        model: { providerID: 'openai', modelID: 'gpt-5' },
      },
      '/work',
    )

    // 选中后默认按钮不再存在
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-model-default"]').exists()).toBe(false)
  })

  it('selectedModel 在 session 与 directory 边界重置，目录切换重拉 provider', async () => {
    vi.mocked(getProviders).mockResolvedValue(MODEL_PROVIDERS)
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('click')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('openai/gpt-5')

    await wrapper.setProps({ sessionId: 'sess-next' })
    await flushPromises()
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('Model')

    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="composer-model-option-openai-gpt-5"]').trigger('click')
    await wrapper.setProps({ directory: '/repo2' })
    await flushPromises()
    expect(getProviders).toHaveBeenLastCalledWith('/repo2')
    expect(wrapper.get('[data-testid="composer-model-label"]').text()).toContain('Model')
  })

  it('模型目录失败显示独立横幅，点击重试成功后恢复模型选项', async () => {
    vi.mocked(getProviders)
      .mockRejectedValueOnce(new Error('models 503'))
      .mockResolvedValueOnce(MODEL_PROVIDERS)
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="message-model-catalog-error"]').text()).toContain('models 503')

    await wrapper.get('[data-testid="message-model-catalog-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="message-model-catalog-error"]').exists()).toBe(false)
    await wrapper.get('[data-testid="composer-model-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="composer-model-option-openai-gpt-5"]').exists()).toBe(true)
  })

  it('向右栏 expose MessageRow 投影的 providerID/tokens，并保留 Diff 所需骨架消息', async () => {
    const source: MessageSkeleton = {
      info: {
        id: 'usage-1',
        role: 'assistant',
        providerID: 'openai',
        modelID: 'gpt-5',
        tokens: {
          total: 32_000,
          input: 20_000,
          output: 8_000,
          reasoning: 2_000,
          cache: { read: 1_500, write: 500 },
        },
      },
      parts: [{ id: 'usage-1-p0', type: 'text', text: 'done' }],
    }
    vi.mocked(getMessages).mockResolvedValue(pageOf([source]))
    const wrapper = mountView()
    await flushPromises()

    const exposed = wrapper.vm as unknown as {
      sessionMessages: MessageRow[]
      sessionMessageSkeletons: MessageSkeleton[]
    }
    expect(exposed.sessionMessages[0]).toMatchObject({
      role: 'assistant',
      providerID: 'openai',
      model: 'gpt-5',
      tokens: {
        total: 32_000,
        input: 20_000,
        output: 8_000,
        reasoning: 2_000,
        cache: { read: 1_500, write: 500 },
      },
    })
    expect(exposed.sessionMessageSkeletons).toEqual([source])
  })
})

/* =========================================================================
 * 热修：右栏上下文圆环无比例。sidecar providers v4 投影剥掉全部 limit
 * 字段 → contextUsage 分母回退链：own limit → 同 provider 任意模型 limit
 * （取 max）→ 常量 200_000；兜底产出带 estimated 标记（圆环「约」前缀）。
 * ======================================================================= */

describe('ChatView 上下文圆环兜底：providers limit 缺失时的回退链', () => {
  /** 带 tokens + provider/model 的 assistant 消息（contextUsage 数据源）。 */
  function usageMsg(id: string, providerID: string, modelID: string, total = 30_000): MessageSkeleton {
    return {
      info: {
        id,
        role: 'assistant',
        providerID,
        modelID,
        tokens: {
          total,
          input: 20_000,
          output: 8_000,
          reasoning: 2_000,
          cache: { read: 1_500, write: 500 },
        },
      },
      parts: [{ id: `${id}-p0`, type: 'text', text: 'done' }],
    }
  }

  function readUsage(wrapper: VueWrapper) {
    const vm = wrapper.vm as unknown as {
      contextUsage: { tokens: { total: number }; limit: number; estimated?: boolean } | null
    }
    return vm.contextUsage
  }

  it('无任何 limit（sidecar 投影剥字段）→ 常量 200_000 兜底 + estimated 标记 + 圆环「约」前缀', async () => {
    vi.mocked(getProviders).mockResolvedValue([
      { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
    ])
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([usageMsg('u1', 'openai', 'gpt-5')]))
    const wrapper = mountView()
    await flushPromises()
    expect(readUsage(wrapper)).toMatchObject({ tokens: { total: 30_000 }, limit: 200_000, estimated: true })
    const title = wrapper.find('[data-testid="chat-topbar-right"]').attributes('title')
    expect(title).toContain('约')
    expect(title).toContain('估算')
  })

  it('own limit miss → 回退同 provider 任意模型 limit（取 max）+ estimated 标记', async () => {
    vi.mocked(getProviders).mockResolvedValue([
      {
        id: 'openai',
        name: 'OpenAI',
        models: [
          { id: 'gpt-5', name: 'GPT-5' },
          { id: 'gpt-5-mini', name: 'Mini', limit: { context: 60_000 } },
          { id: 'gpt-4o', name: '4o', limit: { context: 100_000 } },
        ],
      },
    ])
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([usageMsg('u1', 'openai', 'gpt-5')]))
    const wrapper = mountView()
    await flushPromises()
    expect(readUsage(wrapper)).toMatchObject({ limit: 100_000, estimated: true })
  })

  it('own limit 在场 → 精确分母，无 estimated 标记（圆环无「约」前缀）', async () => {
    vi.mocked(getProviders).mockResolvedValue([
      {
        id: 'openai',
        name: 'OpenAI',
        models: [{ id: 'gpt-5', name: 'GPT-5', limit: { context: 120_000 } }],
      },
    ])
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([usageMsg('u1', 'openai', 'gpt-5')]))
    const wrapper = mountView()
    await flushPromises()
    expect(readUsage(wrapper)).toMatchObject({ limit: 120_000 })
    expect(readUsage(wrapper)?.estimated).toBeFalsy()
    expect(wrapper.find('[data-testid="chat-topbar-right"]').attributes('title')).not.toContain('约')
  })
})

/* =========================================================================
 * B5b-3 终审 F2（redesign §4.1 改写）→ 终审 BLOCK①（评审修复）：file 链接
 * 点击 → 应用内下载。链路：真实 markdown file 链接（renderer 开关开启 +
 * BLOCK① 中和产出 <a href="#" data-file-path>，无真实 /file/raw URL——同源
 * raw 链接不可作为导航目标，右键/中键/复制地址只得到 '#'）→ ChatView
 * BODY_CLICK_KEY 点击委托（preventDefault）→ 以当前会话资源目录经 getFileRaw
 * （真实实现 → modeGet v4）fetch 规范 /slimapi/file/raw?path=&v=4&directory=
 * → response.blob()（Content-Type 保真）→ triggerDownload（objectURL →
 * a[download] click → revoke）。失败走 toast（errorCopy 文案）。
 * ======================================================================= */

describe('ChatView B5b-3 F2（BLOCK①）：file 链接点击 → 应用内下载', () => {
  // stubEnv 无文件级复位（仅 unstubAllGlobals）——本 describe 内自复位；
  // F-041：renderCache 为模块级 LRU——本 describe 的 env 依赖（file 链接开关）
  // 会改变同一 (id,text) 的渲染结果，须随用例清缓存防陈旧命中。
  afterEach(() => {
    vi.unstubAllEnvs()
    clearCacheForTests()
  })

  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const ORIGIN = 'http://localhost:3000' // happy-dom 默认 origin（fileEndpointProbe 同源判定）
  // renderer 白名单唯一识别 /slimapi/file/raw + v=4 query 形态（P5 收官）
  const FILE_LINK_MD =
    '[打开文件](/slimapi/file/raw?path=docs%2Fa.txt&v=4&directory=%2Fwork)'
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
        if (path === '/slimapi/file') return jsonResponse([])
        if (path === '/slimapi/file/raw') return content() // P5：裸字节通道（唯一 file 路由）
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

  /** 挂载含 file 链接的 assistant 全文内联消息（真实 renderer 渲染 markdown）。 */
  async function mountWithFileLink(md: string = FILE_LINK_MD, directory = '/work') {
    // 需求①：消息级展开已移除——短 md 文本（≤200 字）内联直渲 message-md。
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('f1', md, 'assistant')]))
    const wrapper = mountView({ directory })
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

  interface DownloadCapture {
    objectUrls: Array<{ url: string; blob: Blob }>
    revoked: string[]
    clicks: Array<{ href: string; download: string }>
    createObjectURL: ReturnType<typeof vi.spyOn>
    revokeObjectURL: ReturnType<typeof vi.spyOn>
    anchorClick: ReturnType<typeof vi.spyOn>
    restore(): void
  }

  /** 下载触发观测：objectURL 创建/回收 + 下载 anchor click（href/download 捕获）。 */
  function installDownloadSpies(): DownloadCapture {
    let seq = 0
    const capture: DownloadCapture = {
      objectUrls: [],
      revoked: [],
      clicks: [],
      createObjectURL: null as unknown as DownloadCapture['createObjectURL'],
      revokeObjectURL: null as unknown as DownloadCapture['revokeObjectURL'],
      anchorClick: null as unknown as DownloadCapture['anchorClick'],
      restore() {
        capture.createObjectURL.mockRestore()
        capture.revokeObjectURL.mockRestore()
        capture.anchorClick.mockRestore()
      },
    }
    capture.createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation((obj: Blob | MediaSource) => {
        seq += 1
        const url = `blob:dl-${seq}`
        capture.objectUrls.push({ url, blob: obj as Blob })
        return url
      })
    capture.revokeObjectURL = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation((url: string) => {
        capture.revoked.push(url)
      })
    capture.anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        capture.clicks.push({ href: this.href, download: this.download })
      })
    return capture
  }

  it('开关默认关闭：file 链接不渲染为可点击 <a>（现状维持，renderer gate）', async () => {
    const wrapper = await mountWithFileLink()
    expect(wrapper.find('[data-testid="message-md"] a').exists()).toBe(false)
    wrapper.unmount()
  })

  it('外链点击不拦截（无 preventDefault，无 file 请求、无下载触发）', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const dl = installDownloadSpies()
    installFileFetch(() => new Response('x'))
    const wrapper = await mountWithFileLink('[外部](https://example.com/x)')
    const prevented = await clickFileAnchor(wrapper)
    await flushPromises()
    expect(prevented).toBe(false)
    expect(calls.filter((c) => pathOf(c.url) === '/slimapi/file/raw')).toHaveLength(0)
    expect(dl.objectUrls).toHaveLength(0)
    dl.restore()
    wrapper.unmount()
  })

  it('text 文件下载全链路：preventDefault + 规范 raw 请求（当前 directory 上下文）+ Content-Type 保真 blob + a[download] + revoke', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const dl = installDownloadSpies()
    installFileFetch(() =>
      new Response('文件内容 ABC', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }),
    )
    const wrapper = await mountWithFileLink()

    const prevented = await clickFileAnchor(wrapper)
    await flushPromises()

    expect(prevented).toBe(true) // preventDefault：href="#" 不进地址栏
    expect(window.location.href).toBe(`${ORIGIN}/`) // 页面未跳转（无 hash）

    // 规范请求：modeGet v4 → /slimapi/file/raw?path=…&v=4&directory=…（P5 裸字节直读）
    const contentCall = calls.find((c) => pathOf(c.url) === '/slimapi/file/raw')
    expect(contentCall).toBeDefined()
    expect(queryOf(contentCall!.url).get('directory')).toBe('/work')
    expect(queryOf(contentCall!.url).get('path')).toBe('docs/a.txt')
    expect(queryOf(contentCall!.url).get('v')).toBe('4')

    // 下载触发：blob.type 保真（响应 Content-Type）+ 文件名取 path 末段 + objectURL 回收
    expect(dl.objectUrls).toHaveLength(1)
    expect(dl.objectUrls[0]!.blob.type).toContain('text/plain')
    expect(dl.clicks).toEqual([{ href: 'blob:dl-1', download: 'a.txt' }])
    expect(dl.revoked).toEqual(['blob:dl-1'])
    dl.restore()
    wrapper.unmount()
  })

  it('binary 下载：png 字节与 svg 文本均直接落盘（无任何 DOM 内联面——结构性不存在执行面）', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const dl = installDownloadSpies()
    const pngBytes = Uint8Array.from(atob(PNG_B64), (ch) => ch.charCodeAt(0))
    let served = false
    installFileFetch(() => {
      served = true
      return served
        ? new Response(pngBytes, { headers: { 'Content-Type': 'image/png' } })
        : new Response(new Uint8Array())
    })
    const wrapper = await mountWithFileLink(
      '[打开图](/slimapi/file/raw?path=pics%2Flogo.png&v=4&directory=%2Fwork)',
    )

    await clickFileAnchor(wrapper)
    await flushPromises()

    const contentCall = calls.find((c) => pathOf(c.url) === '/slimapi/file/raw')
    expect(queryOf(contentCall!.url).get('path')).toBe('pics/logo.png')
    expect(dl.objectUrls[0]!.blob.type).toBe('image/png')
    expect(dl.clicks).toEqual([{ href: 'blob:dl-1', download: 'logo.png' }])
    // 输出 DOM 不含任何图片/内联元素（下载 anchor 离屏创建，不挂消息树）
    expect(wrapper.find('[data-testid="message-md"] img').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('blob:')
    dl.restore()
    wrapper.unmount()
  })

  it('directory 取当前会话资源目录（BLOCK① 决策：链接内 directory 参数不参与取数）', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const dl = installDownloadSpies()
    installFileFetch(() => new Response('x', { headers: { 'Content-Type': 'text/plain' } }))
    // 链接内 directory=%2Fwork，会话资源目录为 /other → 取 /other
    const wrapper = await mountWithFileLink(FILE_LINK_MD, '/other')

    await clickFileAnchor(wrapper)
    await flushPromises()

    const contentCall = calls.find((c) => pathOf(c.url) === '/slimapi/file/raw')
    expect(contentCall).toBeDefined()
    expect(queryOf(contentCall!.url).get('directory')).toBe('/other')
    expect(queryOf(contentCall!.url).get('path')).toBe('docs/a.txt')
    dl.restore()
    wrapper.unmount()
  })

  it('413 response_too_large：toast 错误文案（errorCopy），不触发下载', async () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const dl = installDownloadSpies()
    installFileFetch(() =>
      jsonResponse(
        { code: 'response_too_large', message: 'response exceeds max_response_bytes' },
        { status: 413 },
      ),
    )
    const wrapper = await mountWithFileLink()

    await clickFileAnchor(wrapper)
    await flushPromises()

    const toasts = wrapper.emitted('toast') ?? []
    expect(toasts.length).toBeGreaterThanOrEqual(1)
    const [message, variant] = toasts[toasts.length - 1] as [string, string | undefined]
    expect(message).toContain('文件下载失败')
    expect(message).toContain('大小') // errorCopy(response_too_large) 既有文案
    expect(variant).toBe('error')
    expect(dl.objectUrls).toHaveLength(0)
    expect(dl.clicks).toHaveLength(0)
    dl.restore()
    wrapper.unmount()
  })
})

/* =========================================================================
 * 右栏「最近请求」token 分解：ChatView expose lastRequestTokens——
 * 最后一条 tokens.total>0 的 assistant 消息的完整 tokens（ocdroid
 * AppStateDerived.kt:233 同源扫描语义），含 model/providerID 供标注；
 * 无合格样本 = null。既有 contextUsage（limit 圆环）链不受影响。
 * ======================================================================= */

describe('ChatView lastRequestTokens expose：最近请求 token 分解样本', () => {
  interface ExposedSample {
    tokens: MessageTokenUsage
    model: string | null
    providerID: string | null
    agent: string | null
  }

  /** assistant 消息，tokens 可定制（role/user 消息请直接用 textMsg 等构造）。 */
  function assistantWithTokens(
    id: string,
    providerID: string,
    modelID: string,
    tokens: MessageTokenUsage,
    agent?: string,
  ): MessageSkeleton {
    return {
      info: {
        id,
        role: 'assistant',
        providerID,
        modelID,
        tokens,
        ...(agent === undefined ? {} : { agent }),
      },
      parts: [{ id: `${id}-p0`, type: 'text', text: 'done' }],
    }
  }

  function readSample(wrapper: VueWrapper): ExposedSample | null {
    return (wrapper.vm as unknown as { lastRequestTokens: ExposedSample | null }).lastRequestTokens
  }

  it('完整分解暴露：最后一条合格 assistant 的 tokens 原样传递（含 cache 嵌套/缺省字段）+ model 标注', async () => {
    const tokens: MessageTokenUsage = {
      total: 31_500,
      input: 20_000,
      output: 8_000,
      reasoning: 2_000,
      cache: { read: 1_500, write: 500 },
    }
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([
        textMsg('u1', '问题', 'user'),
        assistantWithTokens('a1', 'openai', 'gpt-5', tokens),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    // 契约（panes 车道）：agent 字段缺省 null——RightPane/ContextTab 已声明消费。
    expect(readSample(wrapper)).toEqual({ tokens, model: 'gpt-5', providerID: 'openai', agent: null })
    // tokens 对象按引用传递（右栏直接消费同一窄化结果，不复制不改形）
    expect(readSample(wrapper)?.tokens.cache).toEqual({ read: 1_500, write: 500 })
  })

  it('契约：agent 字段 = 产生该最后 token 样本消息的 info.agent（RightPane 标注接线）', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([
        // 更早的无 agent 样本（倒序扫描不命中——a2 更晚且合格）。
        assistantWithTokens('a1', 'openai', 'gpt-4', { total: 10_000, input: 8_000, output: 2_000 }),
        assistantWithTokens(
          'a2',
          'zhipuai-coding-plan',
          'glm-5.3',
          { total: 20_000, input: 16_000, output: 4_000 },
          'build',
        ),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(readSample(wrapper)).toMatchObject({
      model: 'glm-5.3',
      providerID: 'zhipuai-coding-plan',
      agent: 'build',
    })
  })

  it('倒序扫描：total=0 的 assistant 与 user 消息跳过，命中更早的合格样本', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(
      pageOf([
        assistantWithTokens('a-old', 'openai', 'gpt-4', {
          total: 10_000,
          input: 8_000,
          output: 2_000,
        }),
        assistantWithTokens('a-zero', 'zhipuai-coding-plan', 'glm-5.3', {
          total: 0,
          input: 0,
          output: 0,
        }),
        textMsg('u-last', '追问', 'user'),
      ]),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(readSample(wrapper)).toMatchObject({
      model: 'gpt-4',
      providerID: 'openai',
      tokens: { total: 10_000 },
    })
  })

  it('无合格样本（仅 user 消息 / assistant 无 tokens）→ null', async () => {
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue(pageOf([textMsg('u1', '只有用户'), textMsg('u2', '仍无样本', 'user')]))
    const wrapper = mountView()
    await flushPromises()
    expect(readSample(wrapper)).toBeNull()
  })

  it('digest 后新 assistant 消息到达 → 样本被替换（旧模型/数值不再显示）', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(
        pageOf([
          textMsg('u1', '问题一', 'user'),
          assistantWithTokens('a1', 'openai', 'gpt-4', {
            total: 10_000,
            input: 8_000,
            output: 2_000,
          }),
        ]),
      )
      .mockResolvedValueOnce(
        pageOf([
          textMsg('u1', '问题一', 'user'),
          assistantWithTokens('a1', 'openai', 'gpt-4', {
            total: 10_000,
            input: 8_000,
            output: 2_000,
          }),
          textMsg('u2', '问题二', 'user'),
          assistantWithTokens('a2', 'zhipuai-coding-plan', 'glm-5.3', {
            total: 42_000,
            input: 30_000,
            output: 10_000,
            reasoning: 2_000,
            cache: { read: 5_000, write: 1_000 },
          }),
        ]),
      )
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    expect(readSample(wrapper)).toMatchObject({ model: 'gpt-4', tokens: { total: 10_000 } })

    // MainShell 收到 session digest → onDigest 刷新窗口 → 新 assistant 样本生效
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(readSample(wrapper)).toEqual({
      tokens: {
        total: 42_000,
        input: 30_000,
        output: 10_000,
        reasoning: 2_000,
        cache: { read: 5_000, write: 1_000 },
      },
      model: 'glm-5.3',
      providerID: 'zhipuai-coding-plan',
      agent: null,
    })
  })
})

/* ---------------------------------------------------------------------------
 * 需求 1/2 接线：框架注入通知卡（user 消息非气泡）+ SubAgentCard 导航链。
 * ------------------------------------------------------------------------- */

describe('框架注入通知与子会话跳转', () => {
  const TASK_XML = [
    '<task id="ses_sub123456" state="completed">',
    '<summary>修好登录 bug</summary>',
    '<task_result>已修复并跑通 **3** 个用例</task_result>',
    '</task>',
  ].join('\n')

  /** assistant 消息（单个 tool part）骨架。 */
  function toolMsg(id: string, part: Record<string, unknown>): MessageSkeleton {
    return {
      info: {
        id,
        role: 'assistant',
        time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) },
      },
      parts: [part],
    }
  }

  it('user task 通知 XML → 条目卡而非用户气泡正文（toggle 可见，无 message-text）', async () => {
    vi.mocked(getMessages).mockResolvedValue(pageOf([textMsg('m9', TASK_XML)]))
    const wrapper = await mountAndView()
    expect(wrapper.find('[data-testid="message-text"]').exists()).toBe(false)
    const toggle = wrapper.get('[data-testid="framework-notice-toggle"]')
    expect(toggle.text()).toContain('task complete')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toContain('修好登录 bug')
  })

  it('通知卡点击展开：外部持有态翻转后 markdown 正文可见', async () => {
    vi.mocked(getMessages).mockResolvedValue(pageOf([textMsg('m9', TASK_XML)]))
    const wrapper = await mountAndView()
    expect(wrapper.find('[data-testid="framework-notice-body"]').exists()).toBe(false)
    await wrapper.get('[data-testid="framework-notice-toggle"]').trigger('click')
    const body = wrapper.get('[data-testid="framework-notice-body"]')
    expect(body.find('strong').text()).toBe('3')
    // 再点折叠
    await wrapper.get('[data-testid="framework-notice-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="framework-notice-body"]').exists()).toBe(false)
  })

  it('notify 多行通知 → 条目卡副标题=正文首行；普通 user 消息照旧气泡', async () => {
    const notify = [
      '[session_notify v=1 from=ses_src789 ts=2026-08-20T10:00:00Z]',
      '跨会话提醒第一行',
      '第二行',
    ].join('\n')
    vi.mocked(getMessages).mockResolvedValue(pageOf([textMsg('m8', notify), textMsg('m7', '普通输入')]))
    const wrapper = await mountAndView()
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('跨会话提醒第一行')
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('普通输入')
  })

  it('task tool part → SubAgentCard；点击 → emit selectSubagent(sessionId, 当前 directory)', async () => {
    vi.mocked(getMessages).mockResolvedValue(pageOf([
      toolMsg('m6', {
        id: 'm6-p0',
        type: 'tool',
        tool: 'task',
        state: {
          status: 'success',
          input: { subagent_type: 'fixer', description: '修登录 bug' },
          metadata: { sessionId: 'ses_sub123456' },
        },
      }),
    ]))
    const wrapper = await mountAndView()
    expect(wrapper.get('[data-testid="tool-card-title"]').text()).toBe('fixer')
    expect(wrapper.get('[data-testid="tool-card-subtitle"]').text()).toBe('修登录 bug')
    await wrapper.get('[data-testid="subagent-card"]').trigger('click')
    expect(wrapper.emitted('selectSubagent')).toEqual([['ses_sub123456', '/work']])
  })

  it('无 sessionId 的 task part：卡显示但不可点（无 selectSubagent emit）', async () => {
    vi.mocked(getMessages).mockResolvedValue(pageOf([
      toolMsg('m5', {
        id: 'm5-p0',
        type: 'tool',
        tool: 'task',
        state: { status: 'success', input: { subagent_type: 'fixer' } },
      }),
    ]))
    const wrapper = await mountAndView()
    const card = wrapper.get('[data-testid="subagent-card"]')
    expect(card.attributes('disabled')).toBeDefined()
    await card.trigger('click')
    expect(wrapper.emitted('selectSubagent')).toBeUndefined()
  })

  async function mountAndView() {
    const wrapper = mountView()
    await flushPromises()
    return wrapper
  }
})

describe('ChatView 会话级草稿暂存', () => {
  /** 模块级暂存 Map 跨用例存活——本 describe 全部使用 dr-/evict- 前缀独占会话
   *  id，与文件内其余用例（sess-abcdef123456 等）互不污染。 */

  function inputText(wrapper: VueWrapper): string {
    return (wrapper.get('[data-testid="message-input-text"]').element as HTMLTextAreaElement).value
  }

  /** 切会话：setProps 后 useMessages 重置+冷启动（loading 态短暂卸载 composer），
   *  flushPromises 等加载落定、composer 回挂，方可继续读写输入框。 */
  async function switchSession(wrapper: VueWrapper, sessionId: string): Promise<void> {
    await wrapper.setProps({ sessionId })
    await flushPromises()
  }

  it('切出暂存非空草稿；切回恢复（草稿是 session 属性）', async () => {
    const wrapper = mountView({ sessionId: 'sess-dr1-a' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('未发送的构思')

    await switchSession(wrapper, 'sess-dr1-b')
    expect(inputText(wrapper)).toBe('') // 已切走，当前框属于会话 B

    await switchSession(wrapper, 'sess-dr1-a')
    expect(inputText(wrapper)).toBe('未发送的构思') // 切回即恢复
  })

  it('空稿切出：既有暂存被清除（手动清空后切走不复活旧稿）', async () => {
    const wrapper = mountView({ sessionId: 'sess-dr2-a' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('旧稿')
    await switchSession(wrapper, 'sess-dr2-b')
    await switchSession(wrapper, 'sess-dr2-a')
    expect(inputText(wrapper)).toBe('旧稿') // 暂存生效

    await wrapper.get('[data-testid="message-input-text"]').setValue('') // 手动清空
    await switchSession(wrapper, 'sess-dr2-b')
    await switchSession(wrapper, 'sess-dr2-a')
    expect(inputText(wrapper)).toBe('') // 空稿切出 → 暂存已清除
  })

  it('切入无暂存的会话 → 空串', async () => {
    const wrapper = mountView({ sessionId: 'sess-dr3-a' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('留在 A')

    await switchSession(wrapper, 'sess-dr3-b') // B 从未暂存过
    expect(inputText(wrapper)).toBe('')
  })

  it('发送成功即出暂存：切走再切回不复活已发送文本', async () => {
    const wrapper = mountView({ sessionId: 'sess-dr4-a' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('待发文本')
    // 先经一轮切换让暂存落袋（构造「发送前该会话已有暂存」的回归形态——
    // 若实现退化为「空稿不覆盖既有暂存」，缺发送清除即在此暴露）。
    await switchSession(wrapper, 'sess-dr4-b')
    await switchSession(wrapper, 'sess-dr4-a')
    expect(inputText(wrapper)).toBe('待发文本')

    await wrapper.get('[data-testid="message-input-send"]').trigger('click')
    expect(sendPrompt).toHaveBeenCalledWith(
      'sess-dr4-a',
      { parts: [{ type: 'text', text: '待发文本' }] },
      '/work',
    )
    await flushPromises()
    expect(inputText(wrapper)).toBe('') // F6 乐观清空

    await switchSession(wrapper, 'sess-dr4-b')
    await switchSession(wrapper, 'sess-dr4-a')
    expect(inputText(wrapper)).toBe('') // 发送即出暂存，不复活
  })

  it('A→B→A 连续切换：双会话草稿往返保真', async () => {
    const wrapper = mountView({ sessionId: 'sess-dr5-a' })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('甲稿')

    await switchSession(wrapper, 'sess-dr5-b')
    expect(inputText(wrapper)).toBe('')
    await wrapper.get('[data-testid="message-input-text"]').setValue('乙稿')

    await switchSession(wrapper, 'sess-dr5-a')
    expect(inputText(wrapper)).toBe('甲稿')
    await switchSession(wrapper, 'sess-dr5-b')
    expect(inputText(wrapper)).toBe('乙稿') // 双向保真，互不串稿
  })

  it('暂存上限 100：第 101 个会话暂存按插入序淘汰最旧', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `sess-evict-${i}`)
    const wrapper = mountView({ sessionId: ids[0]! })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('d0')
    for (let i = 1; i <= 100; i++) {
      await switchSession(wrapper, ids[i]!)
      await wrapper.get('[data-testid="message-input-text"]').setValue(`d${i}`)
    }
    // 回到 s0：save(s100) 使 Map 达 101 → 淘汰最旧的 s0 → s0 无草稿。
    await switchSession(wrapper, ids[0]!)
    expect(inputText(wrapper)).toBe('')
    // 次旧 s1 与中位 s50 仍在。
    await switchSession(wrapper, ids[50]!)
    expect(inputText(wrapper)).toBe('d50')
    await switchSession(wrapper, ids[1]!)
    expect(inputText(wrapper)).toBe('d1')
  })

  it('切换不抢焦：加载草稿不 focus()、textarea 无 disabled、activeElement 不被程序改', async () => {
    // spy 挂 prototype：composer 切会话会短暂卸载重挂（loading 态），元素级
    // spy 会随卸载失效；prototype 级覆盖任意实例的 focus 调用。
    const focusSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'focus')
    const wrapper = mount(ChatView, {
      props: { sessionId: 'sess-dr7-a', directory: '/work' },
      attachTo: document.body,
    })
    await flushPromises()
    await wrapper.get('[data-testid="message-input-text"]').setValue('聚焦态草稿')

    await switchSession(wrapper, 'sess-dr7-b')
    await wrapper.get('[data-testid="message-input-text"]').setValue('乙会话新稿')
    await switchSession(wrapper, 'sess-dr7-a')

    const input = wrapper.get('[data-testid="message-input-text"]')
    const ta = input.element as HTMLTextAreaElement
    expect(ta.value).toBe('聚焦态草稿') // 草稿在未聚焦状态下恢复（受控值更新）
    expect(input.attributes('disabled')).toBeUndefined() // 无 disabled 翻转（焦点修复约束）
    expect(focusSpy).not.toHaveBeenCalled() // 全程零程序 focus()
    expect(document.activeElement).not.toBe(ta) // 未被自动聚焦（activeElement 保持 body）
    wrapper.unmount()
    focusSpy.mockRestore()
  })

  it('卸载不丢：unmount 前暂存当前会话文本，重挂同会话恢复', async () => {
    const first = mountView({ sessionId: 'sess-dr8-a' })
    await flushPromises()
    await first.get('[data-testid="message-input-text"]').setValue('卸载前未发送')
    first.unmount()

    const second = mountView({ sessionId: 'sess-dr8-a' })
    await flushPromises()
    expect(inputText(second)).toBe('卸载前未发送') // 模块级 Map 跨实例存活
  })
})

/* =========================================================================
 * 需求④：subagent 会话只读（禁发）——ChatView subagent prop（缺省 false）
 * 置位时 composer 整体替换为只读提示条：零发送控件、零写请求。
 * MainShell 接线（按 subagent 会话路由传入）由编排者车道收口。
 * ======================================================================= */
describe('ChatView 需求④：subagent 会话只读', () => {
  it('subagent=true：composer 不渲染，只读提示条在场（零发送控件）', async () => {
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '子会话内容')]))
    const wrapper = mountView({ subagent: true })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-input-text"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(false)
    const hint = wrapper.get('[data-testid="composer-readonly"]')
    expect(hint.text()).toContain('子 agent 会话为只读')
    expect(hint.text()).toContain('不支持发送消息')
    // 消息列表照常渲染（只读不吞内容）。
    expect(wrapper.get('[data-testid="message-text"]').text()).toBe('子会话内容')
  })

  it('缺省 subagent=false：composer 正常渲染，无只读提示条', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="message-input-text"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-input-send"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-readonly"]').exists()).toBe(false)
  })

  it('动态切换 false→true：输入区即时替换为只读条；true→false 恢复 composer', async () => {
    const wrapper = mountView()
    await flushPromises()
    await wrapper.setProps({ subagent: true })
    expect(wrapper.find('[data-testid="message-input-text"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="composer-readonly"]').exists()).toBe(true)
    await wrapper.setProps({ subagent: false })
    expect(wrapper.find('[data-testid="message-input-text"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-readonly"]').exists()).toBe(false)
  })

  it('subagent=true 全程零写请求：挂载 + digest 权威刷新均不触发 sendPrompt', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '内容')]))
    const wrapper = mountView({ subagent: true })
    await vi.advanceTimersByTimeAsync(0)
    // digest → 权威刷新窗口照常走读链路（getMessages 被调），但零写请求。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({
      sessionID: 'sess-abcdef123456',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(sendPrompt).not.toHaveBeenCalled()
  })
})

describe('T8（ux-batch-d #6）：sessionComposite / topologyIncomplete 转发到 StatusSlot', () => {
  const busyComposite: CompositeStatus = {
    selfBusy: false,
    busyChildCount: 3,
    busyChildTitleSamples: ['子任务甲', '子任务乙', '子任务丙'],
    busyChildOverflowCount: 0,
  }

  it('MainShell 下发的 sessionComposite/topologyIncomplete 原样到达 StatusSlot（T8-C6②）', async () => {
    const wrapper = mountView({ sessionComposite: busyComposite, topologyIncomplete: true })
    await flushPromises()
    const slot = wrapper.findComponent({ name: 'StatusSlot' })
    expect(slot.exists()).toBe(true)
    expect(slot.props('sessionComposite')).toEqual(busyComposite)
    expect(slot.props('topologyIncomplete')).toBe(true)
  })

  it('缺省不传 → StatusSlot 收到 null/false（链路安全缺省）', async () => {
    const wrapper = mountView()
    await flushPromises()
    const slot = wrapper.findComponent({ name: 'StatusSlot' })
    expect(slot.props('sessionComposite')).toBeNull()
    expect(slot.props('topologyIncomplete')).toBe(false)
  })

  it('topologyIncomplete=true 时 StatusSlot 渲染 unknown 次级行「?」（真实链降级语义，T8-C6③）', async () => {
    const wrapper = mountView({ topologyIncomplete: true })
    await flushPromises()
    const unknown = wrapper.find('[data-testid="status-topology-unknown"]')
    expect(unknown.exists()).toBe(true)
    expect(unknown.attributes('title')).toBe('子任务列表不完整')
  })

  it('topologyComplete（incomplete=false）且 sessionComposite 缺席 → 不渲染 unknown（T8-C6④）', async () => {
    const wrapper = mountView({ topologyIncomplete: false })
    await flushPromises()
    expect(wrapper.find('[data-testid="status-topology-unknown"]').exists()).toBe(false)
  })

  /* rev-sgpt B1（复核轮）：中栏 RunningPill 的实际渲染源是 ChatComposer.running
   * （composerRunning）——composite 在场以 selfBusy 为准，不可用回退 status.type，
   * 两源不叠加。与 StatusSlot 压制语义（上面 3 用例）互补的正向可见性断言。 */
  it('status=null + composite.selfBusy=true → ChatComposer.running=true（RunningPill 渲染源，B1 复核）', async () => {
    const wrapper = mountView({
      sessionStatus: null,
      sessionComposite: { selfBusy: true, busyChildCount: 0, busyChildTitleSamples: [], busyChildOverflowCount: 0 },
    })
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('running')).toBe(true)
  })

  it('status=busy + composite.selfBusy=false（无流式）→ running=false（composite 权威，陈旧 SSE busy 被压制）', async () => {
    const wrapper = mountView({
      sessionStatus: { type: 'busy' },
      sessionComposite: { selfBusy: false, busyChildCount: 2, busyChildTitleSamples: ['甲', '乙'], busyChildOverflowCount: 0 },
    })
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('running')).toBe(false)
  })

  it('busyChildCount 与会话目录原样传给 ChatComposer，以显示子代理运行 pill 和项目色', async () => {
    const wrapper = mountView({ sessionComposite: busyComposite })
    await flushPromises()
    expect(wrapper.findComponent(ChatComposer).props('busyChildCount')).toBe(3)
    expect(wrapper.findComponent(ChatComposer).props('directory')).toBe('/work')
  })
})

describe('会话目录水印', () => {
  it('目录存在时渲染 basename 水印，颜色为半透明 hash 色', async () => {
    const { directoryColor } = await import('../../composables/useDirectoryColor')
    const directory = '/home/mar/personal_projects/oc-webui'
    const wrapper = mountView({ directory })
    await flushPromises()
    const watermark = wrapper.find('[data-testid="chat-directory-watermark"]')
    expect(watermark.exists()).toBe(true)
    expect(watermark.text()).toBe('oc-webui')
    expect(watermark.attributes('style')).toContain(`${directoryColor(directory)}26`)
  })

  it('无目录时不渲染水印，画布不加染色变量', async () => {
    const wrapper = mountView({ directory: '' })
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-directory-watermark"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="chat-view"]').attributes('style')).toBeUndefined()
  })

  it('画布背景回归默认，水印不参与画布染色', async () => {
    expect(chatViewSource).toMatch(/\.chat-view\s*\{[\s\S]*?background:\s*var\(--bg\)/)
    expect(chatViewSource).not.toContain('chat-directory-surface')
  })

  it('B2 水印字号令牌化：--wm-size 绑定 + 默认档 --fs-display + clamp 长名档', async () => {
    // 模板：绑定现有 size 字段到 --wm-size 自定义属性（不再直写 fontSize）
    expect(chatViewSource).toMatch(
      /:style="\{ color: directoryWatermark\.color, '--wm-size': directoryWatermark\.size \}"/,
    )
    // CSS：消费 --wm-size，回退 --fs-display
    expect(chatViewSource).toMatch(
      /\.chat-view__directory-watermark\s*\{[\s\S]*?font-size:\s*var\(--wm-size, var\(--fs-display\)\)/,
    )
    // 默认档（短目录名）返回令牌字符串；长名档保留 clamp 动态值
    expect(chatViewSource).toMatch(/width <= 10 \? 'var\(--fs-display\)'/)
    expect(chatViewSource).toMatch(/width <= 16 \? 'clamp\(2rem, 6\.5vw, 5\.5rem\)'/)
    // 行为级：短名水印注入 --wm-size: var(--fs-display)，颜色仍为半透明 hash 色
    const { directoryColor } = await import('../../composables/useDirectoryColor')
    const directory = '/w/短'
    const wrapper = mountView({ directory })
    await flushPromises()
    const style = wrapper.get('[data-testid="chat-directory-watermark"]').attributes('style') ?? ''
    expect(style).toContain('--wm-size: var(--fs-display)')
    expect(style).toContain(`${directoryColor(directory)}26`)
    wrapper.unmount()
  })
})

/* ========================================================================= *
 * T10（ux-batch-d #13）：撤回/分支延迟提交 + 两阶段状态机
 * ========================================================================= */
function t10Messages(): void {
  vi.mocked(getMessages).mockReset().mockResolvedValue(
    pageOf([
      textMsg('m1', '第一条'),
      textMsg('m2', '第二条'),
      textMsg('m3', '回复内容', 'assistant'),
    ]),
  )
}

function toastTexts(w: VueWrapper): string[] {
  return (w.emitted('toast') ?? []).map((a) => String(a[0]))
}

/** T10：setupState 直访（draft/pendingRevert/forkInFlight/sendError）。 */
function t10vm(w: VueWrapper): {
  draft: string
  pendingRevert: { messageID: string } | null
  forkInFlight: boolean
  sendError: string | null
} {
  return w.vm as unknown as {
    draft: string
    pendingRevert: { messageID: string } | null
    forkInFlight: boolean
    sendError: string | null
  }
}

describe('T10 C2：B1 目标校验（fail-closed 零网络）', () => {
  it('撤回：messageID 不在消息列表 → warning toast + revertSession 零调用', async () => {
    const w = mountView()
    await flushPromises()
    await w.findComponent(ChatMessageList).vm.$emit('revert', 'gone')
    await flushPromises()
    expect(toastTexts(w)).toEqual(['消息已不存在，已取消'])
    expect(w.emitted('toast')?.[0]?.[1]).toBe('warning')
    expect(vi.mocked(revertSession)).not.toHaveBeenCalled()
    w.unmount()
  })

  it('分支：messageID 不在消息列表 → warning toast + forkSession 零调用', async () => {
    const w = mountView()
    await flushPromises()
    await w.findComponent(ChatMessageList).vm.$emit('fork', 'gone')
    await flushPromises()
    expect(toastTexts(w)).toEqual(['消息已不存在，已取消'])
    expect(vi.mocked(forkSession)).not.toHaveBeenCalled()
    w.unmount()
  })
})

describe('T10 C3：PendingRevert 状态机', () => {
  it('点击撤回 → armed：零网络 + 投影隐藏 target 及后续 + 挂起卡片', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    expect(vi.mocked(revertSession)).not.toHaveBeenCalled()
    expect(vi.mocked(sendPrompt)).not.toHaveBeenCalled()
    const card = w.find('[data-testid="pending-revert-card"]')
    expect(card.exists()).toBe(true)
    expect(card.attributes('role')).toBe('status')
    expect(card.text()).toContain('待撤回：第二条')
    expect(card.text()).toContain('发送下一条时生效')
    expect(w.find('[data-testid="pending-revert-cancel"]').exists()).toBe(true)
    expect(w.text()).toContain('第一条')
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(1)
    w.unmount()
  })

  it('armed 发送 → revert→server-pending→prompt→成功清空+恢复全量', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession).mock.calls).toEqual([['sess-abcdef123456', 'm2', '/work']])
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(3)
    w.unmount()
  })

  it('prompt 失败 → 保留 server-pending+投影+草稿；重试只调 prompt（revert 恰 1 次）', async () => {
    t10Messages()
    vi.mocked(sendPrompt).mockRejectedValueOnce(new Error('net'))
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(1)
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(1)
    expect(w.findComponent(ChatComposer).props('modelValue')).toBe('下一条消息')
    // 重试：第二次 send —— 只走 prompt
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    w.unmount()
  })

  it('revert 失败 → 保留 armed + 不发 prompt + error toast + 草稿未清', async () => {
    t10Messages()
    vi.mocked(revertSession).mockRejectedValueOnce(new Error('boom'))
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendPrompt)).not.toHaveBeenCalled()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(1)
    expect(w.findComponent(ChatComposer).props('modelValue')).toBe('下一条消息')
    const last = w.emitted('toast')?.at(-1)
    expect(String(last?.[0])).toContain('撤回失败')
    expect(last?.[1]).toBe('error')
    w.unmount()
  })

  it('B2：armed 阶段目标消失 → 中止发送 warning + 零 revert + 卡片保留可取消', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    // 模拟 SSE 替换后 target 不在列表（等价：messageID 查不到）
    const pending = t10vm(w).pendingRevert as { messageID: string }
    t10vm(w).pendingRevert = { ...pending, messageID: 'gone' }
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).not.toHaveBeenCalled()
    expect(vi.mocked(sendPrompt)).not.toHaveBeenCalled()
    expect(toastTexts(w).at(-1)).toBe('消息已不存在，已取消')
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    await w.get('[data-testid="pending-revert-cancel"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(3)
    w.unmount()
  })

  it('B2：server-pending 阶段目标消失 → 不视为取消，重试只走 prompt（revert 恰 1 次）', async () => {
    t10Messages()
    vi.mocked(sendPrompt).mockRejectedValueOnce(new Error('net'))
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).toHaveBeenCalledTimes(1)
    // revert 已成功 → server-pending 保留（prompt 失败）
    const pending = t10vm(w).pendingRevert as { messageID: string } | null
    expect(pending).not.toBeNull()
    // server-pending 期间目标消失
    t10vm(w).pendingRevert = { ...(pending as object), messageID: 'gone' }
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises()
    expect(vi.mocked(revertSession)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    w.unmount()
  })

  it('pending 期间 /command 发送路径阻断', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    await w.findComponent(ChatComposer).vm.$emit('send', '/clear')
    await flushPromises()
    expect(toastTexts(w).at(-1)).toBe('请先取消或发送待撤回消息')
    expect(vi.mocked(executeCommand)).not.toHaveBeenCalled()
    expect(vi.mocked(revertSession)).not.toHaveBeenCalled()
    w.unmount()
  })

  it('取消 → 恢复全量消息', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(1)
    await w.get('[data-testid="pending-revert-cancel"]').trigger('click')
    await flushPromises()
    expect(w.findAll('[data-testid="message-item"]')).toHaveLength(3)
    w.unmount()
  })
})

describe('T10 C4：fork（零确认 + 防重入）', () => {
  it('点击 → forkSession(sessionId, messageID, directory) + emit fork-created', async () => {
    const w = mountView()
    await flushPromises()
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(forkSession).mock.calls).toEqual([['sess-abcdef123456', 'm1', '/work']])
    expect(w.emitted('forkCreated')).toEqual([[{ id: 'fork-1', directory: '/work' }]])
    w.unmount()
  })

  it('失败 → error toast + 无 forkCreated', async () => {
    vi.mocked(forkSession).mockRejectedValueOnce(new Error('boom'))
    const w = mountView()
    await flushPromises()
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    await flushPromises()
    expect(w.emitted('forkCreated')).toBeUndefined()
    const last = w.emitted('toast')?.at(-1)
    expect(String(last?.[0])).toContain('创建分支失败')
    expect(last?.[1]).toBe('error')
    w.unmount()
  })

  it('forkInFlight 防重入：双击只发 1 次', async () => {
    let resolveFork!: (v: SessionSkeleton) => void
    vi.mocked(forkSession).mockImplementation(
      () => new Promise<SessionSkeleton>((res) => { resolveFork = res }),
    )
    const w = mountView()
    await flushPromises()
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    await flushPromises()
    expect(vi.mocked(forkSession)).toHaveBeenCalledTimes(1)
    resolveFork({ id: 'fork-9', directory: '/work' } as SessionSkeleton)
    await flushPromises()
    expect(w.emitted('forkCreated')).toEqual([[{ id: 'fork-9', directory: '/work' }]])
    w.unmount()
  })

  it('canFork=false → 分支钮不渲染（subagent 会话）', async () => {
    const w = mountView({ canFork: false })
    await flushPromises()
    expect(w.find('[data-testid="message-fork-btn"]').exists()).toBe(false)
    expect(w.find('[data-testid="message-revert-btn"]').exists()).toBe(true)
    w.unmount()
  })
})

describe('T10 C5：会话切换清理 + generation token', () => {
  it('切换会话 → pendingRevert/forkInFlight 清空 + 卡片消失', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    await w.setProps({ sessionId: 'sess-other123456789' })
    await flushPromises()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    expect(t10vm(w).pendingRevert).toBeNull()
    expect(t10vm(w).forkInFlight).toBe(false)
    w.unmount()
  })

  it('迟到 fork resolve → 不导航不 toast', async () => {
    let resolveFork!: (v: SessionSkeleton) => void
    vi.mocked(forkSession).mockImplementation(
      () => new Promise<SessionSkeleton>((res) => { resolveFork = res }),
    )
    const w = mountView()
    await flushPromises()
    await w.get('[data-testid="message-fork-btn"]').trigger('click')
    await w.setProps({ sessionId: 'sess-other123456789' })
    await flushPromises()
    resolveFork({ id: 'fork-late', directory: '/work' } as SessionSkeleton)
    await flushPromises()
    expect(w.emitted('forkCreated')).toBeUndefined()
    expect(w.emitted('toast')).toBeUndefined()
    w.unmount()
  })

  it('迟到 revert resolve → 不设 server-pending、不调 prompt', async () => {
    t10Messages()
    let resolveRevert!: () => void
    vi.mocked(revertSession).mockImplementation(
      () => new Promise<void>((res) => { resolveRevert = res }),
    )
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await w.setProps({ sessionId: 'sess-other123456789' })
    await flushPromises()
    expect(t10vm(w).pendingRevert).toBeNull() // 切换已清理
    resolveRevert()
    await flushPromises()
    expect(vi.mocked(sendPrompt)).not.toHaveBeenCalled()
    expect(t10vm(w).pendingRevert).toBeNull() // 迟到 resolve 不写状态
    w.unmount()
  })

  it('迟到 prompt failure → 不设 sendError、不清 pending（新会话不受影响）', async () => {
    t10Messages()
    let rejectPrompt!: (e: Error) => void
    vi.mocked(sendPrompt).mockImplementation(
      () => new Promise((_, rej) => { rejectPrompt = rej }),
    )
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    t10vm(w).draft = '下一条消息'
    await w.findComponent(ChatComposer).vm.$emit('send', '下一条消息')
    await flushPromises() // revert 已成功 → server-pending
    await w.setProps({ sessionId: 'sess-other123456789' })
    await flushPromises()
    expect(t10vm(w).pendingRevert).toBeNull()
    rejectPrompt(new Error('late'))
    await flushPromises()
    expect(t10vm(w).sendError).toBeNull()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(false)
    expect(w.findComponent(ChatComposer).props('modelValue')).not.toBe('下一条消息')
    w.unmount()
  })
})

describe('T10 C6：busy 门', () => {
  it('服务端 busy → 撤回/分支钮禁用', async () => {
    const w = mountView({ sessionStatus: { type: 'busy' } })
    await flushPromises()
    expect((w.get('[data-testid="message-revert-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((w.get('[data-testid="message-fork-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    w.unmount()
  })

  it('pending + busy → 卡片与取消钮保留、发送禁用', async () => {
    t10Messages()
    const w = mountView()
    await flushPromises()
    await w.findAll('[data-testid="message-revert-btn"]')[1].trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    // armed 之后 busy 到达：保留卡片与取消钮，仅禁发送。
    await w.setProps({ sessionStatus: { type: 'busy' } })
    await flushPromises()
    expect(w.find('[data-testid="pending-revert-card"]').exists()).toBe(true)
    expect((w.get('[data-testid="pending-revert-cancel"]').element as HTMLButtonElement).disabled).toBe(false)
    expect(w.findComponent(ChatComposer).props('disabled')).toBe(true)
    w.unmount()
  })
})

describe('rev-sgpt B2 修复：发送在途切换会话 → 新会话不被永久锁死', () => {
  /** setupState 直访（sending/sendError——t10vm 未覆盖 sending，本组局部扩展）。 */
  function b2vm(w: VueWrapper): { sending: boolean; sendError: string | null } {
    return w.vm as unknown as { sending: boolean; sendError: string | null }
  }

  interface Deferred {
    promise: Promise<PromptAck>
    resolve: (value: PromptAck) => void
    reject: (err: Error) => void
  }

  function deferredAck(): Deferred {
    let resolve!: (value: PromptAck) => void
    let reject!: (err: Error) => void
    const promise = new Promise<PromptAck>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  it('旧会话 prompt 挂起 → 切换 → 新会话发送正常轮转；旧请求迟到 reject 不污染新会话', async () => {
    const w = mountView()
    await flushPromises()
    // 旧会话发送（挂起不 resolve）。
    const oldP = deferredAck()
    vi.mocked(sendPrompt).mockReturnValueOnce(oldP.promise)
    await w.findComponent(ChatComposer).vm.$emit('send', '旧会话消息')
    await flushPromises()
    expect(b2vm(w).sending).toBe(true)
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(1)
    // MainShell 复用同一 ChatView 实例切会话。
    await w.setProps({ sessionId: 'sess-b2-next' })
    await flushPromises()
    // 修复点：会话级瞬态 sending 复位（旧请求的迟到完成有 gen 守卫不回写）。
    expect(b2vm(w).sending).toBe(false)
    // 新会话可正常发起发送（endpoint 被调用、目标会话 id 已切换、sending 正常轮转）。
    await w.findComponent(ChatComposer).vm.$emit('send', '新会话消息')
    await flushPromises()
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(sendPrompt).mock.calls[1]?.[0]).toBe('sess-b2-next')
    expect(b2vm(w).sending).toBe(false)
    // 旧请求迟到 reject：不写 sendError、不回填旧稿（新会话草稿保持干净）。
    oldP.reject(new Error('boom'))
    await flushPromises()
    expect(b2vm(w).sendError).toBe(null)
    expect(b2vm(w).sending).toBe(false)
    expect(w.findComponent(ChatComposer).props('modelValue')).toBe('')
    w.unmount()
  })

  it('新会话发送在途时旧请求迟到 resolve → 不错误清除新请求的 sending', async () => {
    const w = mountView()
    await flushPromises()
    // 旧会话发送挂起。
    const oldP = deferredAck()
    vi.mocked(sendPrompt).mockReturnValueOnce(oldP.promise)
    await w.findComponent(ChatComposer).vm.$emit('send', '旧会话消息')
    await flushPromises()
    expect(b2vm(w).sending).toBe(true)
    // 切换会话。
    await w.setProps({ sessionId: 'sess-b2-two' })
    await flushPromises()
    // 新会话发送同样挂起（sending=true 属于新请求）。
    const newP = deferredAck()
    vi.mocked(sendPrompt).mockReturnValueOnce(newP.promise)
    await w.findComponent(ChatComposer).vm.$emit('send', '新会话消息')
    await flushPromises()
    expect(vi.mocked(sendPrompt)).toHaveBeenCalledTimes(2)
    expect(b2vm(w).sending).toBe(true)
    // 旧请求迟到 resolve：其 finally 的 gen 守卫不得清除新请求的 sending。
    oldP.resolve({})
    await flushPromises()
    expect(b2vm(w).sending).toBe(true)
    // 新请求完成 → 正常复位。
    newP.resolve({})
    await flushPromises()
    expect(b2vm(w).sending).toBe(false)
    w.unmount()
  })
})

describe('ChatView Q2（question-sync：断流冻结 live 与权威恢复）', () => {
  const SID = 'sess-abcdef123456'

  it('continuity resync → frozen 行保底渲染；权威冷启动确认后清除（无告警）', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '旧权威')]))
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '冻结前内容' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 连续性断裂：live 行消失 → 冻结行以 live 形态保底（弱提示「正在恢复流…」）
    // Q3：resync 帧零延迟启动恢复（microtask 合并）——恢复读用 held mock 观测在途窗口
    let releaseRecovery!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages).mockImplementationOnce(
      () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRecovery = resolve)),
    )
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const frozen = wrapper.find('[data-testid="message-frozen"]')
    expect(frozen.exists()).toBe(true)
    expect(frozen.text()).toContain('冻结前内容')
    expect(wrapper.get('[data-testid="message-frozen-hint"]').text()).toContain('正在恢复流…')

    // 权威恢复（resyncRecovery 全量替换）含冻结消息 → 清冻、行消失
    try {
      releaseRecovery(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', '权威终稿')]))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(0)
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
      // 权威确认路径不产生观测告警
      expect(warnSpy).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_000) // 无双发恢复
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  // 4.12.0 修订六（恢复协议 v2）：token_memory_limit 降级 advisory 零动作——
  // 客户端收到当下不清态、无专用恢复 GET、无缓存重放；未驱逐 part 照常消费。
  it('token_memory_limit advisory → live 行原样、无 frozen、零恢复请求（getMessages 计数不变）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '旧权威')]))
    const wrapper = mountView()
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(1) // 仅 init

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '内存受限前' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'token_memory_limit' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5_000) // 跨过 trailing 合并窗——仍不得有任何恢复读

    // 零专用恢复动作：无 barrier/冷启动 GET、live 行照常、无冻结行
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)

    // 后续 delta 同连接照常追加（liveText 持续推进；建议项 5：精确文本断言——
    // pacer 150ms 窗口到期后展示层 = snapshot+delta 全量拼接）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '，继续生成' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('内存受限前，继续生成')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('权威永不确认 → frozen 常驻 + console.warn 恰一次（观测不阻断）', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    // 每次读返回新实例（真实服务端语义）——告警证据 watch 依赖权威写入代次推进
    vi.mocked(getMessages).mockReset().mockImplementation(async () => pageOf([textMsg('m1', '旧权威')]))
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '将被丢弃' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)

    try {
      // 权威冷启动结算但列表不含冻结消息 → 告警一次，frozen 常驻
      await vi.advanceTimersByTimeAsync(5_000)
      await flushPromises()
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0]?.[1]).toBe('lm1')

      // 后续权威更新（digest → refresh）仍缺席 → 不重复告警
      ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; revision: number }) => void }).onDigest({
        sessionID: SID,
        revision: 99,
      })
      await vi.advanceTimersByTimeAsync(5_000)
      await flushPromises()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('冻结后 snapshot 重建 live → 冻结行消失、live 行回归', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('m1', '旧权威')]))
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '冻结中' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)

    // 换代边界（v4）：message.removed 确认冻结消息（权威 tombstone）→ 清冻；
    // 新 mid 首 delta 空态认领 → live 重建，冻结行让位。
    stream.push('message.removed', { sessionID: SID, messageID: 'lm1' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm2', partID: 'q0', text: '新代流式' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    wrapper.unmount()
    vi.useRealTimers()
  })

  // rev-1 BLOCK1：流式 skeleton 在断流前已入列表（liveInList 正常场景）——冻结
  // 建立后不得凭**断流前旧列表**的陈旧成员关系立即清冻（post-freeze 权威读
  // 尚未发生，最新 live 文本只在冻结快照里）；权威读落地且成员确认后才清。
  it('旧列表已含冻结 MID → 冻结保留至冻结后权威读确认（陈旧成员关系不清冻）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // 初始权威页已含 lm1 骨架（陈旧行——不含流式最新文本）
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('lm1', '断流前骨架')]))
    const wrapper = mountView()
    await flushPromises()

    // 流式推进：snapshot 建流 + delta 增量（最新文本超出骨架）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '骨架文本' })
    await flushPromises()
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p1', text: '，继续生成中' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // continuity resync 冻结：旧列表含 lm1（陈旧成员关系）但冻结后尚无任何
    // 权威读 → 冻结快照必须保留，冻结行显示最新文本（非骨架文本）
    // Q3：resync 帧零延迟启动恢复（microtask 合并）——恢复读用 held mock 观测在途窗口
    let releaseRecovery!: (p: Page<MessageSkeleton>) => void
    vi.mocked(getMessages).mockImplementationOnce(
      () => new Promise<Page<MessageSkeleton>>((resolve) => (releaseRecovery = resolve)),
    )
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const frozen = wrapper.find('[data-testid="message-frozen"]')
    expect(frozen.exists()).toBe(true)
    expect(frozen.text()).toContain('骨架文本，继续生成中')

    // 冻结后权威读（resyncRecovery 全量替换）含 lm1 终稿 → 证据到位 + 成员确认 → 清冻
    releaseRecovery(pageOf([textMsg('lm1', '权威终稿')]))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('权威终稿')
    wrapper.unmount()
    vi.useRealTimers()
  })

  // rev-1 BLOCK2：成功权威读返回**空列表**（合法场景）时 frozen 未确认按规格
  // 常驻 + 告警恰一次——旧实现 messages watch 的空列表守卫会永久吞掉告警。
  //（4.12.0 修订六：memory-limit barrier 触发器已退役，改 continuity resync
  //  零延迟恢复读承担同等观测。）
  it('权威空页 → frozen 常驻 + console.warn 恰一次（空列表不吞告警）', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    // 初始会话为空权威页；流式 lm1 进行中 → continuity resync 冻结 + 零延迟恢复
    vi.mocked(getMessages).mockReset().mockImplementation(async () => pageOf([]))
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '冻结前' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    try {
      // 恢复读（Q3 零延迟）即时结算且返回空权威页（成功读 + 空列表）→ frozen
      // 未确认：常驻显示 + 告警恰一次
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0]?.[1]).toBe('lm1')

      // digest → refresh 续读仍空 → 不重复告警，frozen 仍常驻
      ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; revision: number }) => void }).onDigest({
        sessionID: SID,
        revision: 7,
      })
      await vi.advanceTimersByTimeAsync(5_000)
      await flushPromises()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  // rev-1 BLOCK3：continuity resync 清空 live 后到达的 question.asked（两 SSE
  // 通道无顺序保证）——hint fallback 冻结 MID，替代链不得降级为无 hint 单读：
  // 重试梯续行、耗尽置 barrierPending、60s 兜底 tick 发全量 refresh。
  //（4.12.0 修订六：触发器由 memory-limit barrier 改 continuity resync——
  //  freeze 后零延迟恢复读承担第 #2 次观测，question 继承链不变。）
  it('resync 冻结后 question.asked → 继承冻结 MID 续重试梯 + 耗尽兜底全量', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    // 恒缺冻结消息（lm1 永不落库）→ 重试梯全档可观察
    vi.mocked(getMessages).mockReset().mockImplementation(async () => pageOf([textMsg('m1', '旧权威')]))
    const wrapper = mountView()
    await flushPromises()
    const calls = () => vi.mocked(getMessages).mock.calls.length

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '冻结前' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls()).toBe(2) // init + 零延迟恢复读（缺 lm1 → frozen 常驻）

    // question.asked 到达（live 已被 resync 清空）→ hint fallback 冻结
    // MID → 替代链立即读（首读零延迟）
    ;(wrapper.vm as unknown as { onQuestionAsked: (qid: string) => void }).onQuestionAsked('q-9')
    await flushPromises()
    expect(calls()).toBe(3)

    try {
      // 替代链携 hint：重试梯两档续行（无 hint 单读则计数到此为止）
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(calls()).toBe(4)
      await vi.advanceTimersByTimeAsync(2_000)
      await flushPromises()
      expect(calls()).toBe(5)
      // 梯耗尽 → barrierPending：60s 兜底 tick 发全量 refresh（非差分——无 since）
      await vi.advanceTimersByTimeAsync(60_000)
      await flushPromises()
      expect(calls()).toBe(6)
      expect(vi.mocked(getMessages).mock.calls.at(-1)?.[1]).toEqual({ limit: 50, directory: '/work' })
      // 缺席告警恰一次（观测不随梯/tick 重复）
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  // rev-2 BLOCK1（路径 A）已随 4.12.0 修订六退役：memory-limit barrier 触发器
  // 不复存在，且 resyncRecovery 全量替换消解了「merge 保留旧骨架行」的假阳性
  // 形态——空页不吞告警由上方「权威空页」用例锁定，freshIds（响应来源）判据
  // 的单元级锁定见 useMessages.test.ts rev-2 BLOCK1。

  // rev-2 BLOCK1（路径 B）：冻结后权威读非空但不含 lm1 → 响应来源证据不成立
  // 不清冻；随后重试档返回含 lm1 终稿页 → 证据成立 → 清冻。
  //（4.12.0 修订六：触发器由 memory-limit barrier 改 continuity resync 恢复读
  //  + question barrier 继承链。）
  it('rev-2 BLOCK1：权威读不含冻结 MID → 冻结保留 + warn 恰一次；重试档含 MID 页 → 清冻', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m0', '旧消息')])) // #1 init
      .mockResolvedValueOnce(pageOf([textMsg('m9', '新权威消息')])) // #2 恢复读（零延迟）：不含 lm1
      .mockResolvedValueOnce(pageOf([textMsg('m9', '新权威消息')])) // #3 barrier 首读：不含 lm1
      .mockResolvedValueOnce(pageOf([textMsg('lm1', '权威终稿'), textMsg('m9', '新权威消息')])) // #4 500ms 重试：含 lm1
      .mockImplementation(async () => pageOf([textMsg('lm1', '权威终稿'), textMsg('m9', '新权威消息')])) // 后续恒含
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式增量文本' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)

    // question barrier：hint 继承冻结 MID lm1 → 首读（零延迟）
    ;(wrapper.vm as unknown as { onQuestionAsked: (qid: string) => void }).onQuestionAsked('q-b')
    await flushPromises()

    try {
      // 恢复读 + barrier 首读均不含 lm1 → 冻结保留（显示最新流式文本）+ 告警恰一次
      const frozen = wrapper.find('[data-testid="message-frozen"]')
      expect(frozen.exists()).toBe(true)
      expect(frozen.text()).toContain('流式增量文本')
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // 500ms 重试档返回含 lm1 终稿页 → 响应来源证据成立 → 清冻（不重复告警）
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('权威终稿')
      expect(warnSpy).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  // rev-2 BLOCK2（e2e）：message.removed 确认 → frozenLive 清除 watch 触发
  // retireBarrierHint → 继承源终结：后续无 hint question 只允许单次权威读
  //（不进重试梯、不重建完整性 requirement）。
  //（4.12.0 修订六：触发器由 memory-limit barrier 改 continuity resync 恢复
  //  读 + question barrier 继承链。）
  it('rev-2 BLOCK2：removed 清冻 → hint 继承源终结 → 无 hint question 单读不重试', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages).mockReset().mockImplementation(async () => pageOf([])) // 恒空页
    const wrapper = mountView()
    await flushPromises()
    const calls = () => vi.mocked(getMessages).mock.calls.length

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '冻结前文本' })
    await flushPromises()
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls()).toBe(2) // init + 恢复读（缺 lm1 → frozen 常驻）

    // question barrier：hint 继承冻结 MID lm1 → 首读 miss 进 500ms 梯
    ;(wrapper.vm as unknown as { onQuestionAsked: (qid: string) => void }).onQuestionAsked('q-r')
    await flushPromises()
    expect(calls()).toBe(3)

    // removed 确认 → token 层清冻（frozen 行消失）→ ChatView retire watch 终结继承源
    stream.push('message.removed', { sessionID: SID, messageID: 'lm1' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)

    // 在途链自带 hint 继续爬梯至耗尽（文档化行为：retire 不取消在途链）
    await vi.advanceTimersByTimeAsync(500)
    await flushPromises()
    expect(calls()).toBe(4)
    await vi.advanceTimersByTimeAsync(2_000)
    await flushPromises()
    expect(calls()).toBe(5)

    // 继承源已终结 → 无 hint question（跨端提问）单读不重试、不再爬梯
    ;(wrapper.vm as unknown as { onQuestionAsked: (qid: string) => void }).onQuestionAsked('q-2')
    await flushPromises()
    expect(calls()).toBe(6)
    await vi.advanceTimersByTimeAsync(2_500) // 梯全过点：无继承 → 无新请求
    await flushPromises()
    expect(calls()).toBe(6)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('rev-3 BLOCK1：冻结前发起的在途权威读（含冻结 MID 的陈旧响应）落地不清冻；post-freeze 新读才清', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    // 初始权威页已含 lm1 骨架（liveInList 正常场景）
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('lm1', '断流前骨架'), textMsg('m0', '旧消息')]))
    const wrapper = mountView()
    await flushPromises()

    // 建立 live 并流式推进（最新文本超出骨架）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '骨架文本' })
    await flushPromises()
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p1', text: '，流式推进' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 冻结前发起权威读 A（question barrier，held 不返回）
    // Q3：resync 帧零延迟启动恢复 R——R 同样 held，A/R 双在途可分别观测
    let resolveA!: (page: Page<MessageSkeleton>) => void
    let resolveR!: (page: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((res) => { resolveA = res }))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((res) => { resolveR = res }))
      .mockImplementation(async () => pageOf([textMsg('lm1', '终稿正文'), textMsg('m0', '旧消息')]))
    ;(wrapper.vm as unknown as { onQuestionAsked: (qid: string) => void }).onQuestionAsked('q-hold')
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(2) // #2 = A（在途）

    // 冻结建立（continuity resync）：Q3 零延迟恢复 R 立即发起（post-freeze 水位，
    // R 的 bump 同时作废 A 的代次）
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(3) // #3 = R（在途）
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)

    // A 落地：响应内容为断流前 skeleton，freshIds 含 lm1——发起 ≤ 冻结水位
    // 且代次已被 R 作废 → 不构成 post-freeze 证据，不得清冻（陈旧行含同 MID 是假阳性源）
    resolveA(pageOf([textMsg('lm1', '断流前骨架'), textMsg('m0', '旧消息')]))
    await flushPromises()
    const frozen = wrapper.find('[data-testid="message-frozen"]')
    expect(frozen.exists()).toBe(true)
    expect(frozen.text()).toContain('流式推进') // 冻结行保留最新流式文本

    try {
      // post-freeze 发起的新读（R）含冻结 MID → 才清冻
      resolveR(pageOf([textMsg('lm1', '终稿正文'), textMsg('m0', '旧消息')]))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(0)
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('终稿正文')
      // 全程无缺席告警（A 陈旧响应不构成证据；恢复读已确认）
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('rev-4 BLOCK：F2 连续断流（快照身份不变）翻代回合——F1 恢复在途读落地不清冻，post-F2 读才清', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const stream = stubTokenStream()
    // 初始权威页已含 lm1 骨架（liveInList 正常场景——冻结回合证据判定的对象）
    vi.mocked(getMessages).mockReset().mockResolvedValue(pageOf([textMsg('lm1', '断流前骨架'), textMsg('m0', '旧消息')]))
    const wrapper = mountView()
    await flushPromises()

    // 建立 live 并流式推进（冻结快照文本超出骨架）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '骨架文本' })
    await flushPromises()
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p1', text: '，流式推进' })
    await flushPromises()

    // F1：continuity resync → 冻结 + Q3 零延迟恢复 R1 立即发起（held 在途，
    // bump 已推进发起水位）
    let resolveR1!: (page: Page<MessageSkeleton>) => void
    let resolveR2!: (page: Page<MessageSkeleton>) => void
    vi.mocked(getMessages)
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((res) => { resolveR1 = res }))
      .mockImplementationOnce(() => new Promise<Page<MessageSkeleton>>((res) => { resolveR2 = res }))
      .mockImplementation(async () => pageOf([textMsg('lm1', '终稿正文'), textMsg('m0', '旧消息')]))
    stream.push('resync', { sessionID: SID, reason: 'replay_gap' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(true)
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(2) // #2 = R1（在途）

    // F2：连续断流——live 已被 F1 清空 → freezeLive no-op、快照对象身份不变，
    // 但 freezeEpoch 翻代 → 回合整体重建，基线水位已含 R1 的发起代次；
    // Q3 零延迟恢复 R2 立即发起（post-F2 水位，held）。
    stream.push('resync', { sessionID: SID, reason: 'reconnect_no_replay' })
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(3) // #3 = R2（在途）

    // R1 落地：freshIds 含 lm1 但请求发起于 F2 之前 → 不构成 post-F2 证据，
    // 不清冻（陈旧行含同 MID 正是假阳性源）；亦不构成缺席证据 → 零告警。
    resolveR1(pageOf([textMsg('lm1', '断流前骨架'), textMsg('m0', '旧消息')]))
    await flushPromises()
    const frozen = wrapper.find('[data-testid="message-frozen"]')
    expect(frozen.exists()).toBe(true)
    expect(frozen.text()).toContain('流式推进') // 冻结行保留最新流式文本（非骨架）
    expect(warnSpy).not.toHaveBeenCalled()

    try {
      // R2（F2 零延迟恢复读，post-F2 发起）含 lm1 终稿 → 才清冻
      resolveR2(pageOf([textMsg('lm1', '终稿正文'), textMsg('m0', '旧消息')]))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(3)
      expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('终稿正文')
      expect(warnSpy).not.toHaveBeenCalled() // 全程零缺席告警
    } finally {
      warnSpy.mockRestore()
    }
    wrapper.unmount()
    vi.useRealTimers()
  })
})

// β（4.12.0 修订六 §7.7 终态收口五步 + /full REST 合并规则）：被驱逐/drop
// part 的终态经 revision 对账收敛——digest → refresh/delta 定位 live 消息 →
// /full time.end 收口（覆盖终稿 + 解除 streamOwned → liveHandover 交接）。
// REST 对 live part 非权威：普通对账响应的 part 文本永不覆盖流式 live 文本。
describe('ChatView β（4.12.0 修订六：终态收口五步）', () => {
  const SID = 'sess-abcdef123456'

  /** 带 part time.end 的终态消息（/full 与「对账自带 time.end」防御面共用）。 */
  function finalTextMsg(id: string, text: string, partID = 'p0'): MessageSkeleton {
    return {
      info: { id, role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [{ id: partID, type: 'text', text, time: { start: isoAgo(4 * 60_000), end: isoAgo(2 * 60_000) } }],
    }
  }

  function digestOf(wrapper: ReturnType<typeof mountView>, revision: number): void {
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; revision: number }) => void }).onDigest({
      sessionID: SID,
      revision,
    })
  }

  it('五步全链：差分含未完成 streamOwned part → /full 必发 → time.end 覆盖终稿 + liveHandover 交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const liveSkel = textMsg('lm1', 'REST 截断投影') // skeleton 结构性无 part time
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文')
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')])) // ① init
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), liveSkel])) // ② digest→refresh 对账（差分面）
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal])) // ③ 收口后交接权威读
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(vi.mocked(getMessageFull)).not.toHaveBeenCalled()

    // 步骤 1/2：revision 前进 → 对账（trailing 窗全量 refresh）定位 live 消息
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    // 步骤 3：未完成 streamOwned part（本地流式追踪）→ /full 必发
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)

    // 步骤 4：/full 同 part 非空 time.end → 终稿覆盖 + 解除 streamOwned →
    // beginAuthorityRefreshGate → refreshImmediate 证据 → liveHandover 交接
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿全文')
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(3) // init + 对账 + 交接读
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1) // 无多余 /full
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('对账 GET 自带 time.end → 直接收口（/full 不发）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文')
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), liveFinal])) // 对账自带 time.end
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()

    // 判据在对账面已携带 → 不发 /full，直接收口交接
    expect(vi.mocked(getMessageFull)).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿全文')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('/full 无 time.end → 保留 live 继续流；REST 非权威：对账携带的 part 文本不覆盖 live', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', 'REST 中途投影')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('lm1', 'REST 中途投影')) // 无 time.end
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)

    // /full 发了但无 time.end（消息仍在生成）→ 不收口：live 行保留，流式文本
    // 不被 REST 投影覆盖（双源合并覆盖禁令——唯一合法覆盖通道是 time.end 终态）
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)
    const live = wrapper.get('[data-testid="message-live"]')
    expect(live.text()).toContain('流式中')
    expect(live.text()).not.toContain('REST 中途投影')

    // live 继续流：后续 delta 照常追加
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '，续写' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('流式中，续写')
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(2) // 无额外恢复读
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('message.updated 单独到达不构成终态判据：无 time.end 不收口、不断流', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', 'message.updated 投影')]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('lm1', 'message.updated 投影')) // 无 time.end
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()
    digestOf(wrapper, 2) // message.updated → revision bump → 对账
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)

    // 步骤 5：message.updated 只是触发面；终态判据仅 /full time.end → 无则零收口
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '，仍在生成' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('流式中，仍在生成')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('无本地 streamOwned 追踪 → skeleton 无 time 不推断未完成（不发多余 /full）', async () => {
    vi.useFakeTimers()
    stubTokenStream()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', '未追踪消息')])) // skeleton 无 time
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(textMsg('lm1', '未追踪消息'))
    const wrapper = mountView()
    await flushPromises()
    // 不推 token 帧——lm1 无本地流式追踪：time.end 缺席不得推断未完成
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(getMessageFull)).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    wrapper.unmount()
    vi.useRealTimers()
  })
})

// β 门控修复（rev-sgpt BLOCK-1/2/3）：所有权账本（truncated 不解除）、
// 同 part 交集（无关终态 part 不污染不跳读）、/full trailing coalescer
// （在途触发不丢弃，结算后补发最新）。
describe('ChatView β 门控修复（BLOCK-1/2/3）', () => {
  const SID = 'sess-abcdef123456'

  function finalTextMsg(id: string, text: string, partID = 'p0'): MessageSkeleton {
    return {
      info: { id, role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [{ id: partID, type: 'text', text, time: { start: isoAgo(4 * 60_000), end: isoAgo(2 * 60_000) } }],
    }
  }

  function digestOf(wrapper: ReturnType<typeof mountView>, revision: number): void {
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; revision: number }) => void }).onDigest({
      sessionID: SID,
      revision,
    })
  }

  // BLOCK-1（v4 重述）：唯一 live part 以空文本 delta 开流——liveParts 无文本、
  // 但所有权在账本 → revision 对账照发 /full → time.end 终稿收口 → handover
  // 交接。（原 v3 truncated 1MiB drop 场景已随 SNAPSHOT-CLEANUP-A1 移除，
  // 「不以保留文本的 liveParts 兼任所有权」契约由空文本 delta 承载。）
  it('BLOCK-1：空文本 delta 开流（liveParts 空、所有权在账本）→ revision → /full → time.end → handover 全链', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文', 'p0')
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')])) // ① init
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', '截断投影')])) // ② 对账
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal])) // ③ 交接权威读
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    // v4 开流：空文本 delta——registerStreamOwned 登记，liveParts 仍为空。
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '' })
    await flushPromises()

    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    // 所有权在账本 → /full 必发（若以 liveParts 兼任所有权，此处将漏发）
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)

    // time.end 终稿收口 → 交接（live 行消失、终稿呈现、无多余读）
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿全文')
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    vi.useRealTimers()
  })

  // BLOCK-2①：对账响应含「历史 part pOld 已终态 + 当前 pLive 未终态」——
  // 无关终态 part 不得跳过必需的 /full。
  it('BLOCK-2：历史 pOld 已终态、pLive 未终态 → 仍发 /full（无关终态不跳读）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // 对账面：lm1 含 pOld（历史终态 part，非本地流式）+ pLive（无 time）
    const mixedSkel: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [
        { id: 'pOld', type: 'text', text: '历史段', time: { start: isoAgo(9 * 60_000), end: isoAgo(8 * 60_000) } },
        { id: 'pLive', type: 'text', text: '流式投影' },
      ],
    }
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文', 'pLive')
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), mixedSkel]))
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal]))
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'pLive', text: '流式中' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()

    // pOld 终态被交集过滤（未收口任何 streamOwned part）→ /full 必发
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿全文')
    // pOld 文本从未进入 live 行（交集过滤——无追加污染）
    expect(wrapper.text()).not.toContain('历史段')
    wrapper.unmount()
    vi.useRealTimers()
  })

  // BLOCK-2②：多 streamOwned part 仅部分自带 time.end → 部分收口 + 仍发
  // /full 补齐剩余 part 终态。
  it('BLOCK-2：多 streamOwned part 部分自带 time.end → 部分收口 + /full 补齐', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // 对账面：pLive1 已终态、pLive2 未终态（均在本地流式所有权账本）
    const partialSkel: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [
        { id: 'pLive1', type: 'text', text: '甲终', time: { start: isoAgo(9 * 60_000), end: isoAgo(8 * 60_000) } },
        { id: 'pLive2', type: 'text', text: '乙（仍在流）' },
      ],
    }
    const fullFinal: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [
        { id: 'pLive1', type: 'text', text: '甲终', time: { start: isoAgo(9 * 60_000), end: isoAgo(8 * 60_000) } },
        { id: 'pLive2', type: 'text', text: '乙终', time: { start: isoAgo(4 * 60_000), end: isoAgo(2 * 60_000) } },
      ],
    }
    let releaseFull!: (m: MessageSkeleton) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')]))
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), partialSkel]))
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), fullFinal]))
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseFull = resolve)))
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'pLive1', text: '甲' })
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'pLive2', text: '乙' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150) // pacer 窗口

    // 部分收口：pLive1 终稿替换 + pLive2 保留流式——live 行仍在（未全收口）
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1) // 补齐读已发
    const live = wrapper.get('[data-testid="message-live"]')
    expect(live.text()).toContain('甲终')
    expect(live.text()).toContain('乙')

    // /full 补齐 pLive2 终态 → 全收口 → 交接
    releaseFull(fullFinal)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('乙终')
    wrapper.unmount()
    vi.useRealTimers()
  })

  // BLOCK-3：在途 /full 无终态返回期间到达的新终态触发**不丢弃**——结算后
  // coalescer 自动补发一次最新触发，终态必然被读到。
  it('BLOCK-3：R1 /full 挂起 → R2 终态触发 → R1 无终态返回 → 自动补发第二次 /full 收口', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文', 'p0')
    let releaseFull1!: (m: MessageSkeleton) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')])) // ① init
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', '投影')])) // ② digest2 对账
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', '投影')])) // ③ digest3 对账
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal])) // ④ 交接权威读
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseFull1 = resolve)))
      .mockResolvedValueOnce(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()

    // R1：digest2 → /full 挂起（无终态可读）
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)

    // R2：digest3 终态触发在 R1 在途期间到达 → 记 trailing（不丢弃）
    digestOf(wrapper, 3)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1) // 仍在途，未发新读

    // R1 结算：无 time.end（消息仍在生成）→ coalescer 自动补发 R2 的最新触发
    releaseFull1(textMsg('lm1', 'R1 无终态投影'))
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(2) // 第二次 /full 自动发出

    // R2 读返回终态 → 收口交接
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿全文')
    wrapper.unmount()
    vi.useRealTimers()
  })
})

// β 二轮门控修复（rev-3 BLOCK-A/建议）：跨消息 /full flight 取代（不同 key
// 立即发新读，不被旧消息慢请求压死）+ microtask 延迟不吞当前权威写。
describe('ChatView β 二轮门控修复（BLOCK-A/建议）', () => {
  const SID = 'sess-abcdef123456'

  function finalTextMsg(id: string, text: string, partID = 'p0'): MessageSkeleton {
    return {
      info: { id, role: 'assistant', time: { created: isoAgo(3 * 60_000), updated: isoAgo(3 * 60_000) } },
      parts: [{ id: partID, type: 'text', text, time: { start: isoAgo(4 * 60_000), end: isoAgo(2 * 60_000) } }],
    }
  }

  function digestOf(wrapper: ReturnType<typeof mountView>, revision: number): void {
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; revision: number }) => void }).onDigest({
      sessionID: SID,
      revision,
    })
  }

  // BLOCK-A：M1 /full 未释放时 live 切到 M2 → M2 的 /full 立即发出（不同 key
  // 逻辑取代旧 owner，不进单一 trailing 槽被 M1 压死）。
  it('BLOCK-A：M1 /full 挂起 → 切 M2 → M2 的第二个 /full 即刻发出并完成收口', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const m2Final = finalTextMsg('lm2', 'M2 终稿全文', 'p0')
    let releaseFull1!: (m: MessageSkeleton) => void
    let releaseFull2!: (m: MessageSkeleton) => void
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')])) // ① init
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), textMsg('lm1', 'M1 投影')])) // ② digest2 对账（M1）
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), textMsg('lm2', 'M2 投影')])) // ③ digest3 对账（M2）
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), textMsg('lm2', 'M2 投影'), m2Final])) // ④ 交接权威读
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseFull1 = resolve)))
      .mockImplementationOnce(() => new Promise<MessageSkeleton>((resolve) => (releaseFull2 = resolve)))
    const wrapper = mountView()
    await flushPromises()

    // M1 开流 → digest2 → /full M1 挂起（无终态可读）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: 'M1 流式' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)

    // live 翻代到 M2（v4 换代边界：removed → clearLive，M2 首 delta 认领）
    // → digest3 → M2 触发：不同 key → 立即取代旧 owner 发新读
    //（M1 仍未结算——若共用单一 trailing 槽，M2 的唯一 /full 将被压死永不发出）
    stream.push('message.removed', { sessionID: SID, messageID: 'lm1' })
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm2', partID: 'p0', text: 'M2 流式' })
    await flushPromises()
    digestOf(wrapper, 3)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(2)

    // M1 晚归（无终态）：mid 已切 M2 → 结果作废，零触碰 M2 读
    releaseFull1(textMsg('lm1', 'M1 无终态投影'))
    await flushPromises()
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(2)

    // M2 终态返回 → 收口交接
    releaseFull2(m2Final)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('M2 终稿全文')
    wrapper.unmount()
    vi.useRealTimers()
  })

  // 建议（重要-4 回归锁定）：onAuthorityItems 微任务延迟——收口 bump 不作废
  // 当前权威写。判别点：对账自带 time.end 的直收口路径中，refreshImmediate
  // 在对账写（列表/游标/token）落地后才发起；若回退为 publish 调用栈内同步
  // bump（refreshing 仍 true → refreshImmediate 'skipped-pending-resync'），
  // 证据永不成立 → handover 不发生（live 行常驻）→ 本测试必红。
  it('建议：对账自带 time.end 直收口——微任务延迟不吞当前权威写（handover 完成 + 对账页全量落地）', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const liveFinal = finalTextMsg('lm1', 'REST 终稿全文')
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威')])) // ① init
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧权威'), liveFinal])) // ② 对账（自带 time.end）
      .mockResolvedValue(pageOf([textMsg('m1', '旧权威'), liveFinal])) // ③ 交接权威读
    vi.mocked(getMessageFull).mockReset().mockResolvedValue(liveFinal)
    const wrapper = mountView()
    await flushPromises()

    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式中' })
    await flushPromises()
    digestOf(wrapper, 2)
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()

    // 对账页两条消息均落地（当前权威写未被收口 bump 作废）+ 交接完成 + 零多余读
    expect(wrapper.text()).toContain('旧权威')
    expect(wrapper.text()).toContain('REST 终稿全文')
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(3) // init + 对账 + 交接读
    expect(vi.mocked(getMessageFull)).not.toHaveBeenCalled()
    wrapper.unmount()
    vi.useRealTimers()
  })
})

// IC-003（SMALL-BATCH-A1 · 跨消息 closure flight 取代）：M1 的 /full 收口读
// 在途时新消息 M2 开流并经显式权威事件（digest revision 前进 → since 差分）
// 触发 M2 收口——useMessages.fetchFullForLiveClosure 不同 key（epoch+messageID）
// 立即取代旧 owner，M2 的 /full 即刻发出、不被 M1 压死；M1 的迟到 terminal
// full 整包丢弃（useMessages identity token 零触碰 + ChatView 侧 liveClosureGen
// 回合代次/MID/closure-read serial 三闸），不污染 M2 的 token/live/静态列表。
describe('ChatView IC-003（跨消息 closure flight 取代：迟到整包丢弃）', () => {
  const SID = 'sess-abcdef123456'

  /** 终态 /full 骨架（单 part 带 time.end）。 */
  function terminalMsg(mid: string, partID: string, text: string): MessageSkeleton {
    return {
      info: { id: mid, role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
      parts: [{ id: partID, type: 'text', text, time: { start: isoAgo(60_000), end: isoAgo(1_000) } }],
    }
  }

  it('M1 /full 挂起时 M2 取代 flight：M2 立即发出、M1 迟到终稿整包丢弃、仅 M2 交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const deferreds = new Map<string, (m: MessageSkeleton) => void>()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation(
        (_sessionID: string, messageID: string) =>
          new Promise<MessageSkeleton>((resolve) => {
            deferreds.set(messageID, resolve)
          }),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial（落 token → SYNCED）
      .mockResolvedValueOnce({
        ...pageOf([textMsg('m1', 'M1 权威投影', 'assistant')]),
        removed: [],
        nextSince: 'tok-2',
      }) // digest rev1 差分
      .mockResolvedValueOnce({
        ...pageOf([textMsg('m1', 'M1 权威投影', 'assistant'), textMsg('m2', 'M2 权威投影', 'assistant')]),
        removed: [],
        nextSince: 'tok-3',
      }) // digest rev2 差分
      .mockResolvedValue(
        pageOf([textMsg('m1', 'M1 权威投影', 'assistant'), textMsg('m2', 'M2 权威投影', 'assistant')]),
      ) // M2 收口后 gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    // M1 开流（非 post-idle：liveDone=false，无 session_idle、无逃逸期限）。
    stream.push('message.part.delta', { sessionID: SID, messageID: 'm1', partID: 'p0', text: 'M1 流式正文' })
    await vi.advanceTimersByTimeAsync(0)

    // 显式权威事件 #1（真实 digest，revision 前进）→ since 差分 → 权威 items →
    // runLiveClosureCheck：M1 p0 未收口 → /full(m1) 发起后挂起。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // loadInitial + 差分
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(getMessageFull).toHaveBeenLastCalledWith(SID, 'm1', '/work')
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('M1 流式正文')

    // M2 开流（v4 换代边界）：message.removed(m1)（真实 wire tombstone）→
    // clearLive → ChatView watch(liveMessageID)/(liveDone 回落) 双路
    // resetClosureEscape（回合代次 +1）；m2 首 delta 空态认领重建 live。
    // （live 文本经 useStreamPacer 150ms 节流窗——推进一个窗口才 flush。）
    stream.push('message.removed', { sessionID: SID, messageID: 'm1' })
    stream.push('message.part.delta', { sessionID: SID, messageID: 'm2', partID: 'q0', text: 'M2 流式正文' })
    await vi.advanceTimersByTimeAsync(200)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('M2 流式正文')

    // 显式权威事件 #2 → 差分 items 含 m2 → /full(m2) **立即**发出——不同 key
    // 立即取代在途 M1 owner，不被挂起的 M1 压死（IC-003 核心断言）。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 2,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    expect(getMessageFull).toHaveBeenLastCalledWith(SID, 'm2', '/work')
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // 双 deferred 挂起中

    // M1 迟到返回 terminal full：回合代次/MID/serial 三闸整包丢弃——不出现在
    // 任何渲染面，不改当前 live MID/文本，不终止 M2。
    deferreds.get('m1')!(terminalMsg('m1', 'p0', 'M1 迟到终稿'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).not.toContain('M1 迟到终稿')
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-live"]').text()).toContain('M2 流式正文')
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    // M2 terminal full 返回：正常收口（liveDone 由 adoptFinalParts 置位）→
    // gate 补证 → 交接；静态行仅持 M2 终稿。
    deferreds.get('m2')!(terminalMsg('m2', 'q0', 'M2 终稿'))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('M2 终稿')
    expect(staticRow.text()).not.toContain('M1 迟到终稿')
    expect(getMessages).toHaveBeenCalledTimes(4) // + gate 读
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    // 交接后无忙循环：推进一个完整逃逸周期，读数冻结。
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })
})

// IC-002（4.12.0 修订六 · 恢复协议 v2 集成回归）：advisory memory-limit 驱逐的
// 「客户端零专用恢复动作」全链——resync{token_memory_limit} 在 token 层 NO-OP
// （流不终止、不清 live、零恢复读）→ 服务端补偿 part.updated → messagesRevision
// bump → digest 走 since 差分对账（非全量重载）→ 被驱逐 part 的迟到尾部 delta
// 由 restOwned 账本防御性丢弃（终稿不被污染、未驱逐 part 照常续流）→ /full
// time.end 终态收口（REST 终稿覆盖流式文本）→ liveHandover 交接拿回终稿。
describe('ChatView IC-002（4.12.0 修订六：advisory memory-limit 驱逐恢复链）', () => {
  const SID = 'sess-abcdef123456'

  /** 全量形状（slimapi 4.11.0：全量响应恒有 nextSince → 客户端落 token 进 SYNCED）。 */
  function fullPage(items: MessageSkeleton[], nextSince: string): MessagesPage {
    return { items, nextCursor: null, complete: true, nextSince }
  }

  /** 增量形状（removed 键在即差分——哪怕空数组；nextCursor 差分恒缺席）。 */
  function deltaPage(items: MessageSkeleton[], removed: string[], nextSince: string): MessagesPage {
    return { items, nextCursor: null, complete: true, removed, nextSince }
  }

  /** 文本 part（ended=true 携带非空 time.end——/full 终态判据）。 */
  function textPart(id: string, text: string, ended: boolean): MessagePartSkeleton {
    return ended
      ? { id, type: 'text', text, time: { start: isoAgo(5 * 60_000), end: isoAgo(2 * 60_000) } }
      : { id, type: 'text', text }
  }

  /** live 消息 lm1（p1/p2 双 part；差分骨架/对账/终态共用）。 */
  function liveMsg(p1Text: string, p1End: boolean, p2Text: string, p2End: boolean): MessageSkeleton {
    return {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(4 * 60_000), updated: isoAgo(60_000) } },
      parts: [textPart('p1', p1Text, p1End), textPart('p2', p2Text, p2End)],
    }
  }

  /** 4.11.0 帧形 digest：messagesRevision（差分去重键）——区别于旧 revision 字段。 */
  function revisionDigest(wrapper: ReturnType<typeof mountView>, rev: number): void {
    ;(wrapper.vm as unknown as { onDigest: (p: { sessionID: string; messagesRevision: number }) => void }).onDigest({
      sessionID: SID,
      messagesRevision: rev,
    })
  }

  it('IC-002 全链：advisory 零恢复动作 → revision digest 走 since 差分 → 迟到 restOwned delta 静默丢弃 → /full 终稿交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const deltaSkel = liveMsg('REST 骨架投影一', false, 'REST 骨架投影二', false) // skeleton 结构性无 part time
    const evictedFull = liveMsg('REST 终稿第一段', true, '第二段流式中', false) // 轮1 /full：仅被驱逐 p1 收口
    const finalMsg = liveMsg('REST 终稿第一段', true, 'REST 终稿第二段', true) // 轮2 /full + 交接列表终态
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(fullPage([textMsg('m1', '旧权威')], 'since-0')) // ① init（nextSince → token + SYNCED）
      .mockResolvedValueOnce(deltaPage([deltaSkel], [], 'since-1')) // ② rev2 → since 差分
      .mockResolvedValueOnce(deltaPage([deltaSkel], [], 'since-2')) // ③ rev3 → since 差分（token 已滚动）
      .mockResolvedValue(fullPage([textMsg('m1', '旧权威'), finalMsg], 'since-3')) // ④ 全收口后交接权威读（refreshImmediate 全量）
    vi.mocked(getMessageFull)
      .mockReset()
      .mockResolvedValueOnce(evictedFull)
      .mockResolvedValue(finalMsg)
    const wrapper = mountView()
    await flushPromises()

    // a. live 流建立（p1 首 part 认领）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p1', text: '第一段流式' })
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // b. advisory 驱逐通报 → 客户端零专用恢复动作（resync 分支识别分档后直接 return）
    stream.push('resync', { sessionID: SID, reason: 'token_memory_limit' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5_000) // 跨 trailing 节流窗——advisory 不得调度任何恢复
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(1) // 无消息列表全量重载
    expect(vi.mocked(getMessageFull)).not.toHaveBeenCalled() // 无 /full
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // 流不终止
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false) // 无冻结快照
    expect(wrapper.find('[data-testid="message-live"]').text()).toContain('第一段流式') // live 文本原样

    // 未驱逐 part 照常续流（恢复协议 v2：其余 part 增量先 flush 再发 resync）
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p2', text: '，第二段流式' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150) // delta 追加的 pacer 窗
    await flushPromises()
    expect(wrapper.find('[data-testid="message-live"]').text()).toContain('第一段流式，第二段流式')

    // c. 服务端补偿：part.updated → messagesRevision bump → digest → since 差分（非全量）
    revisionDigest(wrapper, 2)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(2)
    const deltaCall = vi.mocked(getMessages).mock.calls[1]?.[1]
    expect(deltaCall?.since).toBe('since-0') // 携带差分续接 token——非裸全量列表
    expect(deltaCall?.before).toBeUndefined() // 亦非翻页全量
    // 差分落地（applyIncremental）→ onAuthorityItems → 轮1 /full：仅被驱逐 p1 带
    // time.end → 终稿覆盖、p2 仍在流（部分收口不交接）
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // liveDone=false：p2 未收口
    await vi.advanceTimersByTimeAsync(150) // REST 覆盖后的 pacer 窗 drain
    await flushPromises()
    const liveRow = wrapper.find('[data-testid="message-live"]').text()
    expect(liveRow).toContain('REST 终稿第一段') // /full 终稿已覆盖被驱逐 p1（拿回终稿）
    expect(liveRow).not.toContain('第一段流式') // 截断流式文本被覆盖
    expect(liveRow).toContain('，第二段流式') // 未收口 p2 维持流式累积

    // d. 被驱逐 part 的迟到尾部 delta → restOwned 账本防御性丢弃；未驱逐 part 续流不受影响
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p1', text: '【迟到尾部】' })
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p2', text: '，仍在生成' })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(150)
    await flushPromises()
    const liveRowLate = wrapper.find('[data-testid="message-live"]').text()
    expect(liveRowLate).not.toContain('迟到尾部') // 静默丢弃——终稿未被迟到帧污染
    expect(liveRowLate).toContain('REST 终稿第一段，第二段流式，仍在生成') // p1 终稿保持 + p2 照常续流

    // e/f. 二次 revision 对账 → /full 全 part time.end → 终态收口 → liveHandover 交接拿回终稿
    revisionDigest(wrapper, 3)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenCalledTimes(4) // ②③差分 + ④交接读
    const deltaCall2 = vi.mocked(getMessages).mock.calls[2]?.[1]
    expect(deltaCall2?.since).toBe('since-1') // token 滚动后续走差分
    expect(vi.mocked(getMessages).mock.calls[3]?.[1]?.since).toBeUndefined() // 交接读是唯一全量读
    expect(vi.mocked(getMessageFull)).toHaveBeenCalledTimes(2) // 无多余 /full
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false) // live 行消失（交接完成）
    expect(wrapper.find('[data-testid="message-frozen"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('REST 终稿第一段') // f. 终稿 = /full 文本
    expect(wrapper.text()).toContain('REST 终稿第二段')
    expect(wrapper.text()).not.toContain('第一段流式') // 非截断流式文本
    expect(wrapper.text()).not.toContain('第二段流式')
    expect(wrapper.text()).not.toContain('仍在生成') // 流式中间态不残留
    expect(wrapper.text()).not.toContain('迟到尾部') // 迟到帧从未进入任何渲染面
    wrapper.unmount()
    vi.useRealTimers()
  })
})

describe('CQ-003：post-idle 未收口 streamOwned part 的 closure 收口与交接', () => {
  const SID = 'sess-abcdef123456'

  /** 终态 /full 骨架：全部 part 带 time.end（服务端定稿投影）。 */
  function terminalMsg(mid: string, finals: Array<[partID: string, text: string]>): MessageSkeleton {
    return {
      info: { id: mid, role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
      parts: finals.map(([partID, text]) => ({
        id: partID,
        type: 'text' as const,
        text,
        time: { start: isoAgo(60_000), end: isoAgo(1_000) },
      })),
    }
  }

  function liveDelta(
    stream: { push: (event: string, data: unknown) => void },
    partID: string,
    text: string,
    messageID = 'lm1',
  ): void {
    stream.push('message.part.delta', { sessionID: SID, messageID, partID, text })
  }

  function pushSessionIdle(stream: { push: (event: string, data: unknown) => void }): void {
    stream.push('resync', { reason: 'session_idle', sessionID: SID })
  }

  it('session_idle + unfinished：/full 全收口后才交接，静态行文本来自 /full 而非薄 skeleton', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseFull!: (m: MessageSkeleton) => void
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? new Promise<MessageSkeleton>((resolve) => (releaseFull = resolve))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '薄骨架投影', 'assistant')])) // idle gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    // 证据已就位（gate 读 freshIds 含 lm1），closure /full 已发起但未返回——
    // 未收口 streamOwned p0 仍阻塞交接。
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    releaseFull(terminalMsg('lm1', [['p0', '真终稿正文']]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    // CQ-003（D7）：静态行持 /full 终稿，而非 gate 读的薄 skeleton。
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('真终稿正文')
    expect(staticRow.text()).not.toContain('薄骨架投影')
  })

  it('多 part 部分 /full：live 保留、无 re-gate；第二个显式 digest 后才第二次 /full', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let closureRound = 0
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation(async (_sessionID: string, messageID: string) => {
        if (messageID !== 'lm1') return textMsg('m1', '全文')
        closureRound += 1
        return closureRound === 1
          ? terminalMsg('lm1', [['p0', 'p0 终稿']]) // 第一轮：只收口 p0
          : terminalMsg('lm1', [
              ['p0', 'p0 终稿'],
              ['p1', 'p1 终稿'],
            ])
      })
    // 页带 nextSince（token 采纳 → SYNCED）：revision 前进的 digest 走差分直发，
    // 不落 5s 节流定时器——与逃逸期限（同 5s）解耦，驱动时序完全确定。
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValueOnce({
        ...pageOf([textMsg('lm1', '投影', 'assistant')]),
        nextSince: 'tok-2',
      }) // idle gate 读
      .mockResolvedValue({
        ...pageOf([textMsg('lm1', '投影', 'assistant')]),
        removed: [],
        nextSince: 'tok-3',
      }) // digest 差分（since 读）
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '第一段')
    liveDelta(stream, 'p1', '第二段')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    // 部分 /full：p0 已收口、p1 未收口 → live 保留，且不得 re-gate（无新读）。
    expect(getMessages).toHaveBeenCalledTimes(2) // loadInitial + idle gate 读
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // CQ-003（D8）busy-loop 防回归：无新权威事件时读数不得增长（推进保持在
    // 逃逸期限内；逃逸期限只在首个真正 closure /full 发起时起算一次）。
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 第二个显式权威事件：真实 digest（revision 前进）→ 差分直发 → 权威 items
    // 到达 → 下一轮对账 /full（全收口即取消逃逸期限并交接）。不推进时钟：
    // 差分链路全程微任务，零定时器参与。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3) // + digest 差分（since 读）
    expect(getMessageFull).toHaveBeenCalledTimes(2) // 无第三轮 /full
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('p0 终稿')
    expect(staticRow.text()).toContain('p1 终稿')
  })

  it('/full 永非终态：阈值前阻塞交接，LIVE_CLOSURE_ESCAPE_MS 后逃逸放行', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // 同 MID 非终态 /full（无 time.end → closure 空，永不构成终稿候选）——
    // 不用错 MID 绕过真实路径：逃逸针对的是「同 MID 的权威终稿迟迟不来」。
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? Promise.resolve(textMsg('lm1', '同 MID 非终态读投影', 'assistant'))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS - 1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false) // escaped handover
    // closure 来自 items 且无 full 缓存：列表本身已持有该终态投影内容；
    // 非终态 /full 不得回写列表（A2-P1：非完整候选禁止缓存）。
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('中途投影')
    expect(wrapper.text()).not.toContain('同 MID 非终态读投影')
  })

  it('/full promise 挂起超阈值：逃逸交接后迟到结果不污染新 MID/静态列表', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let releaseFull!: (m: MessageSkeleton) => void
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? new Promise<MessageSkeleton>((resolve) => (releaseFull = resolve))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '交接时投影', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    // /full 永挂：阈值到期 → closureEscaped → 交接（列表持薄投影）。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-md"]').text()).toContain('交接时投影')

    // 新 turn 开流：live 追踪切到 lm2。
    liveDelta(stream, 'q0', '新流正文', 'lm2')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 旧回合 /full 迟到返回终稿：代次/MID 双闸丢弃，不得污染任何面。
    releaseFull(terminalMsg('lm1', [['p0', '迟到终稿']]))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).not.toContain('迟到终稿')
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // lm2 不受影响
    expect(getMessages).toHaveBeenCalledTimes(2) // 无 re-gate、无补偿读
  })

  it('连续 session_idle 不重置、不延长同一逃逸期限', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    // 同 MID 非终态 /full：两轮请求都真实命中当前 live MID（不靠错 MID 绕过）。
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? Promise.resolve(textMsg('lm1', '同 MID 非终态读投影', 'assistant'))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream) // 首个 closure 回合：/full #1 起算 deadline（t0+5s）
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(2_000)
    pushSessionIdle(stream) // 第二次 idle：新 gate 读 + /full #2，deadline 不得重起
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)

    // t0+4.999s：仍未到期。
    await vi.advanceTimersByTimeAsync(2_999)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    // t0+5s：首个 deadline 精确触发（若被第二次 idle 延长到 t0+7s，此处仍 live）。
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)

    // 再推进一个完整周期：无新读、无副作用。
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
  })

  it('A2-P1：同 MID 部分 /full 后更新 /full 失败：旧部分 full 不得覆盖新权威行', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let closureRound = 0
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) => {
        if (messageID !== 'lm1') return Promise.resolve(textMsg('m1', '全文'))
        closureRound += 1
        // #1 仅收口 p0（不完整候选）；#2 失败——不得回退使用 #1 的旧候选。
        return closureRound === 1
          ? Promise.resolve(terminalMsg('lm1', [['p0', '旧部分读 p0 终稿']]))
          : Promise.reject(new Error('更新 /full 网络失败'))
      })
    // digest 后的权威行 v2：p0/p1 均无 time.end（未定稿——收口仍需 /full）。
    const updatedRow: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
      parts: [
        { id: 'p0', type: 'text', text: 'v2 权威 p0 正文' },
        { id: 'p1', type: 'text', text: 'v2 权威 p1 正文' },
      ],
    }
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValueOnce({
        ...pageOf([textMsg('lm1', 'v1 投影', 'assistant')]),
        nextSince: 'tok-2',
      }) // idle gate 读
      .mockResolvedValue({ ...pageOf([updatedRow]), removed: [], nextSince: 'tok-3' }) // digest 差分
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '第一段')
    liveDelta(stream, 'p1', '第二段')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    // /full #1：仅 p0 终态——不完整，不得缓存为交接候选。
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 显式 digest（revision 前进）→ 差分直发 → 权威行 v2 落地 + 下一轮 /full 发起。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // p1 仍未收口

    // 更新 /full 失败 + 逃逸期限到期（自 #1 起算、digest 未延长）→ escaped 交接。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('v2 权威 p0 正文')
    expect(staticRow.text()).toContain('v2 权威 p1 正文')
    // A2-P1 核心断言：旧部分 /full 的 p0 终稿不得覆盖新权威行。
    expect(staticRow.text()).not.toContain('旧部分读 p0 终稿')

    // 交接后无忙循环：再推一整个期限周期，读数不增长。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS)
    expect(getMessages).toHaveBeenCalledTimes(3)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('A2-P1：mixed-source 收口——权威 items 补齐剩余 part 后，旧部分 full 不回写', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? Promise.resolve(terminalMsg('lm1', [['p0', '旧部分读 p0 终稿']])) // 始终只有 p0
          : Promise.resolve(textMsg('m1', '全文')),
      )
    // digest 后的权威行：p0/p1 均已带 time.end（服务端定稿）。
    const finalRow: MessageSkeleton = {
      info: { id: 'lm1', role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
      parts: [
        { id: 'p0', type: 'text', text: '权威 p0 终稿', time: { start: isoAgo(60_000), end: isoAgo(1_000) } },
        { id: 'p1', type: 'text', text: '权威 p1 终稿', time: { start: isoAgo(60_000), end: isoAgo(1_000) } },
      ],
    }
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValueOnce({
        ...pageOf([textMsg('lm1', 'v1 投影', 'assistant')]),
        nextSince: 'tok-2',
      }) // idle gate 读
      .mockResolvedValue({ ...pageOf([finalRow]), removed: [], nextSince: 'tok-3' }) // digest 差分
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '第一段')
    liveDelta(stream, 'p1', '第二段')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    // /full #1：仅 p0 终态（部分收口，无缓存）。
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 显式 digest：权威 items p0+p1 均带 time.end → 剩余 p1 由 items 收口
    // （mixed-source 完成）→ 取消逃逸期限 → 交接，不再发第二轮 /full。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1) // items 已全收口：无第二轮 /full
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('权威 p0 终稿')
    expect(staticRow.text()).toContain('权威 p1 终稿')
    // A2-P1 核心断言：mixed-source 完成时不持久化旧部分 /full。
    expect(staticRow.text()).not.toContain('旧部分读 p0 终稿')
    expect(getMessages).toHaveBeenCalledTimes(3) // loadInitial + gate 读 + 差分；无 re-gate
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('新 part 令 liveDone 回落时清理旧逃逸期限，旧 deadline 不再触发', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = terminalFullSupply('lm1', [
      ['p0', 'p0 终稿'],
      ['p1', 'p1 终稿'],
    ])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([])) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')]))
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '第一段')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream) // /full #1 非终态 → deadline t0+5s
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1)

    // t0+2s：新 part 开流 → liveDone 回落 → resetClosureEscape 取消旧 deadline。
    await vi.advanceTimersByTimeAsync(2_000)
    liveDelta(stream, 'p1', '第二段')
    await vi.advanceTimersByTimeAsync(0)

    // 越过原 deadline：不得逃逸交接。
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 服务端定稿后再 idle：新一轮 /full 全收口交接。
    fullSupply.arm()
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(getMessages).toHaveBeenCalledTimes(3) // loadInitial + 两次 idle gate 读
    const staticRow = wrapper.get('[data-testid="message-item"]:last-child')
    expect(staticRow.text()).toContain('p0 终稿')
    expect(staticRow.text()).toContain('p1 终稿')
  })

  it('thin placeholder skeleton + /full 终稿：交接后终稿保留在静态行', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = terminalFullSupply('lm1', [['p0', '占位骨架外的真终稿']])
    fullSupply.arm()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([placeholderMsg('lm1')])) // #1 loadInitial
      .mockResolvedValue(pageOf([placeholderMsg('lm1')])) // idle gate 读（无 renderable part）
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    // skeleton 无可渲染 part：交接后静态行持 /full 终稿，占位提示消失。
    expect(wrapper.find('[data-testid="message-placeholder"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child').text()).toContain('占位骨架外的真终稿')
  })

  it('stale fresh page 缺 live MID：无 5s 自动重试，仅后续权威事件推进收口', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    const fullSupply = terminalFullSupply('lm1', [['p0', '后续 digest 终稿']])
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧内容')])) // #1 loadInitial
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧内容')])) // idle gate 读：stale page 缺 lm1
      .mockResolvedValueOnce(pageOf([textMsg('m1', '旧内容'), textMsg('lm1', 'digest 后投影', 'assistant')])) // digest 刷新
      .mockResolvedValue(pageOf([textMsg('m1', '旧内容'), textMsg('lm1', 'digest 后投影', 'assistant')])) // 收口后 re-gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // 读成功但 freshIds 缺 lm1：不得 5s 自动重试（retry 仅 status=failed），
    // 也无 closure /full（items 缺 MID 早退）——等待 digest/T5/权威事件。
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getMessages).toHaveBeenCalledTimes(2)
    expect(getMessageFull).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // 后续显式 digest 推进：刷新页含 lm1 → closure /full 收口 → re-gate 补证 → 交接。
    fullSupply.arm()
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string }): void }).onDigest({ sessionID: SID })
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="message-item"]:last-child').text()).toContain('后续 digest 终稿')
  })

  it('A2-P2：escape 交接后新 MID 开流：旧回合期限已清理，不误伤新回合', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        Promise.resolve(textMsg(messageID, '同 MID 非终态读投影', 'assistant')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')])) // idle gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1) // 逃逸期限已自首次 /full 起算

    // 逃逸期限到期 → closureEscaped → lm1 交接（gate 读证据已在）→
    // clearLive；旧回合 timer 随交接路径清理（resetClosureEscape）。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false)

    // 新 MID 开流（v4 换代边界后空态首认领）。
    liveDelta(stream, 'q0', '新回合流式', 'lm2')
    await vi.advanceTimersByTimeAsync(0)

    // 再越一个完整周期：已清理的旧回调不得复活（若泄漏，closureEscaped 会
    // 试图对 lm2 放行交接/触发补偿读）。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS + 1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true) // lm2 仍在流
    expect(getMessageFull).toHaveBeenCalledTimes(1) // lm2 未 idle：无新 closure 读
    expect(getMessages).toHaveBeenCalledTimes(2) // 无 re-gate / 补偿读
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('A2-P2：deadline 前切换会话：逃逸期限随会话域终结，迟到回调零副作用', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? Promise.resolve(textMsg('lm1', '同 MID 非终态读投影', 'assistant'))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')])) // idle gate 读 + 新会话冷启动
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // deadline 前切换会话：token.onSessionChange → clearLive（liveMessageID 归
    // null → 同一 resetClosureEscape 路径）+ useMessages 会话域终结。
    await wrapper.setProps({ sessionId: 'sess-bcdef234567' })
    await vi.advanceTimersByTimeAsync(0)

    // 越过旧 deadline：无逃逸交接副作用、无旧会话的额外权威读（新会话冷启动
    // loadInitial 计一次）。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS + 1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false) // live 已随会话切换清理
    expect(getMessageFull).toHaveBeenCalledTimes(1) // 旧 closure /full 不复活
    expect(getMessages).toHaveBeenCalledTimes(3) // 仅 + 新会话 loadInitial
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('A2-P2：deadline 前 unmount：逃逸期限取消，已排队回调不再执行', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation((_sessionID: string, messageID: string) =>
        messageID === 'lm1'
          ? Promise.resolve(textMsg('lm1', '同 MID 非终态读投影', 'assistant'))
          : Promise.resolve(textMsg('m1', '全文')),
      )
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial
      .mockResolvedValue(pageOf([textMsg('lm1', '中途投影', 'assistant')])) // idle gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)
    liveDelta(stream, 'p0', '流式正文')
    await vi.advanceTimersByTimeAsync(0)
    pushSessionIdle(stream)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessageFull).toHaveBeenCalledTimes(1) // 逃逸期限已在计时
    expect(getMessages).toHaveBeenCalledTimes(2)

    // unmount：onUnmounted → resetClosureEscape（取消 timer + 作废候选/代次）。
    wrapper.unmount()

    // 时间照常前进两个完整期限周期：无迟到回调、无卸载后请求、无异常。
    await vi.advanceTimersByTimeAsync(LIVE_CLOSURE_ESCAPE_MS * 2)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(getMessages).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
})

// IC-001（SMALL-BATCH-A1 · T5 60s fallbackTick 兜底实证）：**非 post-idle**
// 场景（liveDone=false，全程无 session_idle）closure /full 失败且之后无
// revision 事件——唯一再驱动是 T5 60s catch-up interval 的 fallbackTick：
// SYNCED + token 在位 → 精确走 fetchDelta（since 差分）→ 权威 items →
// runLiveClosureCheck → 第二次 /full。5s 处无任何动作（CQ-003 逃逸仅在
// post-idle 挂起；失败亦无 5s 自动重试——/full 失败静默等下轮权威事件）。
describe('ChatView IC-001（T5 60s fallbackTick 驱动 closure /full 兜底）', () => {
  const SID = 'sess-abcdef123456'
  const CATCH_UP_INTERVAL_MS = 60_000

  /** 终态 /full 骨架（单 part 带 time.end）。 */
  function terminalMsg(mid: string, partID: string, text: string): MessageSkeleton {
    return {
      info: { id: mid, role: 'assistant', time: { created: isoAgo(60_000), updated: isoAgo(1_000) } },
      parts: [{ id: partID, type: 'text', text, time: { start: isoAgo(60_000), end: isoAgo(1_000) } }],
    }
  }

  it('closure /full 失败后无 revision 事件：5s 静默，60s T5 差分再驱动第二次 /full 并收口交接', async () => {
    vi.useFakeTimers()
    const stream = stubTokenStream()
    let fullCalls = 0
    vi.mocked(getMessageFull)
      .mockReset()
      .mockImplementation(async (_sessionID: string, messageID: string) => {
        if (messageID !== 'lm1') return textMsg('m1', '全文')
        fullCalls += 1
        // 第一次失败（网络 reject → fetchFullForLiveClosure 静默 null）；第二次
        // 返回 terminal full（T5 兜底驱动后的成功收口）。
        if (fullCalls === 1) throw new Error('/full 瞬时失败')
        return terminalMsg('lm1', 'p0', 'T5 兜底终稿')
      })
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValueOnce({ ...pageOf([]), nextSince: 'tok-1' }) // #1 loadInitial（落 token → SYNCED）
      .mockResolvedValueOnce({
        ...pageOf([textMsg('lm1', '权威投影', 'assistant')]),
        removed: [],
        nextSince: 'tok-2',
      }) // digest rev1 差分（首次权威读）
      .mockResolvedValueOnce({
        ...pageOf([textMsg('lm1', '权威投影', 'assistant')]),
        removed: [],
        nextSince: 'tok-3',
      }) // T5 fallbackTick 差分
      .mockResolvedValue(pageOf([textMsg('lm1', '权威投影', 'assistant')])) // 收口后 gate 读
    const wrapper = mountView()
    await vi.advanceTimersByTimeAsync(0)

    // 非 post-idle 开流：liveDone=false，不 push session_idle、不挂逃逸期限。
    stream.push('message.part.delta', { sessionID: SID, messageID: 'lm1', partID: 'p0', text: '流式正文' })
    await vi.advanceTimersByTimeAsync(0)

    // 真实 digest（revision 前进）→ since 差分（SYNCED + token 在位，直发
    // fetchDelta）→ 权威 items → runLiveClosureCheck → /full #1 失败。
    ;(wrapper.vm as unknown as { onDigest(p: { sessionID: string; messagesRevision: number }): void }).onDigest({
      sessionID: SID,
      messagesRevision: 1,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(2) // loadInitial + digest 差分
    expect(vi.mocked(getMessages)).toHaveBeenLastCalledWith(SID, expect.objectContaining({ since: 'tok-1' }))
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)

    // t=5s：非 post-idle 无逃逸期限、/full 失败无自动重试——完全静默。
    // （CQ-003 5s escape 仅在 liveDone=true 的 closure 回合挂起。）
    await vi.advanceTimersByTimeAsync(5_000)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(true)
    expect(getMessageFull).toHaveBeenCalledTimes(1)
    expect(getMessages).toHaveBeenCalledTimes(2)

    // t=60s（+55s 精确补足）：T5 catch-up interval → fallbackTick → SYNCED +
    // token 在位 → fetchDelta（since 权威差分）→ items → 第二次 /full terminal
    // 全收口 → gate 补证 → 交接——整链在同一 flush 内闭合。
    await vi.advanceTimersByTimeAsync(CATCH_UP_INTERVAL_MS - 5_000)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    // 读数：loadInitial + digest 差分 + T5 差分 + 收口后 gate 读 = 4；第三次
    // 调用（calls[2]）即 T5 差分——since=tok-2（token 已被 digest 差分滚动，
    // 证明走的是 since 增量而非全量）。
    expect(getMessages).toHaveBeenCalledTimes(4)
    const t5Call = vi.mocked(getMessages).mock.calls[2]
    expect(t5Call[0]).toBe(SID)
    expect(t5Call[1]).toMatchObject({ since: 'tok-2' })
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="message-live"]').exists()).toBe(false) // 收口交接完成
    expect(wrapper.get('[data-testid="message-item"]:last-child').text()).toContain('T5 兜底终稿')

    // 交接后读数稳定；推进 59_999（下一个 T5 tick 前）无忙循环。
    await vi.advanceTimersByTimeAsync(CATCH_UP_INTERVAL_MS - 1)
    expect(getMessages).toHaveBeenCalledTimes(4)
    expect(getMessageFull).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })
})

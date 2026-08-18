import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HomeView from './HomeView.vue'
import { __resetFavoritesFromStorage } from '../composables/useProjectFavorites'
import { __resetSidebarMemory, default as Sidebar } from '../components/Sidebar.vue'
import { checkVersionGate, getHealth, probeEndpoints } from '../api/health'
import type {
  EndpointProbeResult,
  HealthResponse,
  ProbeOutcome,
  VersionGateResult,
} from '../api/health'
import { ApiError } from '../api/client'
import {
  detectApiMode,
  getDirectories,
  getMessages,
  getMessageFull,
  getPermissions,
  getQuestions,
  getSessions,
  getSessionStatus,
  permissionReply,
  questionReject,
  questionReply,
} from '../api/endpoints'
import type {
  DirectoryEntry,
  MessageSkeleton,
  PermissionEntry,
  QuestionEntry,
  SessionSkeleton,
  SessionStatusEntry,
} from '../api/protocol'

// 门闩/探测/列表数据源/模式判定全部 mock 在模块层——组件树里不存在任何真实业务网络路径。
// SSE 不 mock（rev-gpt F1/F2/F3 需要真端到端）：真实 useControlSse + fetch stub，
// 经 reader 队列推送 SSE 帧（connect → parser → frames → HomeView 接线 → onDigest）。
// 「双模启动链 e2e」describe 例外：vi.doMock + importActual 还原真实 api 模块，
// 用 fetch 路由断言请求形状（分 URL）。
vi.mock('../api/health', () => ({
  getHealth: vi.fn(),
  checkVersionGate: vi.fn(),
  probeEndpoints: vi.fn(),
  versionGateFromApiError: vi.fn(() => null),
}))

vi.mock('../api/endpoints', () => ({
  detectApiMode: vi.fn(),
  isGlobalSessionsMode: vi.fn(() => false), // B5b-1：默认 legacy 扇出路径
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
  getMessages: vi.fn(),
  getMessageFull: vi.fn(),
  getQuestions: vi.fn(),
  getPermissions: vi.fn(),
  questionReply: vi.fn(),
  questionReject: vi.fn(),
  permissionReply: vi.fn(),
}))

/** placeholder 消息骨架（sidecar 对无 renderable 内容消息追加 thin_placeholder_* part）。 */
const PH_MSG: MessageSkeleton = {
  info: { id: 'msg-ph', role: 'assistant', time: { updated: '2026-08-16T00:00:00Z' } },
  parts: [
    {
      id: 'thin_placeholder_msg-ph',
      messageID: 'msg-ph',
      type: 'text',
      text: '…',
      hasFull: true,
      omitted: ['parts'],
    },
  ],
}

/** PH_MSG 的 full 展开形态。 */
const PH_FULL: MessageSkeleton = {
  info: { id: 'msg-ph', role: 'assistant', time: { updated: '2026-08-16T00:00:00Z' } },
  parts: [{ id: 'msg-ph-t0', type: 'text', text: '展开后的完整全文' }],
}

const health: HealthResponse = {
  slimapi_contract: 2,
  sidecar: { ok: true, version: '1.0.0' },
  server: { api_version: 2, accepted_client_versions: [2, 2] },
  schema: { degraded: false, version: 2, clientMin: 2, clientMax: 2 },
  features: { tokenStream: true },
}

const gatePass: VersionGateResult = {
  status: 'pass',
  clientVersion: 2,
  apiVersion: 2,
  accepted: [2, 2],
}

const gateFail: VersionGateResult = {
  status: 'fail',
  reason: '客户端 wire 版本 2 高于 sidecar 接受上限 1',
  clientVersion: 2,
}

const okRow = (path: string): EndpointProbeResult => ({ path, status: 'ok', httpStatus: 200 })

const ALL_PATHS = [
  '/slimapi/directories',
  '/slimapi/questions',
  '/slimapi/permissions',
  '/slimapi/command',
  '/slimapi/agent',
]

const allOk: ProbeOutcome = { ok: true, results: ALL_PATHS.map(okRow) }

const withFail: ProbeOutcome = {
  ok: false,
  results: [
    okRow('/slimapi/directories'),
    okRow('/slimapi/questions'),
    okRow('/slimapi/permissions'),
    {
      path: '/slimapi/command',
      status: 'fail',
      httpStatus: 404,
      errorCode: 'thin_route_not_found',
      detail: 'sidecar 版本过旧：该 thin 路由不存在（404 thin_route_not_found）',
    },
    okRow('/slimapi/agent'),
  ],
}

const withWarn: ProbeOutcome = {
  ok: true,
  results: [
    okRow('/slimapi/directories'),
    okRow('/slimapi/questions'),
    okRow('/slimapi/permissions'),
    okRow('/slimapi/command'),
    { path: '/slimapi/agent', status: 'warn', detail: '网络不通（fetch failed）' },
  ],
}

/* ------------------------------------------------------------------------- *
 * SSE fetch stub：每次 fetch 建一个新 reader（连接间互不锁流）。
 * 空队列时 read() 挂起、push 唤醒（connect 的读循环单时刻只有一个挂起 read，
 * 单 waiter 足够）。pushFrame 向所有活跃连接广播一帧标准 SSE 字节。
 * ------------------------------------------------------------------------- */
const enc = new TextEncoder()
interface ReaderHandle {
  push(chunk: string): void
}
let readers: ReaderHandle[] = []
let fetchMock: ReturnType<typeof vi.fn>
let wrapper: VueWrapper | null = null

function pushFrame(event: string, data: string): void {
  for (const r of readers) r.push(`event: ${event}\ndata: ${data}\n\n`)
}

/** q/p IMMEDIATE 帧无 event: 行（hub_types.py 直推 {directory,type,properties}）→ 缺省 'message'。 */
function pushMessageFrame(data: string): void {
  for (const r of readers) r.push(`data: ${data}\n\n`)
}

function sseFetchCount(): number {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes('/slimapi/events')).length
}

async function mountHome(): Promise<VueWrapper> {
  __resetFavoritesFromStorage() // 用例内 seed localStorage 后、挂载前重读（模块单例）
  wrapper = mount(HomeView)
  await flushPromises()
  await flushPromises()
  return wrapper
}

/** fake timers 下的挂载+冲刷（advanceTimersByTimeAsync 会顺带 flush 微任务链）。 */
async function mountHomeFake(): Promise<VueWrapper> {
  __resetFavoritesFromStorage()
  wrapper = mount(HomeView)
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(0)
  return wrapper
}

/** ready 态下侧栏「刷新」按钮排在「重新检测」之前，按文本定位 recheck。 */
async function clickRecheck(w: VueWrapper): Promise<void> {
  const btn = w.findAll('button').find((b) => b.text().includes('重新检测'))
  if (btn === undefined) throw new Error('未找到「重新检测」按钮')
  await btn.trigger('click')
}

beforeEach(() => {
  vi.useRealTimers()
  // M4A：收藏（localStorage）与侧栏模块级折叠记忆均为跨用例持久 → 每用例复位。
  localStorage.clear()
  __resetSidebarMemory()
  __resetFavoritesFromStorage()
  vi.mocked(getHealth).mockReset().mockResolvedValue(health)
  vi.mocked(checkVersionGate).mockReset().mockReturnValue(gatePass)
  vi.mocked(probeEndpoints).mockReset().mockResolvedValue(allOk)
  vi.mocked(detectApiMode).mockReset().mockResolvedValue({ mode: 'v2', selectedWireVersion: 2 })
  vi.mocked(getDirectories).mockReset().mockResolvedValue([
    { directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 2 },
    { directory: '/p/beta', title: 'Beta 项目', rootSessionCount: 0 },
  ])
  vi.mocked(getSessions).mockReset().mockResolvedValue({
    items: [
      { id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } },
    ],
    nextCursor: null,
    complete: true,
  })
  vi.mocked(getSessionStatus).mockReset().mockResolvedValue({})
  vi.mocked(getMessages).mockReset().mockResolvedValue({ items: [], nextCursor: null, complete: true })
  vi.mocked(getMessageFull).mockReset().mockResolvedValue(PH_FULL)
  vi.mocked(getQuestions).mockReset().mockResolvedValue({
    items: [],
    errors: [],
    authoritativeDirectories: null,
    discoveryComplete: true,
  })
  vi.mocked(getPermissions).mockReset().mockResolvedValue({
    items: [],
    errors: [],
    authoritativeDirectories: null,
    discoveryComplete: true,
  })
  vi.mocked(questionReply).mockReset().mockResolvedValue({})
  vi.mocked(questionReject).mockReset().mockResolvedValue({})
  vi.mocked(permissionReply).mockReset().mockResolvedValue({})
  readers = []
  fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const queue: string[] = []
    const wake: Array<() => void> = []
    readers.push({
      push(chunk: string): void {
        queue.push(chunk)
        for (const r of wake.splice(0)) r()
      },
    })
    const read = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      if (queue.length === 0) await new Promise<void>((r) => wake.push(r))
      return { done: false as const, value: enc.encode(queue.shift()!) }
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => ({ read }) },
    } as unknown as Response
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
  vi.useRealTimers() // F8：fake timers 全量恢复
})

describe('HomeView startup state machine (rev-sgpt F1)', () => {
  it('gate fail → probeEndpoints never called, no SSE / sidebar / downstream data requests, reason visible', async () => {
    vi.mocked(checkVersionGate).mockReturnValue(gateFail)
    const w = await mountHome()

    expect(detectApiMode).toHaveBeenCalledTimes(1)
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(checkVersionGate).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).not.toHaveBeenCalled()
    // fail-closed：不建 SSE 连接、不发任何列表/目录请求
    expect(sseFetchCount()).toBe(0)
    expect(getDirectories).not.toHaveBeenCalled()
    expect(getSessions).not.toHaveBeenCalled()
    expect(getSessionStatus).not.toHaveBeenCalled()
    expect(getQuestions).not.toHaveBeenCalled() // Wave3：q/p 卡片数据也零请求
    expect(getPermissions).not.toHaveBeenCalled()
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(false)
    expect(w.text()).toContain('版本门闩未通过')
    expect(w.text()).toContain('高于 sidecar 接受上限')
    expect(w.text()).toContain('FAIL')
  })

  it('mode detection failure → mode-failed phase, zero downstream requests, retry available', async () => {
    vi.mocked(detectApiMode).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/versions', httpStatus: 0 }),
    )
    const w = await mountHome()

    expect(getHealth).not.toHaveBeenCalled()
    expect(checkVersionGate).not.toHaveBeenCalled()
    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(sseFetchCount()).toBe(0)
    expect(getDirectories).not.toHaveBeenCalled()
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(w.text()).toContain('无法判定服务模式')
    expect(w.text()).toContain('fail-closed')
    // 重试：重新检测按钮从模式判定重来
    vi.mocked(detectApiMode).mockResolvedValue({ mode: 'v2', selectedWireVersion: 2 })
    await clickRecheck(w)
    await flushPromises()
    await flushPromises()
    expect(detectApiMode).toHaveBeenCalledTimes(2)
    expect(getHealth).toHaveBeenCalledTimes(1)
  })

  it('gate pass + all probes ok → workspace mounted with the required SSE headers (SSE only starts now)', async () => {
    const w = await mountHome()

    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(sseFetchCount()).toBe(1)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.headers).toMatchObject({
      'X-Slimapi-Version': '2',
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': '0.1.0',
      Accept: 'text/event-stream',
    })
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(true)
    expect(w.text()).toContain('就绪')
  })

  it('gate pass + probe contains fail → workspace not mounted, failing endpoint visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withFail)
    const w = await mountHome()

    expect(sseFetchCount()).toBe(0)
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(w.text()).toContain('能力探测未通过')
    expect(w.text()).toContain('/slimapi/command')
    expect(w.text()).toContain('thin_route_not_found')
    expect(w.text()).toContain('sidecar 版本过旧')
  })

  it('gate pass + probe contains warn (no fail) → workspace mounted and warn visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withWarn)
    const w = await mountHome()

    expect(sseFetchCount()).toBe(1)
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(w.text()).toContain('/slimapi/agent')
    expect(w.text()).toContain('网络不通')
    expect(w.text()).toContain('warn')
  })

  it('recheck button reruns the whole chain from mode detection (SSE torn down and rebuilt)', async () => {
    const w = await mountHome()
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(sseFetchCount()).toBe(1)

    await clickRecheck(w)
    await flushPromises()
    await flushPromises()

    expect(detectApiMode).toHaveBeenCalledTimes(2)
    expect(getHealth).toHaveBeenCalledTimes(2)
    expect(checkVersionGate).toHaveBeenCalledTimes(2)
    expect(probeEndpoints).toHaveBeenCalledTimes(2)
    // ready → checking → ready：ReadyShell 卸载重建，SSE 连接重启一次（且旧连接不再重连）
    expect(sseFetchCount()).toBe(2)
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(true)
  })

  it('health network error → gate-failed with friendly message, zero downstream requests', async () => {
    vi.mocked(getHealth).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/health', httpStatus: 0 }),
    )
    const w = await mountHome()

    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(sseFetchCount()).toBe(0)
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(w.text()).toContain('无法连接 sidecar')
    // M3 Wave2 Lane B：gate-failed 文案走 errorCopy（network_error → 中文映射）
    expect(w.text()).toContain('网络不可达，请检查 tailnet 连接')
    expect(w.text()).not.toContain('网络请求失败 /slimapi/health')
    expect(w.text()).toContain('版本门闩未通过')
  })
})

describe('HomeView M1 workspace (sidebar + SSE wiring)', () => {
  it('ready 态渲染侧栏：目录切换器（默认 + 各目录）与会话列表 + SSE 状态条', async () => {
    const w = await mountHome()

    // M4A：行式菜单（默认收起）——展开后断言行
    await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
    const options = w.findAll('[data-testid="dir-option"]')
    expect(options).toHaveLength(3) // 默认目录 + Alpha + Beta
    expect(options[0].text()).toContain('默认目录')
    expect(options[1].text()).toContain('Alpha 项目')
    // 当前目录行（默认目录）缺省展开 → SessionList 即时可见
    const items = w.findAll('[data-testid="session-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('调试会话')
    // 两区结构：近期任务 + projects（空收藏引导）
    expect(w.get('[data-testid="recent-section"]').text()).toContain('近期任务')
    expect(w.get('[data-testid="projects-section"]').text()).toContain('projects')
    expect(w.get('[data-testid="projects-empty"]').text()).toContain('在目录切换器中收藏')
    expect(w.get('[data-testid="sse-strip"]').text()).toContain('已连接')
    expect(w.get('[data-testid="sse-strip"]').text()).toContain('心跳 0')
  })

  it('目录切换触发按新 directory 的 sessions+status 重拉', async () => {
    const w = await mountHome()
    expect(getSessions).toHaveBeenCalledTimes(1)

    // M4A：行式菜单选择 Beta（收藏为空 → 无额外近期任务/轻量拉取）
    await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
    await w.findAll('[data-testid="dir-option"]')[2].trigger('click') // Beta
    await flushPromises()

    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getSessions).mock.calls[1][0]).toMatchObject({ directory: '/p/beta', roots: true })
    expect(getSessionStatus).toHaveBeenLastCalledWith()
  })

  it('F1 e2e：>80 字 digest 帧经 connect→frames→JSON.parse(data)→onDigest（乐观 busy + 节流重拉）', async () => {
    vi.useFakeTimers()
    const w = await mountHomeFake()
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    // 构造 >80 字符的 digest payload（长 messageID 撑长度；preview 会在 80 字截断）
    const payload = JSON.stringify({
      sessionID: 'sess-1',
      directory: '/p/alpha',
      messageID: `msg-${'x'.repeat(90)}`,
      updatedAt: 123,
      turnIncarnation: 0,
      turn: 1,
    })
    expect(payload.length).toBeGreaterThan(80)
    pushFrame('session.digest', payload)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(w.text()).toContain('忙') // 乐观 busy 徽标——证明完整 data 被解析
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // 节流窗口内未重拉
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
  })

  it('F2 e2e：推送 60 帧后（缓冲饱和在 50），第 60 帧的 digest 仍被消费', async () => {
    vi.useFakeTimers()
    const w = await mountHomeFake()

    for (let i = 0; i < 59; i++) pushFrame('server.heartbeat', '{}')
    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', updatedAt: 1, turn: 1 }))
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)

    // frames.length 恒为 50 不再变化——若 watch 仍按 length 触发则此处必失败
    expect(w.get('[data-testid="sse-strip"]').text()).toContain('心跳 59')
    expect(w.text()).toContain('忙') // 第 60 帧（最新）的 digest 被接线消费
  })

  it('F3 e2e：server.connected 帧 → 5s 窗口后全量恢复（directories+sessions+statuses）', async () => {
    vi.useFakeTimers()
    await mountHomeFake()
    expect(getDirectories).toHaveBeenCalledTimes(1)
    expect(getSessions).toHaveBeenCalledTimes(1)

    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getSessions).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getDirectories).toHaveBeenCalledTimes(2)
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
  })

  it('F3 e2e：resync 帧同样触发恢复', async () => {
    vi.useFakeTimers()
    await mountHomeFake()
    pushFrame('resync', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(getDirectories).toHaveBeenCalledTimes(2)
  })

  it('B5b-2：v4 resync 四值域 reason + 未知 reason → 一律全量回退（reason 无关，不得依赖 replay 补缺口）；恢复后不链式再 resync', async () => {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ mode: 'v3', selectedWireVersion: 4 })
    await mountHomeFake()
    // v4 协商 → 控制面 SSE URL 带 ?v=4（首连；重连同规，B5a 遗产锚定）。
    const sseUrls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/slimapi/events'))
    expect(sseUrls.length).toBeGreaterThan(0)
    for (const u of sseUrls) expect(u.includes('v=4')).toBe(true)
    expect(getSessions).toHaveBeenCalledTimes(1)

    // 四冻结值域逐一 + 未知 reason：每个都走现有全量 resync 回退路径。
    const reasons = ['epoch_changed', 'replay_expired', 'replay_gap', 'reconnect_no_replay', 'future_unknown_reason']
    let expected = 1
    for (const reason of reasons) {
      pushFrame('resync', JSON.stringify({ reason }))
      await vi.advanceTimersByTimeAsync(5_000)
      expected += 1
      expect(getSessions).toHaveBeenCalledTimes(expected)
      expect(getDirectories).toHaveBeenCalledTimes(expected)
    }
    // 恢复完成后稳定：全量拉取本身不得再触发 resync 链（无新帧 → 计数冻结）。
    await vi.advanceTimersByTimeAsync(30_000)
    expect(getSessions).toHaveBeenCalledTimes(expected)
    expect(getDirectories).toHaveBeenCalledTimes(expected)
  })

  it('B5b-2：v4 重放帧（带 id 的 digest）经去重后只有缺口帧触发消费——重复帧不双计刷新信号', async () => {
    vi.useFakeTimers()
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ mode: 'v3', selectedWireVersion: 4 })
    await mountHomeFake()
    const E1 = '0123456789abcdef'
    const digest = (sid: string) => JSON.stringify({ sessionID: sid, directory: '/p/alpha', messageID: `msg-${sid}`, updatedAt: 1, turn: 1 })
    // 重放已见帧（同 seq 重复投递）+ 新帧（seq 递增）。
    for (const r of readers) {
      r.push(`id: g:${E1}:1\nevent: session.digest\ndata: ${digest('sess-1')}\n\n`)
      r.push(`id: g:${E1}:1\nevent: session.digest\ndata: ${digest('sess-1')}\n\n`) // 重放已见
      r.push(`id: g:${E1}:2\nevent: session.digest\ndata: ${digest('sess-2')}\n\n`) // 缺口/新帧
    }
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    // 乐观 busy 由新帧（sess-2）驱动；重放帧不重复消费（去重层抑制，O(缺口)）。
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // 5s 节流窗口内不重拉
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 窗口到期一次合并刷新
  })

  it('F8：data 非法 JSON 的 digest 帧被静默忽略（不抛错、不触发重拉）', async () => {
    vi.useFakeTimers()
    const w = await mountHomeFake()
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    pushFrame('session.digest', '{"sessionID":sess-1 truncated…')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(w.text()).not.toContain('忙')
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // 无恢复/重拉
  })

  it('F8：卸载后不再有 SSE 重连（scope 清理，无泄漏 fetch）', async () => {
    vi.useFakeTimers()
    await mountHomeFake()
    expect(sseFetchCount()).toBe(1)
    wrapper?.unmount()
    wrapper = null
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sseFetchCount()).toBe(1) // 断开后零新 fetch
  })
})

describe('HomeView 消息视图集成（stage F1 收尾）', () => {
  it('选中会话 → 主栏渲染 MessageView（HealthPanel 隐藏），back 清除后恢复', async () => {
    const w = await mountHome()
    // 未选：HealthPanel 在主栏
    expect(w.find('[data-testid="message-sid"]').exists()).toBe(false)
    expect(w.findAll('button').some((b) => b.text().includes('重新检测'))).toBe(true)

    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await flushPromises()

    expect(w.find('[data-testid="message-sid"]').exists()).toBe(true)
    expect(w.get('[data-testid="message-sid"]').attributes('title')).toBe('sess-1')
    expect(getMessages).toHaveBeenCalledTimes(1) // MessageView 冷启动拉取
    expect(w.findAll('button').some((b) => b.text().includes('重新检测'))).toBe(false) // HealthPanel 隐藏（选简）

    await w.get('[data-testid="message-back"]').trigger('click')
    await flushPromises()
    expect(w.find('[data-testid="message-sid"]').exists()).toBe(false)
    expect(w.findAll('button').some((b) => b.text().includes('重新检测'))).toBe(true)
  })

  it('#2 移动端二态：选中会话时 main.home 挂 home--selected（<60rem CSS 隐藏左栏），back 返回后移除', async () => {
    const w = await mountHome()
    const main = w.get('main.home')
    expect(main.classes()).not.toContain('home--selected')

    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await flushPromises()
    expect(main.classes()).toContain('home--selected') // 聊天区全屏态（媒体查询消费）
    // ReadyShell 左列仍渲染（display:none 由 CSS media query 生效，happy-dom
    // 不做布局/媒体匹配）——class 是唯一可测契约，样式见 style.css app-shell 段。
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(true)

    await w.get('[data-testid="message-back"]').trigger('click')
    await flushPromises()
    expect(main.classes()).not.toContain('home--selected') // 返回侧栏（聊天区隐藏）
  })

  it('M2：检测到的 api mode 下传 MessageView（写端点/token 流按模式分叉）', async () => {
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ mode: 'v3', selectedWireVersion: 3 })
    const w = await mountHome()
    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await flushPromises()
    const view = w.getComponent({ name: 'MessageView' })
    expect(view.props('mode')).toBe('v3')
    expect(view.props('sessionId')).toBe('sess-1')
    expect(view.props('directory')).toBe('/p/alpha')
  })

  it('digest 双投递：侧栏 status 节流重拉 + MessageView 消息节流刷新均被触发', async () => {
    vi.useFakeTimers()
    const w = await mountHomeFake()
    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', directory: '/p/alpha', updatedAt: 5, turn: 1 }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.text()).toContain('忙') // 侧栏路径：乐观 busy

    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2) // 侧栏路径：节流重拉
    expect(getMessages).toHaveBeenCalledTimes(2) // 消息视图路径：节流刷新
  })

  it('F1 e2e：选中会话下 server.connected → 5s 窗口后消息接口重调，已展开不回退', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue({ items: [PH_MSG], nextCursor: null, complete: true })
    const w = await mountHomeFake()
    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(getMessages).toHaveBeenCalledTimes(1) // MessageView 冷启动
    expect(w.text()).toContain('[未展开消息]')

    // 展开 placeholder → full（R4）
    await w.get('[data-testid="message-expand"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(w.text()).toContain('展开后的完整全文')

    // 重连欢迎帧 → 消息流权威冷启动恢复（与 digest 共用 ≤1/5s trailing 窗口）
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getMessages).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getMessages).toHaveBeenCalledTimes(2) // 权威首页重拉（冷启动）
    expect(getMessages).toHaveBeenLastCalledWith('sess-1', { limit: 50, directory: '/p/alpha' })
    // F1 重验证：已展开消息仍在权威列表 → full 重取（part.removed 无 digest）
    expect(getMessageFull).toHaveBeenCalledTimes(2) // 初次展开 + resync 重验证
    expect(getMessageFull).toHaveBeenLastCalledWith('sess-1', 'msg-ph', '/p/alpha')
    expect(w.text()).toContain('展开后的完整全文') // 重验证后显示新取的 full
    expect(w.text()).not.toContain('[未展开消息]')
  })

  it('F1 e2e：resync 帧同样触发消息接口重调（已展开保持）', async () => {
    vi.useFakeTimers()
    vi.mocked(getMessages)
      .mockReset()
      .mockResolvedValue({ items: [PH_MSG], nextCursor: null, complete: true })
    const w = await mountHomeFake()
    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await w.get('[data-testid="message-expand"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(w.text()).toContain('展开后的完整全文')

    pushFrame('resync', '{}')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getMessages).toHaveBeenCalledTimes(2) // 权威首页重拉（冷启动）
    expect(getMessageFull).toHaveBeenCalledTimes(2) // 已展开 → 重验证重取 full
    expect(getMessageFull).toHaveBeenLastCalledWith('sess-1', 'msg-ph', '/p/alpha')
    expect(w.text()).toContain('展开后的完整全文') // 重验证后显示新 full
    expect(w.text()).not.toContain('[未展开消息]')
  })

  it('F2：缺 directory 的会话骨架不可选中（点击无效，MessageView 不渲染，可 warn）', async () => {
    // 类型层 directory 必填（协议 lane 已收紧），此处用 cast 构造运行时违约数据
    const noDirSession = {
      id: 'sess-nodir',
      title: '无目录会话',
      time: { updated: '2026-08-16T00:00:00Z' },
    } as unknown as SessionSkeleton
    vi.mocked(getSessions).mockReset().mockResolvedValue({
      items: [
        { id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } },
        noDirSession,
      ],
      nextCursor: null,
      complete: true,
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const w = await mountHome()
      const items = w.findAll('[data-testid="session-item"]')
      expect(items).toHaveLength(2)

      await items[1].trigger('click') // 无 directory 骨架 → 拒绝选中
      await flushPromises()
      expect(w.find('[data-testid="message-sid"]').exists()).toBe(false) // MessageView 不渲染
      expect(getMessages).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('directory'), 'sess-nodir')

      await items[0].trigger('click') // 有 directory 骨架 → 正常选中（对照）
      await flushPromises()
      expect(w.find('[data-testid="message-sid"]').exists()).toBe(true)
      expect(getMessages).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})

/* ------------------------------------------------------------------------- *
 * Wave3：q/p 待办卡片接入主回路（usePendingCards + PendingCards 壳 + 动作接线）。
 * ---------------------------------------------------------------------- */
const Q_CARD: QuestionEntry = {
  id: 'q-1',
  sessionID: 'sess-q',
  directory: '/p/alpha',
  questions: [
    {
      question: '继续执行吗？',
      header: '确认',
      options: [{ label: '继续' }, { label: '停止' }],
    },
  ],
}

const P_CARD: PermissionEntry = {
  id: 'p-1',
  sessionID: 'sess-p',
  directory: '/p/beta',
  permission: 'bash',
  patterns: ['rm -rf /tmp/x'],
  metadata: {},
  always: [],
}

describe('HomeView q/p 待办卡片集成（Wave3）', () => {
  it('ready 态冷启动：PendingCards 渲染 + 聚合端点各拉一次（mode 注入 v2）', async () => {
    const w = await mountHome()
    expect(w.find('[data-testid="pending-cards"]').exists()).toBe(true)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
    expect(getQuestions).toHaveBeenCalledWith('v2')
    expect(getPermissions).toHaveBeenCalledWith('v2')
    expect(w.get('[data-testid="pending-empty"]').text()).toBe('暂无待办')
  })

  it('mode 注入：v3 检测结果下传 → 聚合端点走 v3 参数', async () => {
    vi.mocked(detectApiMode).mockReset().mockResolvedValue({ mode: 'v3', selectedWireVersion: 3 })
    await mountHome()
    expect(getQuestions).toHaveBeenCalledWith('v3')
    expect(getPermissions).toHaveBeenCalledWith('v3')
  })

  it('SSE 六 IMMEDIATE 帧（含 .v2 变体）→ onEvent 路径：2s trailing 窗口内合并为一次重拉', async () => {
    vi.useFakeTimers()
    await mountHomeFake()
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)

    pushMessageFrame(JSON.stringify({ directory: '/p/alpha', type: 'question.asked', properties: {} }))
    pushMessageFrame(JSON.stringify({ directory: '/p/alpha', type: 'question.v2.asked', properties: {} }))
    pushMessageFrame(JSON.stringify({ directory: '/p/beta', type: 'permission.asked', properties: {} }))
    pushMessageFrame(JSON.stringify({ directory: '/p/beta', type: 'permission.v2.asked', properties: {} }))
    pushMessageFrame(JSON.stringify({ directory: '/p/beta', type: 'permission.resolved', properties: { requestID: 'p-1' } }))
    pushMessageFrame(JSON.stringify({ directory: '/p/beta', type: 'permission.v2.resolved', properties: { requestID: 'p-1' } }))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(getQuestions).toHaveBeenCalledTimes(1) // 窗口内合并
    expect(getPermissions).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(getQuestions).toHaveBeenCalledTimes(2) // 恰一次重拉
    expect(getPermissions).toHaveBeenCalledTimes(2)
  })

  it('非 q/p 的 message 帧与非法 JSON message 帧不触发重拉', async () => {
    vi.useFakeTimers()
    await mountHomeFake()
    pushMessageFrame(JSON.stringify({ directory: '/p/alpha', type: 'server.something', properties: {} }))
    pushMessageFrame('{"truncated…')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(getQuestions).toHaveBeenCalledTimes(1) // 冷启动后零重拉
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('permission.resolved 帧 → 乐观移除（不等 2s 重拉落地）', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions).mockReset().mockResolvedValue({
      items: [P_CARD],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    const w = await mountHomeFake()
    expect(w.findAll('[data-testid="permission-card"]')).toHaveLength(1)

    pushMessageFrame(
      JSON.stringify({ directory: '/p/beta', type: 'permission.resolved', properties: { requestID: 'p-1' } }),
    )
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false) // 乐观移除即时
    expect(getPermissions).toHaveBeenCalledTimes(1) // 重拉尚未发生（2s 窗口）
  })

  it('QuestionCard 提交 → questionReply 参数逐字（directory=card.directory）+ 乐观移除 + refresh', async () => {
    vi.useFakeTimers()
    // 首次拉取（冷启动）返回卡片；动作后的 refresh 返回空（服务端已消费）。
    vi.mocked(getQuestions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    const w = await mountHomeFake()
    expect(w.findAll('[data-testid="question-card"]')).toHaveLength(1)

    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(questionReply).toHaveBeenCalledTimes(1)
    expect(questionReply).toHaveBeenCalledWith('q-1', [['继续']], '/p/alpha', 'v2')
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false) // 乐观移除
    expect(getQuestions).toHaveBeenCalledTimes(2) // refresh 兜底
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false)
  })

  it('question 拒绝 → questionReject(card.id, card.directory, mode) + 移除', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    const w = await mountHomeFake()

    await w.get('[data-testid="q-reject"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(questionReject).toHaveBeenCalledWith('q-1', '/p/alpha', 'v2')
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
  })

  it('PermissionCard 允许一次 → permissionReply(card.sessionID, card.id, reply, card.directory, message, mode)', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [P_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    const w = await mountHomeFake()

    await w.get('[data-testid="p-once"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(permissionReply).toHaveBeenCalledTimes(1)
    expect(permissionReply).toHaveBeenCalledWith('sess-p', 'p-1', 'once', '/p/beta', undefined, 'v2')
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)
    expect(getPermissions).toHaveBeenCalledTimes(2) // 本地移除 + refresh 兜底
  })

  it('PermissionCard 两段式拒绝 → reply=reject + message 逐字上送', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [P_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    const w = await mountHomeFake()

    await w.get('[data-testid="p-reject"]').trigger('click') // 展开
    await w.get('[data-testid="p-message"]').setValue('危险操作，拒绝')
    await w.get('[data-testid="p-reject-confirm"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(permissionReply).toHaveBeenCalledWith('sess-p', 'p-1', 'reject', '/p/beta', '危险操作，拒绝', 'v2')
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)
  })

  it('动作失败 → 卡片保留 + 卡片级错误可见（N2 per-card），不乐观移除不 refresh', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [Q_CARD],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    vi.mocked(questionReply).mockReset().mockRejectedValue(new Error('HTTP 500'))
    const w = await mountHomeFake()

    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toContain('提交回答失败')
    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toContain('HTTP 500')
    expect(w.findAll('[data-testid="question-card"]')).toHaveLength(1) // 失败不移除
    expect(getQuestions).toHaveBeenCalledTimes(1) // 无 refresh
  })

  it('questionReply 5xx ApiError（upstream_unavailable）→ 不判定失效，卡片保留（rev-5 NOTE-2 边界）', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [Q_CARD],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    vi.mocked(questionReply).mockReset().mockRejectedValue(
      new ApiError({ code: 'upstream_unavailable', message: '上游暂不可用', httpStatus: 503 }),
    )
    const w = await mountHomeFake()

    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    // 5xx 不在 4xx 失效区间 → 卡片保留，无容器级失效提示
    expect(w.findAll('[data-testid="question-card"]')).toHaveLength(1)
    expect(w.find('[data-testid="pending-stale"]').exists()).toBe(false)
  })

  it('questionReply 404 not_found → 移除卡片并显示容器级失效提示', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [Q_CARD], errors: [], authoritativeDirectories: null, discoveryComplete: true,
    })
    vi.mocked(questionReply).mockReset().mockRejectedValue(new ApiError({
      code: 'question_not_found', message: 'gone', httpStatus: 404,
    }))
    const w = await mountHomeFake()

    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
    expect(w.get('[data-testid="pending-stale"]').text()).toContain('一条待办已失效')
  })

  it('questionReject 404 not_found → 移除卡片并显示容器级失效提示', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [Q_CARD], errors: [], authoritativeDirectories: null, discoveryComplete: true,
    })
    vi.mocked(questionReject).mockReset().mockRejectedValue(new ApiError({
      code: 'question_not_found', message: 'gone', httpStatus: 404,
    }))
    const w = await mountHomeFake()

    await w.get('[data-testid="q-reject"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
    expect(w.find('[data-testid="pending-stale"]').exists()).toBe(true)
  })

  it('permissionReply 404 not_found → 移除卡片并显示容器级失效提示', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions).mockReset().mockResolvedValue({
      items: [P_CARD], errors: [], authoritativeDirectories: null, discoveryComplete: true,
    })
    vi.mocked(permissionReply).mockReset().mockRejectedValue(new ApiError({
      code: 'permission_not_found', message: 'gone', httpStatus: 404,
    }))
    const w = await mountHomeFake()

    await w.get('[data-testid="p-once"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)

    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)
    expect(w.find('[data-testid="pending-stale"]').exists()).toBe(true)
  })

  it('N2 并发互不清错误：卡 A(question) 失败→错误 A 可见；卡 B(permission) 成功→A 错误仍在、B 无错误；A 重试成功→A 错误清除', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    vi.mocked(getPermissions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [P_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    vi.mocked(questionReply)
      .mockReset()
      .mockRejectedValueOnce(new Error('HTTP 500')) // A 首击失败
      .mockResolvedValueOnce({}) // A 重试成功
    vi.mocked(permissionReply).mockReset().mockResolvedValue({}) // B 成功
    const w = await mountHomeFake()
    expect(w.findAll('[data-testid="question-card"]')).toHaveLength(1)
    expect(w.findAll('[data-testid="permission-card"]')).toHaveLength(1)

    // 1) 卡 A 失败 → 错误 A 可见（只写 A 自己的键）
    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toContain('HTTP 500')
    // 失败后键释放：A 可重试（对照 F4 语义），B 未受波及无错误
    expect(w.find('[data-testid="permission-card"] [data-testid="card-action-error"]').exists()).toBe(false)

    // 2) 卡 B 并发成功 → 只清 B 自己的键；A 错误仍在，B 卡片乐观移除
    await w.get('[data-testid="p-once"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)
    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toContain('HTTP 500')

    // 3) A 重试成功 → 只清 A 自己的键，卡片移除、错误消失
    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(questionReply).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false)
  })

  it('N2 PermissionCard 拒绝路径：两段式拒绝失败→错误可见；重试成功→错误清除卡片移除', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [P_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    vi.mocked(permissionReply)
      .mockReset()
      .mockRejectedValueOnce(new Error('HTTP 503')) // 首次拒绝失败
      .mockResolvedValueOnce({}) // 重试成功
    const w = await mountHomeFake()

    await w.get('[data-testid="p-reject"]').trigger('click') // 展开表单
    await w.get('[data-testid="p-message"]').setValue('危险操作，拒绝')
    await w.get('[data-testid="p-reject-confirm"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.get('[data-testid="permission-card"] [data-testid="card-action-error"]').text()).toContain('权限应答失败')
    expect(w.get('[data-testid="permission-card"] [data-testid="card-action-error"]').text()).toContain('HTTP 503')
    expect(w.findAll('[data-testid="permission-card"]')).toHaveLength(1) // 失败不移除

    // 失败释放键后重试（表单保持展开）→ 成功清除自己的错误
    await w.get('[data-testid="p-reject-confirm"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(permissionReply).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false)
  })

  it('N2：卡片被 resolved 帧移除后在途动作失败，不写残留 action error', async () => {
    vi.useFakeTimers()
    vi.mocked(getPermissions).mockReset().mockResolvedValue({
      items: [P_CARD],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    let rejectReply!: (reason: unknown) => void
    vi.mocked(permissionReply)
      .mockReset()
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectReply = reject }))
    const w = await mountHomeFake()

    await w.get('[data-testid="p-once"]').trigger('click')
    expect(w.get('[data-testid="permission-card"]').attributes('data-pending')).toBe('true')
    pushMessageFrame(
      JSON.stringify({ directory: '/p/beta', type: 'permission.resolved', properties: { requestID: 'p-1' } }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="permission-card"]').exists()).toBe(false)

    rejectReply(new Error('HTTP 503'))
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false)
    expect(w.find('[data-testid="pending-stale"]').exists()).toBe(false)
  })

  it('F4 in-flight 门闩：在途卡片禁用（pendingKeys 下发），双击仅发一次请求；第一笔成功移除、无迟到错误', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    // 受控 promise：请求悬挂期间制造「在途」窗口
    let resolveReply!: (v: unknown) => void
    vi.mocked(questionReply)
      .mockReset()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveReply = resolve }))
    const w = await mountHomeFake()
    await w.get('input[type="radio"]').setValue(true)

    await w.get('[data-testid="q-submit"]').trigger('click')
    // 门闩即时生效：命中键卡片 data-pending + 按钮禁用
    expect(w.get('[data-testid="question-card"]').attributes('data-pending')).toBe('true')
    expect(w.get('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
    await w.get('[data-testid="q-submit"]').trigger('click') // 双击：被门闩丢弃（禁用属性 + onSubmit 守卫双保险）
    await vi.advanceTimersByTimeAsync(0)
    expect(questionReply).toHaveBeenCalledTimes(1) // 仅一次写请求

    resolveReply(undefined) // 第一笔成功
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(questionReply).toHaveBeenCalledTimes(1) // 被丢弃的第二击从未补发
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false) // 乐观移除
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false) // 无迟到错误写入
    expect(getQuestions).toHaveBeenCalledTimes(2) // refresh 兜底
  })

  it('F4 失败释放键后可重试：首击失败错误可见卡片保留；再击成功移除且错误清除', async () => {
    vi.useFakeTimers()
    vi.mocked(getQuestions)
      .mockReset()
      .mockResolvedValueOnce({
        items: [Q_CARD],
        errors: [],
        authoritativeDirectories: null,
        discoveryComplete: true,
      })
      .mockResolvedValue({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true })
    vi.mocked(questionReply)
      .mockReset()
      .mockRejectedValueOnce(new Error('HTTP 503'))
      .mockResolvedValueOnce({})
    const w = await mountHomeFake()
    await w.get('input[type="radio"]').setValue(true)

    await w.get('[data-testid="q-submit"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()).toContain('HTTP 503')
    expect(w.findAll('[data-testid="question-card"]')).toHaveLength(1) // 失败不移除

    // 键已在 finally 释放：卡片脱离 pending 态、按钮恢复可用
    expect(w.get('[data-testid="question-card"]').attributes('data-pending')).toBeUndefined()
    expect(w.get('[data-testid="q-submit"]').attributes('disabled')).toBeUndefined()

    await w.get('[data-testid="q-submit"]').trigger('click') // 重试
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(questionReply).toHaveBeenCalledTimes(2)
    expect(w.find('[data-testid="question-card"]').exists()).toBe(false)
    expect(w.find('[data-testid="card-action-error"]').exists()).toBe(false) // 错误清除
  })

  it('directoryErrors（per-dir isolated 失败）渲染可见', async () => {
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [],
      errors: [{ directory: '/p/gamma', code: 'dir_unreachable' }],
      authoritativeDirectories: [],
      discoveryComplete: false,
    })
    const w = await mountHome()
    expect(w.get('[data-testid="pending-dir-errors"]').text()).toContain('/p/gamma')
    expect(w.get('[data-testid="pending-dir-errors"]').text()).toContain('dir_unreachable')
  })
})

/* ------------------------------------------------------------------------- *
 * 双模启动链 e2e：还原真实 api 模块（doMock + importActual + resetModules），
 * fetch 按 URL 路由，断言 detect → health → probe → ready → SSE 全链请求形状。
 * ------------------------------------------------------------------------- */
function jsonResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers })
}

function sseStreamResponse(): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    body: {
      getReader: () => ({
        read: () => new Promise<ReadableStreamReadResult<Uint8Array>>(() => {}),
      }),
    },
  } as unknown as Response
}

const HEALTH_V3 = {
  slimapi_contract: 3,
  sidecar: { ok: true, version: '1.0.0' },
  server: { api_version: 3, accepted_client_versions: [2, 3] },
  schema: { degraded: false, version: 3, clientMin: 2, clientMax: 3 },
  features: { tokenStream: true },
}

const SESSION_ITEM = {
  id: 'sess-1',
  title: '调试会话',
  directory: '/p/alpha',
  time: { updated: '2026-08-16T00:00:00Z' },
}

describe('HomeView 双模启动链 e2e（真实 api 模块 + fetch 分 URL 路由）', () => {
  afterEach(() => {
    vi.doUnmock('../api/health')
    vi.doUnmock('../api/endpoints')
    vi.resetModules()
  })

  async function flushChain(): Promise<void> {
    for (let i = 0; i < 8; i++) await flushPromises()
  }

  function headersOf(call: unknown[]): Record<string, string> {
    return ((call[1] as RequestInit | undefined)?.headers ?? {}) as Record<string, string>
  }

  function callsTo(url: string): unknown[][] {
    return fetchMock.mock.calls.filter((c) => String(c[0]) === url)
  }

  it('v2 全链：裸 versions 探测(404→v2) → health 带版本头 → probe 5 路径 → ready → SSE v2 url+头', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input)
      if (url === '/slimapi/versions') return new Response(null, { status: 404 })
      if (url === '/slimapi/health') return jsonResponse(health)
      if (url === '/slimapi/sessions/status') return jsonResponse({})
      if (url.startsWith('/slimapi/sessions'))
        return jsonResponse([SESSION_ITEM], { 'X-Complete': 'true' })
      if (url === '/slimapi/directories')
        return jsonResponse({
          items: [{ directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 1 }],
        })
      if (url === '/slimapi/events') return sseStreamResponse()
      return jsonResponse({}) // probe 兜底（questions/permissions/command/agent）
    })
    vi.resetModules()
    vi.doMock('../api/health', () => vi.importActual('../api/health'))
    vi.doMock('../api/endpoints', () => vi.importActual('../api/endpoints'))
    const { default: HomeViewReal } = await import('./HomeView.vue')
    const w = mount(HomeViewReal)
    await flushChain()

    // 步骤 0：模式探测 = 裸 GET /slimapi/versions（零头零 query），404 → v2
    const versions = callsTo('/slimapi/versions')
    expect(versions).toHaveLength(1)
    expect(headersOf(versions[0])).not.toHaveProperty('X-Slimapi-Version')
    // 步骤 1：health（v2 头）
    const healthCalls = callsTo('/slimapi/health')
    expect(healthCalls).toHaveLength(1)
    expect(headersOf(healthCalls[0])).toMatchObject({ 'X-Slimapi-Version': '2' })
    // 步骤 2：probe 5 路径（无 query，v2 头）
    for (const p of ALL_PATHS) {
      const pc = callsTo(p)
      expect(pc.length).toBeGreaterThanOrEqual(1)
      expect(headersOf(pc[0])).toMatchObject({ 'X-Slimapi-Version': '2' })
    }
    // ready：SSE v2 url + 头；数据端点 v2 形状（sessions 裸数组 + X-Complete 已被消费）
    const sse = callsTo('/slimapi/events')
    expect(sse).toHaveLength(1)
    expect(headersOf(sse[0])).toMatchObject({
      'X-Slimapi-Version': '2',
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': '0.1.0',
      Accept: 'text/event-stream',
    })
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(w.text()).toContain('调试会话') // 真实 getSessions(v2) 解析落地
    const sess = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/slimapi/sessions?'))
    expect(String(sess[0][0])).toBe('/slimapi/sessions?roots=true&limit=100')
    w.unmount()
  })

  it('v3 全链：versions 200(available 含 3) → health ?v=3 零版本头 → probe ?v=3 → ready → SSE ?v=3 零版本头', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input)
      if (url === '/slimapi/versions')
        return jsonResponse({ current: 3, available: [2, 3], min: 2, max: 3 })
      if (url === '/slimapi/health?v=3') return jsonResponse(HEALTH_V3)
      if (url === '/slimapi/sessions/status?v=3') return jsonResponse({})
      if (url.startsWith('/slimapi/sessions'))
        return jsonResponse({ items: [SESSION_ITEM], nextCursor: null, complete: true })
      if (url.startsWith('/slimapi/directories'))
        return jsonResponse({
          items: [{ directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 1 }],
        })
      if (url === '/slimapi/events?v=3') return sseStreamResponse()
      return jsonResponse({})
    })
    vi.resetModules()
    vi.doMock('../api/health', () => vi.importActual('../api/health'))
    vi.doMock('../api/endpoints', () => vi.importActual('../api/endpoints'))
    const { default: HomeViewReal } = await import('./HomeView.vue')
    const w = mount(HomeViewReal)
    await flushChain()

    // 步骤 0：versions 200 + available 含 3 → v3
    const versions = callsTo('/slimapi/versions')
    expect(versions).toHaveLength(1)
    expect(headersOf(versions[0])).not.toHaveProperty('X-Slimapi-Version')
    // 步骤 1：health ?v=3，零版本头（X-Client-* 照发）
    const healthCalls = callsTo('/slimapi/health?v=3')
    expect(healthCalls).toHaveLength(1)
    expect(headersOf(healthCalls[0])).not.toHaveProperty('X-Slimapi-Version')
    expect(headersOf(healthCalls[0])).toMatchObject({ 'X-Client-Name': 'oc-webui' })
    // 步骤 2：probe 5 路径全带 ?v=3，零版本头
    for (const p of ALL_PATHS) {
      const pc = callsTo(`${p}?v=3`)
      expect(pc.length).toBeGreaterThanOrEqual(1)
      expect(headersOf(pc[0])).not.toHaveProperty('X-Slimapi-Version')
      expect(headersOf(pc[0])).toMatchObject({ 'X-Client-Name': 'oc-webui' })
    }
    // ready：SSE ?v=3 零版本头 + X-Client-* + Accept；数据端点 ?v=3 形状
    const sse = callsTo('/slimapi/events?v=3')
    expect(sse).toHaveLength(1)
    expect(headersOf(sse[0])).not.toHaveProperty('X-Slimapi-Version')
    expect(headersOf(sse[0])).toMatchObject({
      'X-Client-Name': 'oc-webui',
      'X-Client-Version': '0.1.0',
      Accept: 'text/event-stream',
    })
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(w.text()).toContain('调试会话') // 真实 getSessions(v3 envelope) 解析落地
    const sess = fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/slimapi/sessions?'))
    expect(String(sess[0][0])).toBe('/slimapi/sessions?roots=true&limit=100&v=3')
    w.unmount()
  })
})

/* ------------------------------------------------------------------------- *
 * M3 Wave2 Lane B：errorCopy 接线 / serverMerge 探测透传 / 重连 UX 补强。
 * ------------------------------------------------------------------------- */
describe('HomeView M3 Wave2 Lane B（errorCopy / serverMerge / 重连横幅）', () => {
  it('卡片动作失败文案走 errorCopy：ApiError(network_error) → 中文映射（PendingCards q/p 动作错误展示点）', async () => {
    vi.mocked(getQuestions).mockReset().mockResolvedValue({
      items: [Q_CARD],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    vi.mocked(questionReply)
      .mockReset()
      .mockRejectedValue(
        new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/questions', httpStatus: 0 }),
      )
    const w = await mountHome()

    await w.get('input[type="radio"]').setValue(true)
    await w.get('[data-testid="q-submit"]').trigger('click')
    await flushPromises()
    await flushPromises()

    const err = w.get('[data-testid="question-card"] [data-testid="card-action-error"]').text()
    expect(err).toContain('提交回答失败')
    expect(err).toContain('网络不可达，请检查 tailnet 连接')
    expect(err).not.toContain('网络请求失败 /slimapi/questions')
  })

  it('serverMerge 探测：health.features.serverMerge === true → MessageView prop 透传 true', async () => {
    vi.mocked(getHealth)
      .mockReset()
      .mockResolvedValue({ ...health, features: { ...health.features, serverMerge: true } })
    const w = await mountHome()

    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await flushPromises()

    expect(w.getComponent({ name: 'MessageView' }).props('serverMerge')).toBe(true)
  })

  it('serverMerge 探测：health 未声明该 feature → prop 缺省 false（等价现状）', async () => {
    const w = await mountHome()
    await w.findAll('[data-testid="session-item"]')[0].trigger('click')
    await flushPromises()

    expect(w.getComponent({ name: 'MessageView' }).props('serverMerge')).toBe(false)
  })

  it('重连 UX：控制面 SSE 断开（lastError 非空且未连接）→ 顶部细横幅可见；重连成功后消失', async () => {
    vi.useFakeTimers()
    let eventsCalls = 0
    fetchMock.mockImplementation(async (): Promise<Response> => {
      eventsCalls += 1
      if (eventsCalls === 1) {
        // 首连失败：connected=false + lastError='HTTP 503 …' → 横幅出现。
        return { ok: false, status: 503, statusText: 'Service Unavailable' } as unknown as Response
      }
      // 重连成功（200 挂起流）→ connected 恢复、lastError 清空 → 横幅消失。
      const queue: string[] = []
      const wake: Array<() => void> = []
      readers.push({
        push(chunk: string): void {
          queue.push(chunk)
          for (const r of wake.splice(0)) r()
        },
      })
      const read = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
        if (queue.length === 0) await new Promise<void>((r) => wake.push(r))
        return { done: false as const, value: enc.encode(queue.shift()!) }
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        body: { getReader: () => ({ read }) },
      } as unknown as Response
    })
    const w = await mountHomeFake()

    expect(w.get('[data-testid="reconnect-banner"]').text()).toContain('连接已断开，正在重连')
    // 退避 1s → 第二次连接成功（connected 恢复、lastError 清空）→ 横幅消失。
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(w.find('[data-testid="reconnect-banner"]').exists()).toBe(false)
  })

  it('重连 UX：正常已连接态无横幅', async () => {
    const w = await mountHome()
    expect(w.find('[data-testid="reconnect-banner"]').exists()).toBe(false)
  })
})

/* ------------------------------------------------------------------------- *
 * M4 Lane A（M4A）：project 收藏 / 近期任务聚合 / projects 折叠树 / 排序。
 * ------------------------------------------------------------------------- */
describe('HomeView M4 Lane A（收藏 / 近期任务 / projects 折叠树）', () => {
  it('星标收藏：切换器内点星 → localStorage 持久化 + projects 区出现该目录行 + 近期任务按收藏目录拉取', async () => {
    const w = await mountHome()

    await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
    await w.findAll('[data-testid="dir-star"]')[0].trigger('click') // Alpha
    await flushPromises()
    await flushPromises()

    expect(JSON.parse(localStorage.getItem('oc-webui:project-favorites')!)).toEqual(['/p/alpha'])
    expect(w.find('[data-testid="project-row"][data-dir="/p/alpha"]').exists()).toBe(true)
    // 近期任务按收藏集并行拉取（directory + limit 20）
    expect(getSessions).toHaveBeenCalledWith(
      expect.objectContaining({ directory: '/p/alpha', roots: true, limit: 20 }),
    )
  })

  it('project 点击=切换目录：useSessionList 按新 directory 重拉 + 当前行切换并自动展开', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/beta']))
    const w = await mountHome()
    expect(getSessions).toHaveBeenCalledWith(
      expect.objectContaining({ directory: '/p/beta', limit: 20 }),
    )

    await w.get('[data-testid="project-row"][data-dir="/p/beta"] [data-testid="project-name"]').trigger('click')
    await flushPromises()

    expect(getSessions).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: '/p/beta', roots: true, limit: 100 }),
    )
    expect(getSessionStatus).toHaveBeenLastCalledWith()
    // beta 已收藏且为当前目录 → 由置顶当前行承载（不重复出现），当前徽标可见
    expect(w.findAll('[data-testid="project-row"]')).toHaveLength(1)
    expect(w.text()).toContain('当前')
  })

  it('近期任务：跨收藏目录合并 desc 前 10，archived 过滤；点击项打开 MessageView', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    const mk = (id: string, dir: string, updated?: string, archived?: string): SessionSkeleton => ({
      id,
      directory: dir,
      title: id,
      time: { updated, ...(archived ? { archived } : {}) },
    })
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/alpha')
        return { items: [mk('sess-a1', '/p/alpha', '2026-08-17T10:00:00Z'), mk('sess-a2', '/p/alpha', '2026-08-15T10:00:00Z')], nextCursor: null, complete: true }
      if (q.directory === '/p/beta')
        return {
          items: [
            mk('sess-arch', '/p/beta', '2026-08-18T09:00:00Z', '2026-08-18T10:00:00Z'),
            mk('sess-b1', '/p/beta', '2026-08-16T10:00:00Z'),
          ],
          nextCursor: null,
          complete: true,
        }
      return { items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }], nextCursor: null, complete: true }
    })
    const w = await mountHome()

    const recent = w.findAll('[data-testid="recent-item"]')
    expect(recent).toHaveLength(3)
    expect(recent.map((r) => r.text())).toEqual([
      expect.stringContaining('sess-a1'),
      expect.stringContaining('sess-b1'),
      expect.stringContaining('sess-a2'),
    ]) // 合并 desc：a1(08-17) > b1(08-16) > a2(08-15)
    expect(recent[0].text()).toContain('sess-a1') // 最新在前
    expect(w.text()).not.toContain('sess-arch') // archived 过滤

    await recent[0].trigger('click')
    await flushPromises()
    expect(w.getComponent({ name: 'MessageView' }).props('sessionId')).toBe('sess-a1')
    expect(w.getComponent({ name: 'MessageView' }).props('directory')).toBe('/p/alpha')
  })

  it('digest 帧 → 近期任务 5s trailing 节流刷新', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    await mountHomeFake()
    const recentCalls = () =>
      vi.mocked(getSessions).mock.calls.filter((c) => c[0]?.directory === '/p/alpha' && c[0]?.limit === 20)
    expect(recentCalls()).toHaveLength(1)

    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', directory: '/p/alpha', updatedAt: 5, turn: 1 }))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(recentCalls()).toHaveLength(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(recentCalls()).toHaveLength(2) // trailing 一次
  })

  it('projects 排序三态循环：最近活动倒序 → 名称↑ → 名称↓', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/beta', '/p/alpha']))
    vi.mocked(getDirectories).mockReset().mockResolvedValue([
      { directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 2, lastUpdated: '2026-08-16T00:00:00Z' },
      { directory: '/p/beta', title: 'Beta 项目', rootSessionCount: 0, lastUpdated: '2026-08-17T00:00:00Z' },
    ])
    const w = await mountHome()
    const favDirs = () =>
      w.findAll('[data-testid="project-row"][data-dir]').map((r) => r.attributes('data-dir'))

    expect(favDirs()).toEqual(['/p/beta', '/p/alpha']) // 最近活动：beta(08-17) > alpha(08-16)
    expect(w.get('[data-testid="projects-sort"]').text()).toContain('最近活动')

    await w.get('[data-testid="projects-sort"]').trigger('click')
    expect(w.get('[data-testid="projects-sort"]').text()).toContain('名称 ↑')
    expect(favDirs()).toEqual(['/p/alpha', '/p/beta'])

    await w.get('[data-testid="projects-sort"]').trigger('click')
    expect(w.get('[data-testid="projects-sort"]').text()).toContain('名称 ↓')
    expect(favDirs()).toEqual(['/p/beta', '/p/alpha'])
  })

  it('收藏目录展开 → 轻量拉取该目录会话（limit 50）；ReadyShell 重建后展开记忆与缓存保留', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    const w = await mountHome()

    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await flushPromises()
    const lightCalls = () =>
      vi.mocked(getSessions).mock.calls.filter((c) => c[0]?.directory === '/p/alpha' && c[0]?.limit === 50)
    expect(lightCalls()).toHaveLength(1)
    expect(
      w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="session-item"]').text(),
    ).toContain('调试会话')

    // recheck → ReadyShell 卸载重建：折叠记忆（模块级 Map）保留；N9（rev-sgpt 终判）：
    // 卸载 bump 代次 → 旧缓存代次落后判 stale → 展开行重建扫描重验重拉一次（缓存不
    // 再被误当有效、刷新义务不丢）——与「重建后仍显示旧缓存」的旧语义相反，此为修复。
    await clickRecheck(w)
    await flushPromises()
    await flushPromises()
    expect(lightCalls()).toHaveLength(2) // N9：重建后展开行重拉（数据经重验落地）
    expect(
      w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="session-item"]').text(),
    ).toContain('调试会话') // 重拉后数据照常显示（展开记忆保留）
  })

  it('取消收藏：星标再点 → 行移除 + localStorage 同步', async () => {
    const w = await mountHome()
    await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
    await w.findAll('[data-testid="dir-star"]')[0].trigger('click') // 收藏 Alpha
    await flushPromises()
    expect(w.find('[data-testid="project-row"][data-dir="/p/alpha"]').exists()).toBe(true)

    await w.findAll('[data-testid="dir-star"]')[0].trigger('click') // 取消
    await flushPromises()
    expect(w.find('[data-testid="project-row"][data-dir="/p/alpha"]').exists()).toBe(false)
    expect(JSON.parse(localStorage.getItem('oc-webui:project-favorites')!)).toEqual([])
    expect(w.find('[data-testid="projects-empty"]').exists()).toBe(true)
  })

  /* ---------------- rev-1 修复回归（M4A-003/004/005/006） ---------------- */

  it('M4A-003 近期任务徽标：跨目录 statusMap 透传（busy 徽标显示）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    vi.mocked(getSessionStatus).mockImplementation(
      async (): Promise<Record<string, SessionStatusEntry>> => ({ 'sess-1': { type: 'busy' } }),
    )
    const w = await mountHome()

    const item = w.get('[data-testid="recent-item"]')
    expect(item.text()).toContain('调试会话')
    expect(item.find('.badge--busy').exists()).toBe(true) // 非当前目录 status 也能点亮徽标
  })

  it('M4A-004 部分失败细提示：失败目录 basename 披露，成功目录照常展示', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/beta') throw new Error('HTTP 503')
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHome()

    expect(w.get('[data-testid="recent-partial"]').text()).toContain('部分目录加载失败：beta')
    expect(w.findAll('[data-testid="recent-item"]')).toHaveLength(1) // 成功目录照常
  })

  it('M4A-005 normalize 身份键等价：尾斜杠收藏与无尾斜杠目录视为同一（不重复行、计数可达）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha/']))
    const w = await mountHome()

    // 通过切换器选择 '/p/alpha'（DirectoryEntry 原始形态，无尾斜杠）
    await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
    await w.findAll('[data-testid="dir-option"]')[1].trigger('click') // Alpha
    await flushPromises()

    // 当前行承载该收藏（normalize 键相等）→ 收藏行不重复出现
    expect(w.findAll('[data-testid="project-row"]')).toHaveLength(1)
    expect(w.findAll('[data-testid="project-row"][data-dir]')).toHaveLength(0)
    // 计数经 normalize 匹配 DirectoryEntry（rootSessionCount=2）
    expect(w.get('[data-testid="project-row"]').text()).toContain('2')
  })

  it('M4A-006 project 展开过滤 archived：轻量列表不显示已归档会话', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    vi.mocked(getSessions).mockImplementation(async (q) =>
      q.limit === 50
        ? {
            items: [
              { id: 'live-s', title: '活跃会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } },
              { id: 'arch-s', title: '归档会话', directory: '/p/alpha', time: { updated: '2026-08-17T00:00:00Z', archived: '2026-08-17T00:00:00Z' } },
            ],
            nextCursor: null,
            complete: true,
          }
        : {
            items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
            nextCursor: null,
            complete: true,
          },
    )
    const w = await mountHome()

    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await flushPromises()
    const items = w.findAll('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="session-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('活跃会话')
  })

  /* ---------------- stage 修复回归（F1 / F2 / F3：project 树动态语义） ---------------- */

  it('F1 切走的当前目录以展开态重现并自动加载其会话（非「暂无会话」）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    const w = await mountHome()

    // 当前目录 → alpha（其行变当前行置顶展开，SessionList 供给；无 light cache）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-name"]').trigger('click')
    await flushPromises()
    // 再切 → beta：alpha 行以收藏行重现，携带既有展开态 → 应自动补载 light 列表
    await w.get('[data-testid="project-row"][data-dir="/p/beta"] [data-testid="project-name"]').trigger('click')
    await flushPromises()

    const alphaRow = w.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(alphaRow.get('[data-testid="project-chevron"]').attributes('aria-expanded')).toBe('true')
    expect(alphaRow.text()).not.toContain('暂无会话')
    expect(alphaRow.get('[data-testid="session-item"]').text()).toContain('调试会话')
    expect(getSessions).toHaveBeenCalledWith(
      expect.objectContaining({ directory: '/p/alpha', roots: true, limit: 50 }),
    )
  })

  it('F2 ReadyShell 重建：旧实例在途响应迟到，不覆盖新实例已落地的缓存', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    const pending: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        return new Promise((res) => pending.push(res as ResolvePage))
      }
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHome()

    // 展开 alpha → light 请求 #1（旧实例，挂起在途）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    expect(pending).toHaveLength(1)

    // recheck → ReadyShell 卸载重建 → 新实例恢复展开（记忆）→ F1 自动补载 → 请求 #2 在途
    await clickRecheck(w)
    await flushPromises()
    await flushPromises()
    expect(pending).toHaveLength(2)

    // 新实例响应先回 → 新数据落地
    pending[1]({
      items: [{ id: 'fresh-1', title: '重建后会话', directory: '/p/alpha', time: { updated: '2026-08-17T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    expect(w.get('[data-testid="project-row"][data-dir="/p/alpha"]').text()).toContain('重建后会话')

    // 旧实例响应迟到 → 代次落后 → 丢弃，不回退
    pending[0]({
      items: [{ id: 'stale-1', title: '旧实例会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()
    const rowText = w.get('[data-testid="project-row"][data-dir="/p/alpha"]').text()
    expect(rowText).toContain('重建后会话')
    expect(rowText).not.toContain('旧实例会话')
  })

  it('F2 digest → 展开收藏行 5s trailing 重拉（新增会话反映）；resync → 立即重拉', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    let extraNew = false
    const lightCalls = () =>
      vi.mocked(getSessions).mock.calls.filter((c) => c[0]?.limit === 50 && c[0]?.directory === '/p/alpha')
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        return {
          items: [
            { id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } },
            ...(extraNew
              ? [{ id: 'new-1', title: 'digest 新会话', directory: '/p/alpha', time: { updated: '2026-08-17T00:00:00Z' } }]
              : []),
          ],
          nextCursor: null,
          complete: true,
        }
      }
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHomeFake()

    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls()).toHaveLength(1)
    expect(
      w.findAll('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="session-item"]'),
    ).toHaveLength(1)

    // digest → 信号递增；窗口内不拉，5s trailing 到期重拉 → 新增会话反映
    extraNew = true
    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-1', updatedAt: 2, turn: 1 }))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(lightCalls()).toHaveLength(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(lightCalls()).toHaveLength(2)
    expect(
      w.findAll('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="session-item"]'),
    ).toHaveLength(2)

    // resync（重连欢迎帧）→ 立即全量重拉，不等待窗口
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls()).toHaveLength(3)
  })

  it('F3 digest → 非当前收藏目录新活动即时升至「最近活动」排序首位（零新增请求）', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    vi.mocked(getDirectories).mockResolvedValue([
      { directory: '/p/alpha', title: 'Alpha 项目', rootSessionCount: 2, lastUpdated: '2026-08-16T00:00:00Z' },
      { directory: '/p/beta', title: 'Beta 项目', rootSessionCount: 0, lastUpdated: '2026-08-10T00:00:00Z' },
    ])
    let betaUpdated = '2026-08-09T00:00:00Z'
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/beta') {
        return {
          items: [{ id: 'beta-s', title: 'Beta 会话', directory: '/p/beta', time: { updated: betaUpdated } }],
          nextCursor: null,
          complete: true,
        }
      }
      if (q.directory === '/p/alpha') {
        return {
          items: [{ id: 'sess-1', title: '调试会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      return { items: [], nextCursor: null, complete: true }
    })
    const w = await mountHomeFake()
    const favDirs = () =>
      w.findAll('[data-testid="project-row"][data-dir]').map((r) => r.attributes('data-dir'))

    expect(favDirs()).toEqual(['/p/alpha', '/p/beta']) // lastUpdated：alpha 08-16 > beta 08-10

    // beta 产生新活动（updated 08-17）→ digest → recent 5s trailing 刷新 → 排序即时更新
    betaUpdated = '2026-08-17T00:00:00Z'
    pushFrame('session.digest', JSON.stringify({ sessionID: 'beta-s', updatedAt: 2, turn: 1 }))
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(favDirs()).toEqual(['/p/beta', '/p/alpha']) // beta 升至首位
  })

  /* ---------------- N1/N2 修复回归（rev-sgpt stage 复审 MAJOR） ---------------- */

  it('N1 在途吸收修复：light 请求在途时 resync 到达 → 旧请求结算后补拉，缓存为新响应', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let lightCalls = 0
    const pendingFirst: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        lightCalls += 1
        if (lightCalls === 1) {
          return new Promise((res) => pendingFirst.push(res as ResolvePage))
        }
        return {
          items: [{ id: 'sess-new', title: '补拉新会话', directory: '/p/alpha', time: { updated: '2026-08-17T10:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      // 当前目录 / 近期任务路径（非 light）——本用例不断言其内容
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: q.directory ?? '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHomeFake()

    // 展开 alpha → light 请求 #1 在途（响应未回）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(pendingFirst).toHaveLength(1)

    // resync 信号 → 立即全量重拉 → 目录在途 → 记待补拉（不被吸收）
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls).toBe(1) // 在途 → 未发新请求（待补拉标记已记）

    // 旧请求结算（旧数据）→ finally 检到待补拉 → 立即补拉 → 缓存为新响应
    pendingFirst[0]({
      items: [{ id: 'sess-old', title: '旧响应会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls).toBe(2) // 补拉发生
    const row = w.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(row.text()).toContain('补拉新会话')
    expect(row.text()).not.toContain('旧响应会话')
  })

  it('N1 缓存失效：A 有 light 缓存→A 设为当前（digest 新会话）→切 B→A 展开行补拉显示新会话', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    let alphaNew = false
    const lightCallsAlpha = () =>
      vi.mocked(getSessions).mock.calls.filter((c) => c[0]?.directory === '/p/alpha' && c[0]?.limit === 50)
    const alphaItems = (): SessionSkeleton[] => [
      { id: 'sess-a', title: 'A 旧会话', directory: '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } },
      ...(alphaNew
        ? [{ id: 'sess-an', title: 'A 新会话', directory: '/p/alpha', time: { updated: '2026-08-17T00:00:00Z' } }]
        : []),
    ]
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/alpha' && q.limit === 50) {
        return { items: alphaItems(), nextCursor: null, complete: true }
      }
      if (q.directory === '/p/beta' && q.limit === 50) {
        return {
          items: [{ id: 'sess-b', title: 'B 会话', directory: '/p/beta', time: { updated: '2026-08-16T00:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: q.directory ?? '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHomeFake()

    // 1) 展开 alpha → light 缓存 [A 旧会话]
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCallsAlpha()).toHaveLength(1)
    expect(w.get('[data-testid="project-row"][data-dir="/p/alpha"]').text()).toContain('A 旧会话')

    // 2) A 设为当前（当前目录行走 SessionList，不消费/不刷新 light 缓存）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-name"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)

    // 3) 当前目录期间 digest 产生新会话 → 5s trailing 刷新仅覆盖收藏行（A 当前被排除）
    alphaNew = true
    pushFrame('session.digest', JSON.stringify({ sessionID: 'sess-an', updatedAt: 3, turn: 1 }))
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCallsAlpha()).toHaveLength(1) // 缓存滞留旧数据（正是 N1 缺口 2 的时效窗口）

    // 4) 切 B → A 以展开态重现：缓存已失效（watch(directory) 切走时删除）→ 自动补拉 → 新会话
    await w.get('[data-testid="project-row"][data-dir="/p/beta"] [data-testid="project-name"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCallsAlpha()).toHaveLength(2) // 补拉发生
    const alphaRow = w.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(alphaRow.text()).toContain('A 新会话')
    expect(alphaRow.text()).not.toContain('暂无会话')
  })

  it('N1 卸载作废代次：旧实例在途请求 + 卸载 → 旧响应不写入缓存（新实例补拉拿新数据）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let lightCalls = 0
    const pending: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        lightCalls += 1
        if (lightCalls === 1) {
          return new Promise((res) => pending.push(res as ResolvePage))
        }
        return {
          items: [{ id: 'fresh-1', title: '新实例会话', directory: '/p/alpha', time: { updated: '2026-08-17T00:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      return { items: [], nextCursor: null, complete: true }
    })
    const sidebarProps = {
      directories: [] as DirectoryEntry[],
      directory: null,
      sessions: [] as SessionSkeleton[],
      statuses: {},
      search: '',
      recentSessions: [] as SessionSkeleton[],
      favorites: ['/p/alpha'],
      favoriteKeys: new Set<string>(['/p/alpha']),
    }
    // 旧实例：展开 alpha → light 请求 #1 在途
    const w1 = mount(Sidebar, { props: sidebarProps })
    await w1.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await flushPromises()
    expect(pending).toHaveLength(1)
    w1.unmount() // 卸载 → bump 代次，作废在途响应（N1 缺口 3 修复点）

    // 旧响应迟到 → 不写入模块缓存
    pending[0]({
      items: [{ id: 'stale-1', title: '旧实例会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()

    // 新实例：展开记忆恢复 → 缓存为空（旧响应未落地）→ 自动补拉 → 新数据
    const w2 = mount(Sidebar, { props: sidebarProps })
    await flushPromises()
    expect(lightCalls).toBe(2) // 新实例补拉（修复前：缓存被旧响应占位 → 拒绝补拉 → 只到 1）
    const row2 = w2.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(row2.text()).toContain('新实例会话')
    expect(row2.text()).not.toContain('旧实例会话')
    w2.unmount()
  })

  it('N2 活动排序不依赖 top-10：截断外目录按全量会话活动排序（不退回陈旧 lastUpdated）', async () => {
    // 12 个收藏目录各有 1 会话（top=10 截断 2 个最旧：d01/d02）。
    // d01/d02 的 DirectoryEntry.lastUpdated 陈旧且等值 → 修复前排序回退 lastUpdated
    // （平局按名称升序 d01 在前）；修复后按全量 merged 派生活动（d02 会话更晚 → 在前）。
    const dirs = Array.from({ length: 12 }, (_, i) => `/p/d${String(i + 1).padStart(2, '0')}`)
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(dirs))
    // N5（rev-sgpt stage 复审）：全目录 lastUpdated 陈旧且彼此相等——截断外 d01/d02
    // 同值回退也同值：旧实现（仅 top-10 派生活动）回退 lastUpdated 平局 → 名称升序
    // [d01, d02]；新实现按全量会话活动（T01 > T00）→ [d02, d01]，顺序断言不同才具
    // 判别力（旧 fixture 给 d01/d02 次第 T00/T01，新旧实现同序，无法防回退）。
    vi.mocked(getDirectories).mockResolvedValue(
      dirs.map((d) => ({
        directory: d,
        title: d,
        rootSessionCount: 1,
        lastUpdated: '2026-08-01T00:00:00Z',
      })),
    )
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 20) {
        const dir = q.directory as string
        const i = dirs.indexOf(dir)
        return {
          items: [{ id: `s-${dir}`, title: `会话-${dir}`, directory: dir, time: { updated: `2026-08-16T${String(i).padStart(2, '0')}:00:00Z` } }],
          nextCursor: null,
          complete: true,
        }
      }
      return { items: [], nextCursor: null, complete: true }
    })
    const w = await mountHome()
    const favDirs = () => w.findAll('[data-testid="project-row"][data-dir]').map((r) => r.attributes('data-dir'))

    // d01..d12 会话 = 08-16T00..T11（升序）→ 全量活动倒序 [d12..d03]（top-10 内）+[d02, d01]
    // （截断外，按会话活动倒序——修复前此处回退 lastUpdated(08-01) 平局按名称升序 [d01, d02]）。
    expect(favDirs()).toEqual([
      '/p/d12', '/p/d11', '/p/d10', '/p/d09', '/p/d08', '/p/d07',
      '/p/d06', '/p/d05', '/p/d04', '/p/d03', '/p/d02', '/p/d01',
    ])
  })

  it('N3 切走作废在途：A 展开+请求在途→A 设为当前→切 B→旧响应结算不回写、自动补拉显示新会话', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha', '/p/beta']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let alphaLightCalls = 0
    const pendingAlpha: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.directory === '/p/alpha' && q.limit === 50) {
        alphaLightCalls += 1
        if (alphaLightCalls === 1) {
          return new Promise((res) => pendingAlpha.push(res as ResolvePage))
        }
        return {
          items: [{ id: 'sess-new', title: '新权威会话', directory: '/p/alpha', time: { updated: '2026-08-17T10:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      if (q.directory === '/p/beta' && q.limit === 50) {
        return {
          items: [{ id: 'sess-b', title: 'B 会话', directory: '/p/beta', time: { updated: '2026-08-16T00:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: q.directory ?? '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHomeFake()

    // 1) 展开 A → 请求 #1 在途（旧快照数据，未回）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(pendingAlpha).toHaveLength(1)

    // 2) A 设为当前 → 3) 切 B：watch(directory) 对旧当前目录 bump 代次 + 置待补拉
    //    （A 在途且切走后仍为展开收藏行 → 旧请求结算后由 finally 触发 force 补拉）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-name"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await w.get('[data-testid="project-row"][data-dir="/p/beta"] [data-testid="project-name"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(alphaLightCalls).toBe(1) // A 重现时 lightLoading=true → 扫描不立即补拉（等 finally）

    // 4) 旧响应 #1 结算（旧快照）→ seq 已被切走 bump 作废 → 不回写；finally 补拉 #2（新权威）
    pendingAlpha[0]({
      items: [{ id: 'sess-old', title: '旧快照会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(alphaLightCalls).toBe(2) // 补拉 #2 已发起
    const alphaRow = w.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(alphaRow.text()).toContain('新权威会话')
    expect(alphaRow.text()).not.toContain('旧快照会话')
    expect(alphaRow.text()).not.toContain('暂无会话')
  })

  it('N7 放弃 pending 补拉时缓存失效：折叠后旧快照结算不入缓存，重展开必重拉', async () => {
    vi.useFakeTimers()
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let lightCalls = 0
    const pendingFirst: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        lightCalls += 1
        if (lightCalls === 1) {
          return new Promise((res) => pendingFirst.push(res as ResolvePage))
        }
        return {
          items: [{ id: 'sess-new', title: '重拉新会话', directory: '/p/alpha', time: { updated: '2026-08-17T10:00:00Z' } }],
          nextCursor: null,
          complete: true,
        }
      }
      return {
        items: [{ id: 'sess-1', title: '调试会话', directory: q.directory ?? '/p/alpha', time: { updated: '2026-08-16T00:00:00Z' } }],
        nextCursor: null,
        complete: true,
      }
    })
    const w = await mountHomeFake()

    // 1) 展开 A → light 请求 #1 在途
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(pendingFirst).toHaveLength(1)

    // 2) resync 信号 → 目录在途 → pending(A) 置位（不 bump 代次——#1 仍能过代次检查）
    pushFrame('server.connected', '{}')
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls).toBe(1)

    // 3) #1 结算前折叠 A（目标失：不再是展开收藏行）
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)

    // 4) #1 结算（旧快照）→ 通过代次检查写入缓存 → finally 消费 pending：目标已失 →
    //    清标记 + 删缓存（N7）——旧快照不驻留、也不补拉（N4）
    pendingFirst[0]({
      items: [{ id: 'sess-old', title: '旧快照会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls).toBe(1) // 折叠后无补拉（目标已失，N4 判定）

    // 5) 重新展开 A → 缓存已失效（N7 删除）→ 请求 #2 发起 → 新数据落缓存；旧快照全程不可见
    await w.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(lightCalls).toBe(2)
    const row = w.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(row.text()).toContain('重拉新会话')
    expect(row.text()).not.toContain('旧快照会话')
  })

  it('N8 代次所有权门控：旧实例 stale finally 不删新实例已写入的权威缓存', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let lightCalls = 0
    const pending: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        lightCalls += 1
        return new Promise((res) => pending.push(res as ResolvePage))
      }
      return { items: [], nextCursor: null, complete: true }
    })
    const sidebarProps = {
      directories: [] as DirectoryEntry[],
      directory: null,
      sessions: [] as SessionSkeleton[],
      statuses: {},
      search: '',
      recentSessions: [] as SessionSkeleton[],
      favorites: ['/p/alpha'],
      favoriteKeys: new Set<string>(['/p/alpha']),
      resyncSignal: 0,
    }
    // 旧实例：展开 A → 请求 #1 在途（领代次 1）；resync 信号 → pending(A) 置位（不 bump）
    const w1 = mount(Sidebar, { props: sidebarProps })
    await w1.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await flushPromises()
    expect(pending).toHaveLength(1)
    await w1.setProps({ resyncSignal: 1 })
    await flushPromises()
    expect(lightCalls).toBe(1) // 在途 → 未发新请求（pending 置位）

    // 旧实例卸载（bump 代次 A:1→2；disposed；实例级 pending 残留但 finally 仍会消费）
    w1.unmount()

    // 新实例挂载 → 展开记忆恢复 → 无缓存 → 请求 #2 在途（领新代次 3）
    const w2 = mount(Sidebar, { props: sidebarProps })
    await flushPromises()
    expect(lightCalls).toBe(2)
    expect(pending).toHaveLength(2)

    // #2 先结算 → 新权威数据写入模块缓存
    pending[1]({
      items: [{ id: 'sess-new', title: '新实例会话', directory: '/p/alpha', time: { updated: '2026-08-17T10:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()
    expect(w2.get('[data-testid="project-row"][data-dir="/p/alpha"]').text()).toContain('新实例会话')

    // #1 后结算（旧快照）→ seq 检查挡写入 → finally 消费 pending（disposed→目标失）：
    // 删除分支代次校验 seq≠mySeq → 不删——新实例权威缓存保留、旧快照不可见
    pending[0]({
      items: [{ id: 'sess-old', title: '旧快照会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()
    const row = w2.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(row.text()).toContain('新实例会话')
    expect(row.text()).not.toContain('旧快照会话')

    // N10（rev-sgpt 终判）：折叠并重新展开——判别独立于已渲染 DOM：门控保留时缓存
    // （新数据）仍在 → 重展开请求挂起期间「loading 且缓存非空」→ 仍显示列表（新数据）；
    // 门控被移除（旧实例真删了缓存）→ 缓存空 → 显示「加载中」→ 新数据断言必失败。
    await w2.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click') // 折叠
    await flushPromises()
    expect(lightCalls).toBe(2)
    await w2.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click') // 重展开 → 展开路径直拉 #3
    await flushPromises()
    expect(lightCalls).toBe(3)
    const rowAfter = w2.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(rowAfter.text()).toContain('新实例会话') // 缓存仍可用（非「加载中」）
    expect(rowAfter.text()).not.toContain('旧快照会话')
    expect(rowAfter.text()).not.toContain('加载中')
    w2.unmount()
  })

  it('N9 重建时旧缓存代次失效：resync 在途卸载后新实例必重拉（C0 不误当有效）', async () => {
    localStorage.setItem('oc-webui:project-favorites', JSON.stringify(['/p/alpha']))
    type ResolvePage = (p: { items: SessionSkeleton[]; nextCursor: string | null; complete: boolean }) => void
    let lightCalls = 0
    const pending: ResolvePage[] = []
    vi.mocked(getSessions).mockImplementation(async (q) => {
      if (q.limit === 50) {
        lightCalls += 1
        return new Promise((res) => pending.push(res as ResolvePage))
      }
      return { items: [], nextCursor: null, complete: true }
    })
    const sidebarProps = {
      directories: [] as DirectoryEntry[],
      directory: null,
      sessions: [] as SessionSkeleton[],
      statuses: {},
      search: '',
      recentSessions: [] as SessionSkeleton[],
      favorites: ['/p/alpha'],
      favoriteKeys: new Set<string>(['/p/alpha']),
      resyncSignal: 0,
    }

    // 1) 旧实例：展开 A → #0 结算写缓存 C0（cacheSeq=1 记录于写入时的请求代次）
    const w1 = mount(Sidebar, { props: sidebarProps })
    await w1.get('[data-testid="project-row"][data-dir="/p/alpha"] [data-testid="project-chevron"]').trigger('click')
    await flushPromises()
    expect(pending).toHaveLength(1)
    pending[0]({
      items: [{ id: 'sess-c0', title: '旧缓存会话', directory: '/p/alpha', time: { updated: '2026-08-01T00:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()
    expect(w1.get('[data-testid="project-row"][data-dir="/p/alpha"]').text()).toContain('旧缓存会话')

    // 2) resync 强制刷新 → #1 在途挂起（C0 保留——force 路径不清缓存）→ 卸载（bump seq 1→2，
    //    cacheSeq 仍为 1 → 缓存代次落后 = stale，刷新义务随代次移交）
    await w1.setProps({ resyncSignal: 1 })
    await flushPromises()
    expect(pending).toHaveLength(2)
    w1.unmount()

    // 3) 新实例挂载 → 展开记忆恢复 → ensureIfStale 见 C0 stale（cacheSeq≠当前 seq）→ #2 必发起
    const w2 = mount(Sidebar, { props: sidebarProps })
    await flushPromises()
    expect(lightCalls).toBe(3) // #0 + #1 + #2（N9 修复前 C0 被当有效 → 只到 2）

    // 4) #2 新数据落缓存 → 显示；旧缓存会话全程不可见
    pending[2]({
      items: [{ id: 'sess-new', title: '新权威会话', directory: '/p/alpha', time: { updated: '2026-08-17T10:00:00Z' } }],
      nextCursor: null,
      complete: true,
    })
    await flushPromises()
    await flushPromises()
    const w2row = w2.get('[data-testid="project-row"][data-dir="/p/alpha"]')
    expect(w2row.text()).toContain('新权威会话')
    expect(w2row.text()).not.toContain('旧缓存会话')
    w2.unmount()
  })
})

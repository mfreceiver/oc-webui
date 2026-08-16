import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HomeView from './HomeView.vue'
import { checkVersionGate, getHealth, probeEndpoints } from '../api/health'
import type {
  EndpointProbeResult,
  HealthResponse,
  ProbeOutcome,
  VersionGateResult,
} from '../api/health'
import { ApiError } from '../api/client'
import { getDirectories, getSessions, getSessionStatus } from '../api/endpoints'

// 门闩/探测/列表数据源全部 mock 在模块层——组件树里不存在任何真实业务网络路径。
// SSE 不 mock（rev-gpt F1/F2/F3 需要真端到端）：真实 useControlSse + fetch stub，
// 经 reader 队列推送 SSE 帧（connect → parser → frames → HomeView 接线 → onDigest）。
vi.mock('../api/health', () => ({
  getHealth: vi.fn(),
  checkVersionGate: vi.fn(),
  probeEndpoints: vi.fn(),
  versionGateFromApiError: vi.fn(() => null),
}))

vi.mock('../api/endpoints', () => ({
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
}))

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

function sseFetchCount(): number {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes('/slimapi/events')).length
}

async function mountHome(): Promise<VueWrapper> {
  wrapper = mount(HomeView)
  await flushPromises()
  await flushPromises()
  return wrapper
}

/** fake timers 下的挂载+冲刷（advanceTimersByTimeAsync 会顺带 flush 微任务链）。 */
async function mountHomeFake(): Promise<VueWrapper> {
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
  vi.mocked(getHealth).mockReset().mockResolvedValue(health)
  vi.mocked(checkVersionGate).mockReset().mockReturnValue(gatePass)
  vi.mocked(probeEndpoints).mockReset().mockResolvedValue(allOk)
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

    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(checkVersionGate).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).not.toHaveBeenCalled()
    // fail-closed：不建 SSE 连接、不发任何列表/目录请求
    expect(sseFetchCount()).toBe(0)
    expect(getDirectories).not.toHaveBeenCalled()
    expect(getSessions).not.toHaveBeenCalled()
    expect(getSessionStatus).not.toHaveBeenCalled()
    expect(w.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(w.find('[data-testid="sidebar"]').exists()).toBe(false)
    expect(w.text()).toContain('版本门闩未通过')
    expect(w.text()).toContain('高于 sidecar 接受上限')
    expect(w.text()).toContain('FAIL')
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

  it('recheck button reruns the whole chain from the health gate (SSE torn down and rebuilt)', async () => {
    const w = await mountHome()
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(sseFetchCount()).toBe(1)

    await clickRecheck(w)
    await flushPromises()
    await flushPromises()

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
    expect(w.text()).toContain('网络请求失败')
    expect(w.text()).toContain('版本门闩未通过')
  })
})

describe('HomeView M1 workspace (sidebar + SSE wiring)', () => {
  it('ready 态渲染侧栏：目录切换器（默认 + 各目录）与会话列表 + SSE 状态条', async () => {
    const w = await mountHome()

    const options = w.findAll('[data-testid="directory-switcher"] option')
    expect(options).toHaveLength(3) // 默认目录 + Alpha + Beta
    expect(options[0].text()).toContain('默认目录')
    expect(options[1].text()).toContain('Alpha 项目')
    const items = w.findAll('[data-testid="session-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('调试会话')
    expect(w.get('[data-testid="sse-strip"]').text()).toContain('已连接')
    expect(w.get('[data-testid="sse-strip"]').text()).toContain('心跳 0')
  })

  it('目录切换触发按新 directory 的 sessions+status 重拉', async () => {
    const w = await mountHome()
    expect(getSessions).toHaveBeenCalledTimes(1)

    const select = w.get('[data-testid="directory-switcher"] select')
    ;(select.element as HTMLSelectElement).selectedIndex = 2 // Beta
    await select.trigger('change')
    await flushPromises()

    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getSessions).mock.calls[1][0]).toMatchObject({ directory: '/p/beta', roots: true })
    expect(getSessionStatus).toHaveBeenLastCalledWith('/p/beta')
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

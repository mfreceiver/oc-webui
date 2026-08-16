import { flushPromises, mount } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
import { useControlSse } from '../sse/connect'
import type { SseState } from '../sse/connect'

// 门闩/探测全部 mock 在 api/health 层——组件树里不存在任何真实网络路径。
vi.mock('../api/health', () => ({
  getHealth: vi.fn(),
  checkVersionGate: vi.fn(),
  probeEndpoints: vi.fn(),
  versionGateFromApiError: vi.fn(() => null),
}))

// M1：会话列表数据源 mock（Lane A 契约桩的真实实现不进入测试）。
vi.mock('../api/endpoints', () => ({
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
  getSessionStatus: vi.fn(),
}))

// SSE 连接 mock：ReadyShell 内的 useControlSse 不产生真实 fetch；
// 测试通过 mock.results 拿到返回的 ref 注入 digest 帧驱动状态重拉。
vi.mock('../sse/connect', () => ({
  useControlSse: vi.fn(),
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

const INITIAL_SSE: SseState = {
  connected: false,
  status: 'connected',
  heartbeatCount: 0,
  lastEventAt: null,
  lastHeartbeatAt: null,
  lastError: null,
  frames: [],
}

/** ready 态下侧栏「刷新」按钮排在「重新检测」之前，按文本定位 recheck。 */
async function clickRecheck(wrapper: ReturnType<typeof mount>): Promise<void> {
  const btn = wrapper.findAll('button').find((b) => b.text().includes('重新检测'))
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
  vi.mocked(useControlSse).mockReset().mockImplementation(() => ref<SseState>({ ...INITIAL_SSE, frames: [] }))
})

describe('HomeView startup state machine (rev-sgpt F1)', () => {
  it('gate fail → probeEndpoints never called, no SSE / sidebar / downstream data requests, reason visible', async () => {
    vi.mocked(checkVersionGate).mockReturnValue(gateFail)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(checkVersionGate).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).not.toHaveBeenCalled()
    // fail-closed：不建 SSE 连接、不发任何列表/目录请求
    expect(useControlSse).not.toHaveBeenCalled()
    expect(getDirectories).not.toHaveBeenCalled()
    expect(getSessions).not.toHaveBeenCalled()
    expect(getSessionStatus).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sidebar"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('版本门闩未通过')
    expect(wrapper.text()).toContain('高于 sidecar 接受上限')
    expect(wrapper.text()).toContain('FAIL')
  })

  it('gate pass + all probes ok → workspace mounted (SSE + sidebar only start now)', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(useControlSse).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sidebar"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('就绪')
  })

  it('gate pass + probe contains fail → workspace not mounted, failing endpoint visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withFail)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(useControlSse).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('能力探测未通过')
    expect(wrapper.text()).toContain('/slimapi/command')
    expect(wrapper.text()).toContain('thin_route_not_found')
    expect(wrapper.text()).toContain('sidecar 版本过旧')
  })

  it('gate pass + probe contains warn (no fail) → workspace mounted and warn visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withWarn)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('/slimapi/agent')
    expect(wrapper.text()).toContain('网络不通')
    expect(wrapper.text()).toContain('warn')
  })

  it('recheck button reruns the whole chain from the health gate (SSE torn down and rebuilt)', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).toHaveBeenCalledTimes(1)

    await clickRecheck(wrapper)
    await flushPromises()

    expect(getHealth).toHaveBeenCalledTimes(2)
    expect(checkVersionGate).toHaveBeenCalledTimes(2)
    expect(probeEndpoints).toHaveBeenCalledTimes(2)
    // ready → checking → ready：ReadyShell 卸载重建，SSE 连接重启一次
    expect(useControlSse).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(true)
  })

  it('health network error → gate-failed with friendly message, zero downstream requests', async () => {
    vi.mocked(getHealth).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/health', httpStatus: 0 }),
    )
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(useControlSse).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="sse-strip"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('无法连接 sidecar')
    expect(wrapper.text()).toContain('网络请求失败')
    expect(wrapper.text()).toContain('版本门闩未通过')
  })
})

describe('HomeView M1 workspace (sidebar integration)', () => {
  it('ready 态渲染侧栏：目录切换器（默认 + 各目录）与会话列表', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()

    const options = wrapper.findAll('[data-testid="directory-switcher"] option')
    expect(options).toHaveLength(3) // 默认目录 + Alpha + Beta
    expect(options[0].text()).toContain('默认目录')
    expect(options[1].text()).toContain('Alpha 项目')
    const items = wrapper.findAll('[data-testid="session-item"]')
    expect(items).toHaveLength(1)
    expect(items[0].text()).toContain('调试会话')
    expect(wrapper.get('[data-testid="sse-strip"]').text()).toContain('已连接')
    expect(wrapper.get('[data-testid="sse-strip"]').text()).toContain('心跳 0')
  })

  it('目录切换触发按新 directory 的 sessions+status 重拉', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()
    expect(getSessions).toHaveBeenCalledTimes(1)

    const select = wrapper.get('[data-testid="directory-switcher"] select')
    ;(select.element as HTMLSelectElement).selectedIndex = 2 // Beta
    await select.trigger('change')
    await flushPromises()

    expect(getSessions).toHaveBeenCalledTimes(2)
    expect(vi.mocked(getSessions).mock.calls[1][0]).toMatchObject({ directory: '/p/beta', roots: true })
    expect(getSessionStatus).toHaveBeenLastCalledWith('/p/beta')
  })

  it('session.digest 帧 → 乐观 busy + 节流（≤1/5s）的 status 重拉', async () => {
    vi.useFakeTimers()
    const wrapper = mount(HomeView)
    await vi.advanceTimersByTimeAsync(0)
    expect(getSessionStatus).toHaveBeenCalledTimes(1)

    const sseRef = vi.mocked(useControlSse).mock.results.at(-1)!.value as Ref<SseState>
    sseRef.value = {
      ...sseRef.value,
      frames: [
        {
          event: 'session.digest',
          at: 1,
          preview: JSON.stringify({
            sessionID: 'sess-1',
            directory: '/p/alpha',
            updatedAt: 1,
            turnIncarnation: 0,
            turn: 1,
          }),
        },
      ],
    }
    await vi.advanceTimersByTimeAsync(0) // watch flush → onDigest → 调度节流刷新
    expect(wrapper.text()).toContain('忙') // 乐观 busy 徽标
    expect(getSessionStatus).toHaveBeenCalledTimes(1) // 节流窗口内未立即重拉
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getSessionStatus).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

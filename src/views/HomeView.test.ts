import { flushPromises, mount } from '@vue/test-utils'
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

// 门闩/探测全部 mock 在 api/health 层——组件树里不存在任何真实网络路径。
vi.mock('../api/health', () => ({
  getHealth: vi.fn(),
  checkVersionGate: vi.fn(),
  probeEndpoints: vi.fn(),
  versionGateFromApiError: vi.fn(() => null),
}))

// SseStatus stub：防止真实 useControlSse 连 SSE（该组件由并行 lane 维护，勿动源文件）。
vi.mock('../components/SseStatus.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: 'SseStatus',
      setup: () => () => h('div', { 'data-testid': 'sse-stub' }, 'sse-stub'),
    }),
  }
})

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

beforeEach(() => {
  vi.mocked(getHealth).mockReset().mockResolvedValue(health)
  vi.mocked(checkVersionGate).mockReset().mockReturnValue(gatePass)
  vi.mocked(probeEndpoints).mockReset().mockResolvedValue(allOk)
})

describe('HomeView startup state machine (rev-sgpt F1)', () => {
  it('gate fail → probeEndpoints never called, SseStatus not mounted, reason visible', async () => {
    vi.mocked(checkVersionGate).mockReturnValue(gateFail)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(checkVersionGate).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('版本门闩未通过')
    expect(wrapper.text()).toContain('高于 sidecar 接受上限')
    expect(wrapper.text()).toContain('FAIL')
  })

  it('gate pass + all probes ok → SseStatus mounted (SSE only starts now)', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(probeEndpoints).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('就绪')
  })

  it('gate pass + probe contains fail → SseStatus not mounted, failing endpoint visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withFail)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('能力探测未通过')
    expect(wrapper.text()).toContain('/slimapi/command')
    expect(wrapper.text()).toContain('thin_route_not_found')
    expect(wrapper.text()).toContain('sidecar 版本过旧')
  })

  it('gate pass + probe contains warn (no fail) → SseStatus mounted and warn visible', async () => {
    vi.mocked(probeEndpoints).mockResolvedValue(withWarn)
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('/slimapi/agent')
    expect(wrapper.text()).toContain('网络不通')
    expect(wrapper.text()).toContain('warn')
  })

  it('recheck button reruns the whole chain from the health gate', async () => {
    const wrapper = mount(HomeView)
    await flushPromises()
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(probeEndpoints).toHaveBeenCalledTimes(1)

    await wrapper.get('button').trigger('click')
    await flushPromises()

    expect(getHealth).toHaveBeenCalledTimes(2)
    expect(checkVersionGate).toHaveBeenCalledTimes(2)
    expect(probeEndpoints).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(true)
  })

  it('health network error → gate-failed with friendly message, zero downstream requests', async () => {
    vi.mocked(getHealth).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/health', httpStatus: 0 }),
    )
    const wrapper = mount(HomeView)
    await flushPromises()

    expect(probeEndpoints).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="sse-stub"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('无法连接 sidecar')
    expect(wrapper.text()).toContain('网络请求失败')
    expect(wrapper.text()).toContain('版本门闩未通过')
  })
})

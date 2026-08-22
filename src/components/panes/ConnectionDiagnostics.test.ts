import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { getGlobalHealth } from '../../api/health'
import ConnectionDiagnostics from './ConnectionDiagnostics.vue'

vi.mock('../../api/health', () => ({
  getGlobalHealth: vi.fn(),
}))

describe('ConnectionDiagnostics：从 ContextTab 抽出的诊断卡', () => {
  it('紧凑形态：状态@新鲜度、协议版本 slim v4、opencode 版本', async () => {
    vi.mocked(getGlobalHealth).mockResolvedValue({ healthy: true, version: '1.18.18' })
    const wrapper = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: Date.now(),
          lastHeartbeatAt: Date.now(),
          heartbeatCount: 59,
          lastError: null,
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: { status: 'connected', heartbeatCount: 7, lastEventAt: Date.now() },
      },
    })
    expect(wrapper.get('[data-testid="connection-sse-state"]').text()).toBe('已连接')
    expect(wrapper.text()).toContain('@now') // 控制面新鲜度后缀
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('已连接@now')
    expect(wrapper.text()).toContain('slim v4')
    // 不再显示心跳次数（累计计数无信息量）
    expect(wrapper.text()).not.toContain('心跳次数')
    expect(wrapper.text()).not.toContain('59')
    // opencode 版本经 /slimapi/global/health 拉取展示
    await vi.waitFor(() =>
      expect(wrapper.get('[data-testid="connection-opencode-version"]').text()).toBe('1.18.18'),
    )
  })

  it('陈旧心跳显示紧凑相对时间后缀（@N sec ago）', () => {
    const wrapper = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: null,
          lastHeartbeatAt: Date.now() - 125_000,
          heartbeatCount: 59,
          lastError: null,
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: null,
      },
    })
    expect(wrapper.text()).toContain('@2 min ago')
    // 未选择会话 → 会话 SSE 无新鲜度后缀
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('未选择会话')
  })

  it('保留连接中、错误详情与未选 token 会话的原卡片信息', () => {
    const wrapper = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: false,
          status: 'connecting',
          lastEventAt: null,
          lastHeartbeatAt: 1_700_000_000_000,
          heartbeatCount: 3,
          lastError: '网络中断',
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: null,
      },
    })

    expect(wrapper.text()).toContain('连接中')
    expect(wrapper.text()).not.toContain('@') // 未连接 → 无新鲜度后缀
    expect(wrapper.text()).toContain('网络中断')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('未选择会话')
    expect(wrapper.text()).toContain('slim v4')
  })

  it('连接状态色点按语义着色：已连接→success、连接中→info、错误→error、断开→中性', () => {
    const connected = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: true,
          status: 'connected',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
          lastError: null,
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: null,
      },
    })
    expect(connected.get('.connection-diagnostics__dot').classes()).toContain(
      'connection-diagnostics__dot--success',
    )

    const connecting = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: false,
          status: 'connecting',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
          lastError: null,
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: null,
      },
    })
    expect(connecting.get('.connection-diagnostics__dot').classes()).toContain(
      'connection-diagnostics__dot--info',
    )

    const error = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: false,
          status: 'error',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
          lastError: '失败',
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: null,
      },
    })
    expect(error.get('.connection-diagnostics__dot').classes()).toContain(
      'connection-diagnostics__dot--error',
    )
  })

  it('会话 SSE connected 且事件陈旧 → 紧凑相对时间后缀；控制面错误态保留', () => {
    const wrapper = mount(ConnectionDiagnostics, {
      props: {
        sse: {
          connected: false,
          status: 'error',
          lastEventAt: null,
          lastHeartbeatAt: null,
          heartbeatCount: 0,
          lastError: null,
          frames: [],
        epoch: null,
        },
        tokenDiagnostics: {
          status: 'connected',
          heartbeatCount: 2,
          lastEventAt: Date.now() - 125_000,
        },
      },
    })

    expect(wrapper.text()).toContain('错误')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('已连接@2 min ago')
  })
})

import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ConnectionDiagnostics from './ConnectionDiagnostics.vue'

describe('ConnectionDiagnostics：从 ContextTab 抽出的诊断卡', () => {
  it('独立渲染控制面、token 流与版本诊断', () => {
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
        tokenDiagnostics: { status: 'connected', heartbeatCount: 7, lastEventAt: null },
      },
    })
    expect(wrapper.get('[data-testid="connection-diagnostics"]').text()).toContain('已连接')
    expect(wrapper.get('[data-testid="connection-sse-heartbeats"]').text()).toBe('59')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('connected')
    expect(wrapper.text()).toContain('wire v4')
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
    expect(wrapper.text()).toContain('最近心跳')
    expect(wrapper.text()).toContain('网络中断')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('未选择会话')
    expect(wrapper.text()).toContain('wire v4')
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

  it('保留 token 最近事件诊断行', () => {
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
          lastEventAt: 1_700_000_000_000,
        },
      },
    })

    expect(wrapper.text()).toContain('错误')
    expect(wrapper.text()).toContain('最近事件')
  })
})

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
        mode: 'v3',
        wireVersion: 4,
      },
    })
    expect(wrapper.get('[data-testid="connection-diagnostics"]').text()).toContain('已连接')
    expect(wrapper.get('[data-testid="connection-sse-heartbeats"]').text()).toBe('59')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('connected')
    expect(wrapper.text()).toContain('v3 · wire v4')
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
        mode: 'v2',
        wireVersion: 3,
      },
    })

    expect(wrapper.text()).toContain('连接中')
    expect(wrapper.text()).toContain('最近心跳')
    expect(wrapper.text()).toContain('网络中断')
    expect(wrapper.get('[data-testid="connection-token-status"]').text()).toBe('未选择会话')
    expect(wrapper.text()).toContain('v2 · wire v3')
  })

  it('非错误连接状态使用灰度指示器，错误状态仍保留错误色语义', () => {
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
        mode: 'v3',
        wireVersion: 3,
      },
    })
    expect(connected.get('.connection-diagnostics__dot').classes()).toContain(
      'connection-diagnostics__dot--neutral',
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
        mode: 'v3',
        wireVersion: 3,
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
        mode: 'v3',
        wireVersion: 4,
      },
    })

    expect(wrapper.text()).toContain('错误')
    expect(wrapper.text()).toContain('最近事件')
  })
})

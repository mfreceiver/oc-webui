import { effectScope, shallowRef } from 'vue'
import { describe, expect, it } from 'vitest'
import type { SseAdapter } from '../../sse'
import { useWorkspacePresentation } from './useWorkspacePresentation'

describe('useWorkspacePresentation', () => {
  it('只投影 SSE 展示状态，不依赖路由或右栏单例', () => {
    const scope = effectScope()
    const presentation = scope.run(() => useWorkspacePresentation({
      state: {
        connected: true,
        phase: 'connected',
        epoch: 'epoch-1',
        lastEventAt: 42,
        lastError: null,
      },
    } as never))

    expect(presentation?.sse.value).toMatchObject({
      connected: true,
      status: 'connected',
      epoch: 'epoch-1',
      lastEventAt: 42,
    })
    scope.stop()
  })

  it('projects selected token adapter diagnostics and clears them with selection', () => {
    const tokenAdapter = shallowRef<SseAdapter | null>({
      state: { phase: 'connected', lastEventAt: 99 },
    } as never as SseAdapter)
    const scope = effectScope()
    const presentation = scope.run(() => useWorkspacePresentation({
      state: { connected: true, phase: 'connected', epoch: null, lastEventAt: 42, lastError: null },
    } as never, tokenAdapter))!

    expect(presentation.tokenDiagnostics.value).toEqual({ status: 'connected', heartbeatCount: 0, lastEventAt: 99 })
    tokenAdapter.value = null
    expect(presentation.tokenDiagnostics.value).toBeNull()
    scope.stop()
  })
})

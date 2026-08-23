import { effectScope } from 'vue'
import { describe, expect, it } from 'vitest'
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
})

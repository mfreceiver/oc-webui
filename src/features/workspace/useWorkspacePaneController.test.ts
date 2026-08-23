import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useWorkspacePanes } from './useWorkspacePanes'

describe('workspace pane controls', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps compact drawers mutually exclusive', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const scope = effectScope()
    const panes = scope.run(() => useWorkspacePanes())!

    panes.toggleLeft()
    expect(panes.leftOpen.value).toBe(true)
    panes.toggleRight()

    expect(panes.leftOpen.value).toBe(false)
    expect(panes.rightOpen.value).toBe(true)
    scope.stop()
  })
})

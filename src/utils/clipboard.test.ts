import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('copyText', () => {
  it('writes the exact text through the Chromium Clipboard API and returns true', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    await expect(copyText('hello')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello')
  })

  it('propagates Clipboard API rejection without creating a DOM fallback', async () => {
    const denied = new Error('denied')
    const writeText = vi.fn().mockRejectedValue(denied)
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    await expect(copyText('blocked')).rejects.toBe(denied)
    expect(document.body.querySelector('textarea[data-copy-fallback]')).toBeNull()
  })

  it('propagates a synchronous Clipboard API error', async () => {
    const failure = new Error('sync failure')
    const writeText = vi.fn(() => { throw failure })
    vi.stubGlobal('navigator', { clipboard: { writeText } })

    await expect(copyText('error')).rejects.toBe(failure)
  })
})

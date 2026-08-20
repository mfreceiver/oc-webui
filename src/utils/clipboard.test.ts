import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

beforeEach(() => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => true) })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('copyText', () => {
  it('clipboard API 成功时返回 true', async () => {
    vi.mocked(navigator.clipboard.writeText).mockResolvedValue(undefined)
    const result = await copyText('hello')
    expect(result).toBe(true)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('hello')
  })

  it('clipboard API 失败时使用 textarea + execCommand fallback', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('denied'))
    const execCommand = vi.mocked(document.execCommand)
    const result = await copyText('fallback-text')
    expect(result).toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
    // fallback textarea 已被移除
    expect(document.body.querySelector('textarea[data-copy-fallback]')).toBeNull()
  })

  it('clipboard API 失败且 execCommand 也失败时返回 false', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('denied'))
    vi.mocked(document.execCommand).mockReturnValue(false)
    const result = await copyText('fail')
    expect(result).toBe(false)
  })

  it('clipboard API 失败且 execCommand 抛出异常时返回 false', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new Error('denied'))
    vi.mocked(document.execCommand).mockImplementation(() => { throw new Error('exec error') })
    const result = await copyText('error')
    expect(result).toBe(false)
  })
})

import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { handleCodeCopyClick } from './codeCopy'

function flushPromises(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 0) })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => { queueMicrotask(() => queueMicrotask(resolve)) })
}

function deferred<T = void>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function buildBlock(codeText: string, language = 'ts'): { block: HTMLElement; button: HTMLButtonElement; feedback: HTMLElement; code: HTMLElement } {
  const block = document.createElement('div')
  block.setAttribute('data-code-block', '')
  block.innerHTML = [
    '<div class="md-code-toolbar">',
    `<span class="md-code-language" data-code-language>${language}</span>`,
    '<span class="md-code-feedback" data-code-feedback role="status" aria-live="polite"></span>',
    '<button type="button" class="md-code-copy" data-code-copy aria-label="复制代码">复制</button>',
    '</div>',
    `<pre><code>${codeText}</code></pre>`,
  ].join('')
  document.body.appendChild(block)
  const button = block.querySelector('[data-code-copy]') as HTMLButtonElement
  const feedback = block.querySelector('[data-code-feedback]') as HTMLElement
  const code = block.querySelector('code') as HTMLElement
  return { block, button, feedback, code }
}

describe('handleCodeCopyClick', () => {
  let origClipboard: unknown
  let origExecDesc: PropertyDescriptor | undefined
  beforeEach(() => {
    origClipboard = (navigator as unknown as { clipboard?: unknown }).clipboard
    origExecDesc = Object.getOwnPropertyDescriptor(document, 'execCommand')
  })
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (origClipboard === undefined) {
      // @ts-expect-error - navigator.clipboard is readonly in lib.dom; delete for test cleanup
      delete navigator.clipboard
    } else {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard })
    }
    if (origExecDesc) {
      Object.defineProperty(document, 'execCommand', origExecDesc)
    } else {
      delete (document as unknown as { execCommand?: unknown }).execCommand
    }
  })
  it('copy success sends exact code textContent and reports 已复制', async () => {
    const { button, feedback } = buildBlock('const n = 1\n')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    expect(writeText).toHaveBeenCalledWith('const n = 1\n')
    await flushPromises()
    expect(feedback.textContent).toBe('已复制')
  })
  it('rejection reports 复制代码失败，请手动选择复制', async () => {
    const { button, feedback } = buildBlock('hello')
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    await flushPromises()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
  })
  it('sync throw via dispatchEvent does not bubble to ancestor and reports failure', async () => {
    const { block, button, feedback } = buildBlock('hello')
    const parent = document.createElement('div')
    parent.appendChild(block)
    document.body.appendChild(parent)
    const ancestorSpy = vi.fn()
    parent.addEventListener('click', ancestorSpy)
    block.addEventListener('click', handleCodeCopyClick as unknown as EventListener)
    const writeText = vi.fn(() => { throw new Error('sync boom') })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    expect(ancestorSpy).not.toHaveBeenCalled()
    // direct handler still returns true and does not propagate exception via direct call
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(() => handleCodeCopyClick(event)).not.toThrow()
    expect(handleCodeCopyClick(event)).toBe(true)
    parent.remove()
  })
  it('sync throw still returns true and does not propagate', async () => {
    const { button, feedback } = buildBlock('x')
    const writeText = vi.fn(() => { throw new Error('sync') })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
  })
  // F-028：clipboard 不可用/缺 writeText 时经 copyText 走 textarea + execCommand
  // 降级分支（happy-dom 模拟）——execCommand 成败决定反馈文案。
  it('F-028 missing clipboard falls back to textarea branch and succeeds via execCommand', async () => {
    const { button, feedback } = buildBlock('hello')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    const seen: string[] = []
    const execSpy = vi.fn((): boolean => {
      const fallback = document.querySelector<HTMLTextAreaElement>('textarea[data-copy-fallback]')
      seen.push(fallback !== null && fallback.value === 'hello' ? 'textarea-ok' : 'no-textarea')
      return true
    })
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    await flushPromises()
    expect(execSpy).toHaveBeenCalledWith('copy')
    expect(seen).toEqual(['textarea-ok'])
    expect(feedback.textContent).toBe('已复制')
  })
  it('F-028 missing writeText property falls back; execCommand false reports failure', async () => {
    const { button, feedback } = buildBlock('hello')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {} })
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    await flushPromises()
    expect(execSpy).toHaveBeenCalledWith('copy')
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
  })
  it('F-028 clipboard rejection falls back to textarea branch (execCommand success)', async () => {
    const { button, feedback } = buildBlock('hello')
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const execSpy = vi.fn((): boolean => true)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('hello')
    expect(execSpy).toHaveBeenCalledWith('copy')
    expect(feedback.textContent).toBe('已复制')
  })
  it('F-028 clipboard rejection + fallback failure reports failure verbatim', async () => {
    const { button, feedback } = buildBlock('hello')
    const writeText = vi.fn().mockRejectedValue(new Error('x'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    handleCodeCopyClick(event)
    await flushPromises()
    expect(execSpy).toHaveBeenCalledWith('copy')
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
  })
  it('empty code calls writeText with empty string', async () => {
    const { button, feedback } = buildBlock('')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    expect(handleCodeCopyClick(event)).toBe(true)
    expect(writeText).toHaveBeenCalledWith('')
    await flushPromises()
    expect(feedback.textContent).toBe('已复制')
  })
  it('exact textContent preserves whitespace and newlines', async () => {
    const codeText = '  a  \n\tb\n'
    const { button, feedback } = buildBlock(codeText)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    handleCodeCopyClick(event)
    expect(writeText).toHaveBeenCalledWith(codeText)
    await flushPromises()
    expect(feedback.textContent).toBe('已复制')
  })
  it('two different buttons feedback timers are isolated (2400ms)', async () => {
    vi.useFakeTimers()
    const { button: btnA, feedback: fbA } = buildBlock('a')
    const { button: btnB, feedback: fbB } = buildBlock('b')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const eventA = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eventA, 'target', { value: btnA })
    handleCodeCopyClick(eventA)
    await flushMicrotasks()
    expect(fbA.textContent).toBe('已复制')
    vi.advanceTimersByTime(1000)
    const eventB = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eventB, 'target', { value: btnB })
    handleCodeCopyClick(eventB)
    await flushMicrotasks()
    expect(fbB.textContent).toBe('已复制')
    expect(fbA.textContent).toBe('已复制')
    vi.advanceTimersByTime(1400) // 2400 from A, 1400 from B
    expect(fbA.textContent).toBe('')
    expect(fbB.textContent).toBe('已复制')
    vi.advanceTimersByTime(1000) // 2400 from B
    expect(fbB.textContent).toBe('')
  })
  it('same button repeat click replaces old timer (2400ms)', async () => {
    vi.useFakeTimers()
    const { button, feedback } = buildBlock('hello')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event1 = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event1, 'target', { value: button })
    handleCodeCopyClick(event1)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('已复制')
    vi.advanceTimersByTime(1000)
    expect(feedback.textContent).toBe('已复制')
    const event2 = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event2, 'target', { value: button })
    handleCodeCopyClick(event2)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('已复制')
    vi.advanceTimersByTime(1400) // 2400 from first, but should still be visible because second reset
    expect(feedback.textContent).toBe('已复制')
    vi.advanceTimersByTime(1000) // 2400 from second
    expect(feedback.textContent).toBe('')
  })
  it('timer does not throw after node removed', async () => {
    vi.useFakeTimers()
    const { block, button, feedback } = buildBlock('hello')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    handleCodeCopyClick(event)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('已复制')
    block.remove()
    expect(() => vi.advanceTimersByTime(2400)).not.toThrow()
    expect(feedback.textContent).toBe('')
  })
  it('nested button child target still triggers copy', async () => {
    const { block, button, feedback } = buildBlock('const n = 1\n')
    const inner = document.createElement('span')
    inner.textContent = '复制'
    button.appendChild(inner)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: inner })
    expect(handleCodeCopyClick(event)).toBe(true)
    expect(writeText).toHaveBeenCalled()
    await flushPromises()
    expect(feedback.textContent).toBe('已复制')
    block.remove()
  })
  it('non-copy target returns false and does not call clipboard', () => {
    const { block } = buildBlock('hello')
    const p = document.createElement('p')
    p.textContent = 'hello'
    block.appendChild(p)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: p })
    expect(handleCodeCopyClick(event)).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
  })
  it('F-028 fallback via execCommand is attempted on sync clipboard throw', async () => {
    const { button, feedback } = buildBlock('hello')
    const writeText = vi.fn(() => { throw new Error('sync') })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const execSpy = vi.fn((): boolean => true)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: button })
    handleCodeCopyClick(event)
    await flushPromises()
    expect(execSpy).toHaveBeenCalledWith('copy')
    expect(feedback.textContent).toBe('已复制')
  })
  it('generation: A pending, B later success wins over A late failure (same button)', async () => {
    vi.useFakeTimers()
    const { button, feedback } = buildBlock('hello')
    const dA = deferred<void>()
    const dB = deferred<void>()
    const writeText = vi.fn().mockImplementation(() => dA.promise).mockImplementationOnce(() => dA.promise).mockImplementationOnce(() => dB.promise)
    // vi.fn().mockReturnValueOnce does not work with deferred because need sequential; use implementation as above but correct order
    // reset to proper sequence
    writeText.mockReset()
    writeText.mockReturnValueOnce(dA.promise as unknown as Promise<void>).mockReturnValueOnce(dB.promise as unknown as Promise<void>)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const eA = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eA, 'target', { value: button })
    handleCodeCopyClick(eA)
    const eB = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eB, 'target', { value: button })
    handleCodeCopyClick(eB)
    dB.resolve()
    await flushMicrotasks()
    expect(feedback.textContent).toBe('已复制')
    expect(writeText).toHaveBeenCalledTimes(2)
    dA.reject(new Error('late fail'))
    await flushMicrotasks()
    expect(feedback.textContent).toBe('已复制')
    vi.advanceTimersByTime(2400)
    expect(feedback.textContent).toBe('')
  })
  it('generation: A pending, B later failure wins over A late success (same button)', async () => {
    vi.useFakeTimers()
    const { button, feedback } = buildBlock('hello')
    const dA = deferred<void>()
    const dB = deferred<void>()
    const writeText = vi.fn()
    writeText.mockReturnValueOnce(dA.promise as unknown as Promise<void>).mockReturnValueOnce(dB.promise as unknown as Promise<void>)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const eA = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eA, 'target', { value: button })
    handleCodeCopyClick(eA)
    const eB = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eB, 'target', { value: button })
    handleCodeCopyClick(eB)
    dB.reject(new Error('B fail'))
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    dA.resolve()
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    vi.advanceTimersByTime(2400)
    expect(feedback.textContent).toBe('')
  })
  it('generation: old pending cannot override immediate missing API failure', async () => {
    vi.useFakeTimers()
    const { button, feedback } = buildBlock('code')
    const dA = deferred<void>()
    const writeText = vi.fn().mockReturnValue(dA.promise as unknown as Promise<void>)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const eA = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eA, 'target', { value: button })
    handleCodeCopyClick(eA)
    // second click with missing API → copyText 同步进入 textarea 回退（execCommand 失败）
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    const eB = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eB, 'target', { value: button })
    handleCodeCopyClick(eB)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    dA.resolve()
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    vi.advanceTimersByTime(2400)
    expect(feedback.textContent).toBe('')
  })
  it('generation: old pending cannot override immediate sync throw failure', async () => {
    vi.useFakeTimers()
    const { button, feedback } = buildBlock('code')
    const dA = deferred<void>()
    const writeTextPending = vi.fn().mockReturnValue(dA.promise as unknown as Promise<void>)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: writeTextPending } })
    const eA = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eA, 'target', { value: button })
    handleCodeCopyClick(eA)
    const writeTextThrow = vi.fn(() => { throw new Error('sync') })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: writeTextThrow } })
    const execSpy = vi.fn((): boolean => false)
    ;(document as unknown as { execCommand: unknown }).execCommand = execSpy
    const eB = new MouseEvent('click', { bubbles: true, cancelable: true })
    Object.defineProperty(eB, 'target', { value: button })
    handleCodeCopyClick(eB)
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    dA.resolve()
    await flushMicrotasks()
    expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
    vi.advanceTimersByTime(2400)
    expect(feedback.textContent).toBe('')
  })
})

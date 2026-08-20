const RESET_MS = 2400
const resetTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>()
const opTokens = new WeakMap<HTMLButtonElement, number>()
let seq = 0

function setFeedback(button: HTMLButtonElement, message: string): void {
  const block = button.closest<HTMLElement>('[data-code-block]')
  const feedback = block?.querySelector<HTMLElement>('[data-code-feedback]')
  if (feedback === undefined || feedback === null) return
  feedback.textContent = message
  const previous = resetTimers.get(button)
  if (previous !== undefined) clearTimeout(previous)
  resetTimers.set(button, setTimeout(() => {
    feedback.textContent = ''
    resetTimers.delete(button)
  }, RESET_MS))
}

export function handleCodeCopyClick(event: MouseEvent): boolean {
  if (!(event.target instanceof Element)) return false
  const button = event.target.closest<HTMLButtonElement>('[data-code-copy]')
  if (button === null) return false
  event.preventDefault()
  event.stopPropagation()
  const code = button.closest('[data-code-block]')?.querySelector('code')?.textContent ?? ''
  const writeText = navigator.clipboard?.writeText
  const token = ++seq
  opTokens.set(button, token)
  if (typeof writeText !== 'function') {
    setFeedback(button, '复制代码失败，请手动选择复制')
    return true
  }
  try {
    void writeText.call(navigator.clipboard, code).then(
      () => { if (opTokens.get(button) === token) setFeedback(button, '已复制') },
      () => { if (opTokens.get(button) === token) setFeedback(button, '复制代码失败，请手动选择复制') },
    )
  } catch {
    if (opTokens.get(button) === token) setFeedback(button, '复制代码失败，请手动选择复制')
  }
  return true
}

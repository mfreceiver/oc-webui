import { copyText } from '../utils/clipboard'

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
  const token = ++seq
  opTokens.set(button, token)
  // Chromium-only baseline: surface Clipboard API failures as inline feedback.
  void copyText(code).then(
    (copied) => {
      if (opTokens.get(button) !== token) return
      setFeedback(button, copied ? '已复制' : '复制代码失败，请手动选择复制')
    },
    () => {
      if (opTokens.get(button) !== token) return
      setFeedback(button, '复制代码失败，请手动选择复制')
    },
  )
  return true
}

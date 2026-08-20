/**
 * src/utils/clipboard.ts —— 剪贴板复制工具函数。
 *
 * 从 SessionActionMenu.vue:80-108 的 copySessionId 实现提取泛化：
 * clipboard API 优先，失败时回退 textarea + execCommand('copy') 降级路径。
 */

/**
 * 将文本复制到系统剪贴板。
 * 优先使用 navigator.clipboard.writeText，失败时回退 textarea fallback。
 * @returns 是否成功复制
 */
export async function copyText(text: string): Promise<boolean> {
  let copied = false
  try {
    await navigator.clipboard.writeText(text)
    copied = true
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.dataset.copyFallback = ''
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      copied = document.execCommand('copy')
    } catch {
      copied = false
    } finally {
      textarea.remove()
    }
  }
  return copied
}

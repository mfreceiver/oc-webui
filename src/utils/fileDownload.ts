/**
 * 文件裸字节下载触发（P5 /file/raw 通道的 UI 侧统一出口）。
 *
 * 语义沿革：批次④ FilesTab 内联实现 → 终审 BLOCK① 抽出共享（ChatView 文件
 * 入口下载链路接入）→ hygiene 批次 FilesTab 换接收敛（内联副本拆除）。
 * click 同步发起下载后立即回收安全；click 抛异常也经 finally revoke
 * （不留泄漏窗口，与 FilePreview 本地副本同款语义）。
 */

/** 触发浏览器下载：blob 经 objectURL 挂到临时 a[download] 并同步 click。 */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  try {
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 从相对文件路径派生下载文件名（末段）。renderer gate 已保证 path 无前导 `/`、
 * 无反斜杠、无 `.`/`..` 段；末段为空（尾斜杠）时回退到最末非空段，全空回退
 * 'download'（getFileRaw 的 assertSafeFilePath 对空 path 已 fail-closed，此为
 * 纵深兜底）。
 */
export function basenameFromPath(path: string): string {
  const segments = path.split('/')
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i]
    if (segment !== undefined && segment !== '') return segment
  }
  return 'download'
}

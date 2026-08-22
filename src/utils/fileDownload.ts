/**
 * 文件裸字节下载触发（P5 /file/raw 通道的 UI 侧统一出口）。
 *
 * 语义与 FilesTab.downloadFile 内联实现同型（批次④建立）：objectURL →
 * a[download] click → revoke（click 同步发起下载后立即回收安全）。
 *
 * 终审 BLOCK①（评审）抽出为共享 util：markdown 文件入口（renderer 中和为
 * href="#" + data-file-path）的 ChatView 下载链路与 FilesTab 列表下载共用
 * 同一实现。FilesTab 本轮写域外，仍持内联副本——后续机械批次可换接此处。
 */

/** 触发浏览器下载：blob 经 objectURL 挂到临时 a[download] 并同步 click。 */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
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

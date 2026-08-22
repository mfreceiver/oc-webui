/**
 * src/utils/fileContentType.ts —— P5 raw 通道 Content-Type 分流共享纯函数。
 *
 * 批次⑥抽取（FilePreview.vue → 共享模块）：FileBrowseDialog 与 FilePreview
 * 同为 /file/raw 裸字节查看器，分流语义完全一致（服务端按文件真实 MIME 保真
 * 下发；非法/未知回退 application/octet-stream），抽至 utils 单一事实源，
 * 两端共同 import（模块化取舍见批次⑥报告：语义零差异 → 共享；组件态机/
 * objectURL 生命周期各自保留）。
 */

/** objectURL/blob 预览白名单（显式四项；SVG/HTML 一律不预览——白名单外走下载/降级）。 */
export const IMAGE_PREVIEW_MIME_WHITELIST: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
])

/**
 * 文本渲染阈值：超限文本不再注入 DOM（防超大字符串拖垮渲染），由消费方
 * 决定降级形态（FilePreview：已持有 text → 转 Blob 下载；FileBrowseDialog：
 * 提示改走文件列表下载）。
 */
export const TEXT_PREVIEW_MAX_CHARS = 200_000

/** Content-Type → 展示分流（纯函数）。 */
export type RawViewKind =
  | 'image'
  | 'text'
  | 'text-probe'
  | 'binary'

/**
 * Content-Type 头归一：取 `;` 前的 type/subtype、去空白、小写
 * （`Image/PNG; charset=x` → `image/png`）；缺失 → ''。
 */
export function normalizeContentType(contentType: string | null): string {
  if (contentType === null) return ''
  return contentType.split(';')[0]!.trim().toLowerCase()
}

/**
 * Content-Type 分流（纯函数）：
 *  - 白名单命中 → image；
 *  - text/*、application/json、*+json → text；
 *  - 缺失（服务端保真契约下罕见，仅退化链路）→ text-probe：按文本尝试，
 *    字节级 NUL 探测（looksBinaryText）失败则按 binary 处理；
 *  - 其余 → binary（不预览，下载/降级提示）。
 * 白名单为精确集合匹配：非法/畸形 Content-Type 天然不命中任何白名单成员，
 * 按 binary fail-safe（分流结构保证，无需独立语法层）。
 */
export function classifyRawContentType(contentType: string | null): RawViewKind {
  const normalized = normalizeContentType(contentType)
  if (normalized === '') return 'text-probe'
  if (IMAGE_PREVIEW_MIME_WHITELIST.has(normalized)) return 'image'
  if (
    normalized.startsWith('text/')
    || normalized === 'application/json'
    || normalized.endsWith('+json')
  ) {
    return 'text'
  }
  return 'binary'
}

/** 缺类型文本尝试的字节探测：含 NUL 视为二进制（不可读文本 → 下载/降级）。 */
export function looksBinaryText(text: string): boolean {
  return text.includes('\u0000')
}

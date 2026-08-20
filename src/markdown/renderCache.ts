// src/markdown/renderCache.ts
//
// F-041（审计整改 B6）：ChatView rows 级 renderMarkdown 记忆化。
//
// 动机：rows computed 对全部消息每次失效都重跑 renderMarkdown（markdown-it 渲染
// + DOMPurify 终检），流式期间的无关响应式更新（输入框/横幅/目录状态）也会带动
// 全量重渲染——大列表下重复计算显著。
//
// 语义（按方案 §3-B6 冻结）：
//   - LRU 上限固定 500，最旧先淘汰（Map 插入序实现「最近使用」语义：命中重插）
//   - 缓存键 = renderer 代次 + highlighter 就绪代次 + 稳定消息标识 + 完整
//     Markdown 文本直接全文入键（禁短哈希——键冲突即静默错文，全文入键把冲突
//     概率归零，代价只是键串内存，500 条上限约束了总占用）
//   - highlighter 就绪翻转 → 代次入键 → 全部旧条目一次性 miss 全失效重建
//     （重建调用次数上限 = 缓存内条目数，见 renderCache.test.ts 数值断言）
//   - 无稳定 ID 行不缓存（直调；多为本地回显/无骨架瞬态行，避免污染容量）
//   - renderMarkdown 本身纯函数 + renderer 配置运行期不变 → renderer 代次恒 0，
//     保留在键内是给未来渲染配置变更留的失效通道
import { onHighlighterReady, renderMarkdown } from './renderer'

const CACHE_CAPACITY = 500

let rendererEpoch = 0
let highlighterEpoch = 0

// 模块自接线：就绪翻转推进代次（键全量失配 = 一次性失效重建）。
onHighlighterReady(() => {
  highlighterEpoch += 1
})

/** 测试钩子：推进 renderer 代次（生产恒 0——渲染配置运行期不变）。 */
export function bumpRendererEpochForTests(): void {
  rendererEpoch += 1
}

/** 测试钩子：读取当前代次。 */
export function epochsForTests(): { renderer: number; highlighter: number } {
  return { renderer: rendererEpoch, highlighter: highlighterEpoch }
}

const cache = new Map<string, string>()

/**
 * rows 级记忆化渲染。messageId 为消息稳定 ID（SessionSkeleton 投影 id）；
 * null = 无稳定 ID 行，直调不缓存。
 */
export function cachedRenderMarkdown(text: string, messageId: string | null): string {
  if (messageId === null) return renderMarkdown(text)
  const key = `${rendererEpoch}:${highlighterEpoch}\u0000${messageId}\u0000${text}`
  const hit = cache.get(key)
  if (hit !== undefined) {
    // LRU 近期性刷新：命中条目重插到末尾（Map 迭代序 = 插入序，首键即最旧）
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const html = renderMarkdown(text)
  cache.set(key, html)
  if (cache.size > CACHE_CAPACITY) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return html
}

/** 测试钩子：当前缓存条目数。 */
export function cacheSizeForTests(): number {
  return cache.size
}

/** 测试钩子：清空缓存。 */
export function clearCacheForTests(): void {
  cache.clear()
}

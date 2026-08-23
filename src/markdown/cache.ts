import { onHighlighterReady, renderMarkdown } from './renderer'

const MAX_ENTRIES = 500
let rendererEpoch = 0
let highlighterEpoch = 0

onHighlighterReady(() => {
  highlighterEpoch += 1
})

const cache = new Map<string, string>()

export function bumpRendererEpochForTests(): void {
  rendererEpoch += 1
}

export function epochsForTests(): { renderer: number; highlighter: number } {
  return { renderer: rendererEpoch, highlighter: highlighterEpoch }
}

export function cachedRenderMarkdown(text: string, messageId: string | null): string {
  if (messageId === null) return renderMarkdown(text)

  const key = `${rendererEpoch}:${highlighterEpoch}\u0000${messageId}\u0000${text}`
  const existing = cache.get(key)
  if (existing !== undefined) {
    cache.delete(key)
    cache.set(key, existing)
    return existing
  }

  const html = renderMarkdown(text)
  cache.set(key, html)
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  return html
}

export function cacheSizeForTests(): number {
  return cache.size
}

export function clearCacheForTests(): void {
  cache.clear()
}

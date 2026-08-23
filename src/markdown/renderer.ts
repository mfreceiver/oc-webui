import { createMarkdown } from './createMarkdown'
import { sanitizeMarkdown } from './sanitizer'

export {
  ensureHighlighter,
  isHighlighterReady,
  offHighlighterReady,
  onHighlighterReady,
  shikiLoadCalls,
} from './highlighter'
export { fileLinksEnabled } from './plugins/links'
export { isSafeShikiStyle } from './sanitizer'

const markdown = createMarkdown()

export function renderMarkdown(src: string | null | undefined): string {
  if (src === null || src === undefined || src === '') return ''
  try {
    return sanitizeMarkdown(markdown.render(src))
  } catch {
    return ''
  }
}

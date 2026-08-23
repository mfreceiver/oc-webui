import DOMPurify from 'dompurify'
import type { Config } from 'dompurify'
import { escapeHtml } from './plugins/fences'

const FORBIDDEN_TAGS = [
  'img', 'picture', 'source',
  'script', 'iframe', 'embed', 'object', 'audio', 'video', 'track', 'style',
]

const FORBIDDEN_ATTRIBUTES = [
  'src', 'srcset', 'srcdoc', 'background', 'poster', 'formaction', 'ping', 'xlink:href',
]

const SANITIZE_CONFIG = {
  FORBID_TAGS: FORBIDDEN_TAGS,
  FORBID_ATTR: FORBIDDEN_ATTRIBUTES,
} satisfies Config

const STYLE_DECLARATION_RE =
  /^(?:--shiki-[a-z0-9-]+|color|background-color|font-weight|font-style|text-decoration)\s*:\s*(?:#[0-9a-f]{3,8}|var\(--shiki-[a-z0-9-]+\)|rgba?\([\d ,.%]+\)|bold|bolder|normal|italic|oblique|underline|line-through)$/i

export function isSafeShikiStyle(style: string): boolean {
  if (style.length > 512) return false
  return style
    .split(';')
    .every((declaration) => declaration.trim() === '' || STYLE_DECLARATION_RE.test(declaration.trim()))
}

const purifier: ReturnType<typeof DOMPurify> = DOMPurify(
  typeof window !== 'undefined' ? window : undefined,
)

if (purifier.isSupported) {
  purifier.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? ''
      if (/^(https?:)?\/\//i.test(href.trim())) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      } else {
        node.removeAttribute('target')
        node.removeAttribute('rel')
      }
    }
    if (node.nodeType === 1 && node.hasAttribute('style')) {
      const style = node.getAttribute('style') ?? ''
      if (!isSafeShikiStyle(style)) node.removeAttribute('style')
    }
  })
}

/** The sole terminal trust boundary for all HTML emitted by the markdown pipeline. */
export function sanitizeMarkdown(html: string): string {
  if (!purifier.isSupported) return escapeHtml(html)
  const clean = purifier.sanitize(html, SANITIZE_CONFIG)
  return typeof clean === 'string' ? clean : ''
}

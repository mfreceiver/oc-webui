import type { MarkdownIt } from 'markdown-it'
import { highlightFence, requestLanguage, type FenceLanguage } from '../highlighter'

const HIGHLIGHT_LANGUAGES = new Set<FenceLanguage>([
  'bash', 'javascript', 'json', 'markdown', 'python', 'typescript',
])

const LANGUAGE_ALIASES: Readonly<Record<string, FenceLanguage | null>> = {
  '': null,
  txt: null,
  text: null,
  plain: null,
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
}

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (character) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  )

function fenceLanguage(info: string): { raw: string; language: FenceLanguage | null } {
  const raw = info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? ''
  if (Object.prototype.hasOwnProperty.call(LANGUAGE_ALIASES, raw)) {
    return { raw, language: LANGUAGE_ALIASES[raw] ?? null }
  }
  const candidate = raw as FenceLanguage
  return { raw, language: HIGHLIGHT_LANGUAGES.has(candidate) ? candidate : null }
}

function renderFallback(rawCode: string, rawLanguage: string): string {
  const languageClass = rawLanguage === '' ? '' : ` class="language-${escapeHtml(rawLanguage)}"`
  return `<pre><code${languageClass}>${escapeHtml(rawCode)}</code></pre>\n`
}

function renderBlock(preHtml: string, rawLanguage: string): string {
  const language = escapeHtml(rawLanguage === '' ? 'text' : rawLanguage)
  return [
    '<div class="md-code-block" data-code-block>',
    '<div class="md-code-toolbar">',
    `<span class="md-code-language" data-code-language>${language}</span>`,
    '<span class="md-code-feedback" data-code-feedback role="status" aria-live="polite"></span>',
    '<button type="button" class="md-code-copy" data-code-copy aria-label="复制代码">复制</button>',
    '</div>',
    preHtml,
    '</div>\n',
  ].join('')
}

export function installFences(markdown: MarkdownIt): void {
  markdown.renderer.rules.fence = (tokens, index) => {
    const token = tokens[index]
    if (token === undefined) return ''
    const { raw, language } = fenceLanguage(token.info)
    const highlighted = language === null ? null : highlightFence(token.content, language)
    if (highlighted !== null) return renderBlock(`${highlighted}\n`, raw)
    if (language !== null) void requestLanguage(language)
    return renderBlock(renderFallback(token.content, raw), raw)
  }
}

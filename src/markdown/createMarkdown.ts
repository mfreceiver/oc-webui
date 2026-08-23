import MarkdownIt from 'markdown-it'
import type { MarkdownIt as MarkdownItInstance } from 'markdown-it'
import { installFences } from './plugins/fences'
import { installLinks } from './plugins/links'

export function createMarkdown(): MarkdownItInstance {
  const markdown = new MarkdownIt({
    html: false,
    linkify: false,
    typographer: false,
    breaks: false,
  })
  installLinks(markdown)
  installFences(markdown)
  return markdown
}

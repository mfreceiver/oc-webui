import { describe, expect, it, vi } from 'vitest'

async function freshModules() {
  vi.resetModules()
  const renderer = await import('./renderer')
  const highlighter = await import('./highlighter')
  return { renderer, highlighter }
}

describe('F-040 Shiki language-granular lazy loading', () => {
  it('plain text, language-less fences, and unknown fences trigger no grammar import', async () => {
    const { renderer } = await freshModules()
    expect(renderer.renderMarkdown('普通文本 **加粗**')).toContain('<strong>加粗</strong>')
    expect(renderer.renderMarkdown('```plain\nconst x = 1\n```')).toContain('class="language-plain"')
    expect(renderer.renderMarkdown('```rust\nfn main() {}\n```')).toContain('class="language-rust"')
    expect(renderer.shikiLoadCalls()).toBe(0)
  })

  it('imports each requested grammar once and replaces fallback output after settlement', async () => {
    const { renderer } = await freshModules()
    const typescriptFallback = renderer.renderMarkdown('```ts\nconst a = "<b>"\n```')
    expect(typescriptFallback).toContain('<code class="language-ts">')
    expect(typescriptFallback).not.toContain('class="shiki')
    expect(renderer.shikiLoadCalls()).toBe(1)

    renderer.renderMarkdown('```ts\nconst b = 2\n```')
    expect(renderer.shikiLoadCalls()).toBe(1)
    renderer.renderMarkdown('```js\nconst c = 3\n```')
    expect(renderer.shikiLoadCalls()).toBe(2)

    expect(await renderer.ensureHighlighter()).toBe(true)
    expect(renderer.renderMarkdown('```ts\nconst a = 1\n```')).toContain(
      'class="shiki shiki-themes github-light github-dark"',
    )
    expect(renderer.renderMarkdown('```js\nconst c = 3\n```')).toContain('class="shiki')
    expect(renderer.shikiLoadCalls()).toBe(2)
  })

  it('notifies for every newly loaded grammar by toggling the historical boolean token', async () => {
    const { renderer } = await freshModules()
    const seen: boolean[] = []
    const callback = (ready: boolean) => { seen.push(ready) }
    renderer.onHighlighterReady(callback)

    renderer.renderMarkdown('```ts\nconst a = 1\n```')
    await renderer.ensureHighlighter()
    expect(seen).toEqual([true])

    renderer.renderMarkdown('```python\nx = 1\n```')
    await renderer.ensureHighlighter()
    expect(seen).toEqual([true, false])

    const lateSeen: boolean[] = []
    const lateCallback = (ready: boolean) => { lateSeen.push(ready) }
    renderer.onHighlighterReady(lateCallback)
    expect(lateSeen).toEqual([false])
    renderer.offHighlighterReady(callback)
    renderer.offHighlighterReady(lateCallback)
  })

  it('does not memoize a failed grammar load and retries on the next render', async () => {
    const { renderer, highlighter } = await freshModules()
    const restore = highlighter.setLanguageLoaderForTests('typescript', () =>
      Promise.reject(new Error('transient grammar failure')),
    )

    renderer.renderMarkdown('```ts\nconst failed = true\n```')
    expect(await renderer.ensureHighlighter()).toBe(false)
    expect(renderer.shikiLoadCalls()).toBe(1)
    restore()

    const retryFallback = renderer.renderMarkdown('```ts\nconst retried = true\n```')
    expect(retryFallback).not.toContain('class="shiki')
    expect(renderer.shikiLoadCalls()).toBe(2)
    expect(await renderer.ensureHighlighter()).toBe(true)
    expect(renderer.renderMarkdown('```ts\nconst retried = true\n```')).toContain('class="shiki')
  })
})

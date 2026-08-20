import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

function declarations(block: string): Map<string, string> {
  return new Map(
    [...block.matchAll(/(--toast-(?:bg|fg|success-container|warning-container|error-container))\s*:\s*([^;]+);/g)]
      .map(([, name, value]) => [name, value.trim()]),
  )
}

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

describe('visual token contracts', () => {
  it('defines synchronized toast tokens in each theme and consumes base tokens in the shell toast', async () => {
    const [css, shell] = await Promise.all([
      source('../src/style.css'),
      source('../src/views/MainShell.vue'),
    ])
    const light = declarations(css.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '')
    const dark = declarations(css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '')
    const systemDark = declarations(
      css.match(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?:root\s*\{([\s\S]*?)\n\s*\}\n\}/)?.[1] ?? '',
    )

    for (const [theme, tokens] of [['light', light], ['dark', dark], ['system dark', systemDark]] as const) {
      expect(Object.fromEntries(tokens), theme).toEqual(expect.objectContaining({
        '--toast-bg': expect.any(String),
        '--toast-fg': expect.any(String),
        '--toast-success-container': expect.any(String),
        '--toast-warning-container': expect.any(String),
        '--toast-error-container': expect.any(String),
      }))
    }
    expect(Object.fromEntries(dark)).toEqual(Object.fromEntries(systemDark))
    expect(shell).toMatch(/\.shell__toast[\s\S]*?z-index:\s*var\(--z-toast\)/)
    expect(shell).toMatch(/\.shell__toast[\s\S]*?background:\s*var\(--toast-bg\)/)
    expect(shell).toMatch(/\.shell__toast[\s\S]*?color:\s*var\(--toast-fg\)/)
  })

  it('leaves the composer input row as its only local focus ring', async () => {
    const composer = await source('../src/components/chat/ChatComposer.vue')
    expect(composer).toMatch(/\.composer__row:focus-within[\s\S]*?box-shadow:\s*0 0 0 2px var\(--focus-ring-color\)/)
    expect(composer).toMatch(
      /\.composer__row\s+\.composer__textarea:focus-visible,[\s\S]*?\.composer__row\s+\.composer__btn:focus-visible\s*\{[\s\S]*?box-shadow:\s*none;/,
    )
  })
})

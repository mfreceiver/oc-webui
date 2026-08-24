import { describe, expect, it } from 'vitest'

describe('LeftPane：header visual contracts', () => {
  it('uses equal grid tracks so the wordmark remains centered despite unequal edge controls', async () => {
    const source = await import('./LeftPane.vue?raw')

    expect(source.default).toMatch(
      /\.left-pane__header\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*1fr auto 1fr;/s,
    )
    expect(source.default).toMatch(/\.left-pane__sse-dot\s*\{[^}]*justify-self:\s*start;/s)
    expect(source.default).toMatch(/\.left-pane__theme-toggle\s*\{[^}]*justify-self:\s*end;/s)
    expect(source.default).not.toMatch(/\.left-pane__theme-toggle\s*\{[^}]*margin-left:\s*auto;/s)
  })

  it('keeps the connection icon neutral while preserving status labels on the trigger', async () => {
    const source = await import('./LeftPane.vue?raw')

    expect(source.default).toMatch(/class="left-pane__sse-dot"/)
    expect(source.default).not.toMatch(/left-pane__sse-dot--(?:neutral|error)/)
    expect(source.default).toMatch(/\.left-pane__sse-dot\s*\{[^}]*color:\s*var\(--on-surface-variant\);/s)
    expect(source.default).not.toMatch(/\.left-pane__sse-dot--error/)
    expect(source.default).toMatch(/:title="SSE_LABEL\[sseStatus\]"/)
    expect(source.default).toMatch(/:aria-label="SSE_LABEL\[sseStatus\]"/)
  })
})

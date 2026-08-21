import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

describe('Batch C Task 4: Motion Consistency and Session-Row Density (source contract)', () => {
  it('T4-C2: ChatComposer send/stop disabled share opacity token and cursor not-allowed while preserving focus ring', async () => {
    const s = await source('../src/components/chat/ChatComposer.vue')
    // both disabled states must consume the B3 opacity token (literal 0.45 replaced)
    const opacityMatches = s.match(/opacity:\s*var\(--opacity-disabled\)/g) ?? []
    expect(opacityMatches.length).toBeGreaterThanOrEqual(2)
    expect(s).toContain('cursor: not-allowed')
    // ensure both selectors exist with disabled pseudo
    expect(s).toMatch(/\.composer__btn--send:disabled/)
    expect(s).toMatch(/\.composer__btn--stop:disabled/)
    // each disabled block must contain both properties
    expect(s).toMatch(/\.composer__btn--send:disabled[\s\S]*?opacity:\s*var\(--opacity-disabled\)/)
    expect(s).toMatch(/\.composer__btn--send:disabled[\s\S]*?cursor:\s*not-allowed/)
    expect(s).toMatch(/\.composer__btn--stop:disabled[\s\S]*?opacity:\s*var\(--opacity-disabled\)/)
    expect(s).toMatch(/\.composer__btn--stop:disabled[\s\S]*?cursor:\s*not-allowed/)
    // focus ring remains with the directory accent falling back to the global token.
    expect(s).toMatch(/\.composer__row:focus-within[\s\S]*?box-shadow:\s*0 0 0 2px var\(--composer-accent, var\(--focus-ring-color\)\)/)
    // layout: row flex preserved
    expect(s).toContain('.composer__row')
  })

  it('B3: global reduce-motion block pins duration to 0.01ms and iteration-count to 1 (anti spinner-strobe)', async () => {
    const s = await source('../src/style.css')
    const block = s.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/)
    expect(block).not.toBeNull()
    expect(block![0]).toContain('animation-duration: 0.01ms !important')
    expect(block![0]).toContain('animation-iteration-count: 1 !important')
    expect(block![0]).toContain('transition-duration: 0.01ms !important')
  })

  it('T4-C3: SessionRow root 48px and interactive targets min-height 36px preserve indent/ellipsis/hover/focus', async () => {
    const s = await source('../src/components/panes/SessionRow.vue')
    expect(s).toContain('height: 48px')
    // expand and select must have min-height 36px
    expect(s).toMatch(/\.session-row__expand[\s\S]*?min-height:\s*36px/)
    expect(s).toMatch(/\.session-row__select[\s\S]*?min-height:\s*36px/)
    // generic guard for at least one min-height 36px
    expect(s).toMatch(/min-height:\s*36px/)
    // ellipsis preserved on title/subtitle
    expect(s).toContain('text-overflow: ellipsis')
    expect(s).toContain('overflow: hidden')
    // hover/focus behaviors preserved
    expect(s).toMatch(/\.session-row:hover/)
    expect(s).toMatch(/\.session-row__expand:hover/)
    expect(s).toMatch(/\.session-row__expand:focus-visible/)
    expect(s).toMatch(/\.session-row__menu:hover/)
  })

  it('T4-C4: SessionRow subtitle numeric tabular-nums and keyboard focus elevation remain', async () => {
    const s = await source('../src/components/panes/SessionRow.vue')
    expect(s).toMatch(/\.session-row__subtitle-text[\s\S]*?font-variant-numeric:\s*tabular-nums/)
    // also generic tabular-nums present
    expect(s).toContain('tabular-nums')
    // focus-visible elevation not removed (session-row focus styles or menu)
    expect(s).toMatch(/:focus-visible/)
  })

  it('RecentSessionsSection: child row interactive target min-height 36px preserves 30px indent, ellipsis, hover/focus', async () => {
    const s = await source('../src/components/panes/RecentSessionsSection.vue')
    // child row button must have min-height 36px
    expect(s).toMatch(/\.recent__child-row[\s\S]*?min-height:\s*36px/)
    // 30px nesting indent preserved (margin-left 30px on .recent__children)
    expect(s).toMatch(/\.recent__children[\s\S]*?margin:\s*0\s+0\s+var\(--sp-1\)\s+30px/)
    expect(s).toContain('30px')
    // ellipsis on child title
    expect(s).toMatch(/\.recent__child-title[\s\S]*?text-overflow:\s*ellipsis/)
    expect(s).toMatch(/\.recent__child-title[\s\S]*?overflow:\s*hidden/)
    // hover/focus for child row
    expect(s).toMatch(/\.recent__child-row:hover/)
  })
})

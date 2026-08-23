import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

describe('Batch C Task 4: Motion Consistency and Session-Row Density (source contract)', () => {
  it('B3: global reduce-motion block pins duration to 0.01ms and iteration-count to 1 (anti spinner-strobe)', async () => {
    const s = await source('../src/styles/primitives.css')
    const block = s.match(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/)
    expect(block).not.toBeNull()
    expect(block![0]).toContain('animation-duration: 0.01ms !important')
    expect(block![0]).toContain('animation-iteration-count: 1 !important')
    expect(block![0]).toContain('transition-duration: 0.01ms !important')
  })

  it('T4-C3: SessionRow root 48px and interactive targets min-height 36px preserve indent/ellipsis/hover/focus', async () => {
    const s = await source('../src/components/panes/SessionRow.vue')
    expect(s).toContain('height: 48px')
    // expand and select must have min-height var(--control-height) (R6.5 令牌化)
    expect(s).toMatch(/\.session-row__expand[\s\S]*?min-height:\s*var\(--control-height\)/)
    expect(s).toMatch(/\.session-row__select[\s\S]*?min-height:\s*var\(--control-height\)/)
    // generic guard for at least one min-height var(--control-height)
    expect(s).toMatch(/min-height:\s*var\(--control-height\)/)
    // ellipsis preserved on title/subtitle
    // R6.2：ellipsis 三件套由全局 .truncate-single 提供（scoped 不再内联）。
    expect(s).toMatch(/class="session-row__(?:title|subtitle(?:-text)?) truncate-single"/)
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

  it('RecentSessionsSection: child row interactive target min-height var(--control-height) preserves indent token, ellipsis, hover/focus', async () => {
    const s = await source('../src/components/panes/RecentSessionsSection.vue')
    // child row button must have min-height var(--control-height) (R6.5 令牌化)
    expect(s).toMatch(/\.recent__child-row[\s\S]*?min-height:\s*var\(--control-height\)/)
    // nesting indent token preserved (R6.5: margin-left var(--pane-child-indent) on .recent__children)
    expect(s).toMatch(/\.recent__children[\s\S]*?margin:\s*0\s+0\s+var\(--sp-1\)\s+var\(--pane-child-indent\)/)
    expect(s).toContain('var(--pane-child-indent)')
    // ellipsis on child title
    expect(s).toMatch(/class="recent__child-title truncate-single"/)
    // hover/focus for child row
    expect(s).toMatch(/\.recent__child-row:hover/)
  })
})

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

function declarations(block: string): Map<string, string> {
  return new Map(
    [...block.matchAll(/(--toast-(?:bg|fg|success-container|warning-container|error-container))\s*:\s*([^;]+);/g)]
      .map(([, name, value]) => [name, value.trim()]),
  )
}

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

describe('Task 1: Semantic Tokens, Type Scale, and Numeric Typography', () => {
  it('retains synchronized type scale, usage tokens and Noto CJK fallback across three themes', async () => {
    const [styleSource, usageRingSource, stopConfirmSource, questionSource, folderPickerSource, userMessageSource, contextTabSource, rightPaneSource] =
      await Promise.all([
        source('../src/style.css'),
        source('../src/components/panes/UsageRing.vue'),
        source('../src/components/chat/StopConfirmDialog.vue'),
        source('../src/components/QuestionCard.vue'),
        source('../src/components/panes/FolderPickerDialog.vue'),
        source('../src/components/chat/UserMessageRow.vue'),
        source('../src/components/panes/ContextTab.vue'),
        source('../src/components/panes/RightPane.vue'),
      ])

    // type scale
    expect(styleSource).toContain('--fs-title: 16px')
    expect(styleSource).toContain('--fs-large: 20px')
    expect(styleSource).toContain('--fs-code: 13px')
    // B2 排版收敛：--fs-section 并入 --fs-body；新增 --fs-display 水印默认档
    expect(styleSource).toContain('--fs-display: clamp(2.5rem, 8vw, 7rem)')
    expect(styleSource).not.toContain('--fs-section')
    // B2 行高/字重/字距令牌存在（轻量契约）
    for (const token of [
      '--lh-none',
      '--lh-tight',
      '--lh-body',
      '--lh-prose',
      '--fw-regular',
      '--fw-medium',
      '--fw-semibold',
      '--fw-bold',
      '--ls-label',
    ]) {
      expect(styleSource, token).toMatch(new RegExp(`${token}:\\s*[^;]+;`))
    }
    // Noto fallback preserved
    expect(styleSource).toContain("'Noto Sans CJK SC'")

    // three theme blocks synchronized: usage tokens present in light, explicit dark, prefers-dark
    const lightBlock = styleSource.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    const darkBlock = styleSource.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    const systemDarkBlock =
      styleSource.match(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?:root\s*\{([\s\S]*?)\n\s*\}\n\}/)?.[1] ?? ''
    for (const block of [lightBlock, darkBlock, systemDarkBlock]) {
      expect(block).toContain('--usage-low-fg')
      expect(block).toContain('--usage-medium-fg')
      expect(block).toContain('--usage-high-fg')
      expect(block).toContain('--usage-critical-fg')
    }
    // explicit dark and prefers-dark values must be identical (compare usage token declarations)
    const normalize = (s: string) => s.replace(/\s+/g, ' ').trim()
    expect(normalize(darkBlock)).toContain(normalize('--usage-low-fg: var(--primary);'))
    expect(normalize(systemDarkBlock)).toContain(normalize('--usage-low-fg: var(--primary);'))

    // UsageRing level color consumption (T1-C1) — tolerate quote style and whitespace
    expect(usageRingSource).toMatch(/\[data-level=["']low["']\]\s*\{\s*--usage-color:\s*var\(--usage-low-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']medium["']\]\s*\{\s*--usage-color:\s*var\(--usage-medium-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']high["']\]\s*\{\s*--usage-color:\s*var\(--usage-high-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']critical["']\]\s*\{\s*--usage-color:\s*var\(--usage-critical-fg\);\s*\}/)
    // ensure old success token no longer used for medium
    expect(usageRingSource).not.toContain('--state-success-fg')

    // QuestionCard: no audited 0.85rem fallback, consumes --fs-code
    expect(questionSource).not.toContain('0.85rem')
    expect(questionSource).toContain('var(--fs-code)')

    // FolderPickerDialog: 17px replaced, mono + tabular nums for path/code
    expect(folderPickerSource).not.toMatch(/font-size:\s*17px/)
    expect(folderPickerSource).toContain('var(--fs-title)')
    expect(folderPickerSource).toContain('var(--font-mono)')
    expect(folderPickerSource).toContain('tabular-nums')

    // StopConfirmDialog danger foreground uses --on-error
    expect(stopConfirmSource).toContain('color: var(--on-error)')
    // old on-primary should not be used for danger
    expect(stopConfirmSource).toMatch(/\.stop-confirm__btn--danger[\s\S]*?color:\s*var\(--on-error\)/)

    // UserMessageRow time and ContextTab numeric use tabular-nums
    expect(userMessageSource).toContain('tabular-nums')
    expect(contextTabSource).toContain('tabular-nums')
    // ContextTab mono for IDs where applicable (session ID area already uses mono via downstream, ensure source contains font-variant)
    expect(userMessageSource).toMatch(/\.msg-u__footer[\s\S]*?tabular-nums/)

    // RightPane T1-C4: relevant tab/数字元数据补 tabular-nums（最小改动，不改布局/字号/结构）
    expect(rightPaneSource).toMatch(/\.right-pane__tab[\s\S]*?font-variant-numeric:\s*tabular-nums/)
    expect(rightPaneSource).toContain('tabular-nums')
  })
})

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
    expect(composer).toMatch(/\.composer__row:focus-within[\s\S]*?box-shadow:\s*0 0 0 2px var\(--composer-accent, var\(--focus-ring-color\)\)/)
    expect(composer).toMatch(
      /\.composer__row\s+\.composer__textarea:focus-visible,[\s\S]*?\.composer__row\s+\.composer__btn:focus-visible\s*\{[\s\S]*?box-shadow:\s*none;/,
    )
  })

  it('F-027 DialogShell 统一模态视觉常量：遮罩 z-index/scrim、面板圆角 --r-xl 与 focus-ring', async () => {
    // 四模态（Rename/StopConfirm/SessionConfirm/FolderPicker）迁移后，模态壳的
    // 视觉契约收敛到 DialogShell 单一来源（原各对话框内联的同构断言随之退役）。
    const shell = await source('../src/components/DialogShell.vue')
    expect(shell).toMatch(/\.dialog-shell\s*\{[\s\S]*?z-index:\s*var\(--z-modal\)/)
    expect(shell).toMatch(/\.dialog-shell\s*\{[\s\S]*?background:\s*var\(--scrim\)/)
    expect(shell).toMatch(/\.dialog-shell__panel\s*\{[\s\S]*?border-radius:\s*var\(--r-xl\)/)
    expect(shell).toMatch(/\.dialog-shell__panel:focus-visible\s*\{[\s\S]*?var\(--focus-ring-color\)/)
    // 迁移完成的四模态自身不再内联遮罩/z-index（避免壳外私设层级）
    const migrated = await Promise.all([
      source('../src/components/panes/RenameDialog.vue'),
      source('../src/components/chat/StopConfirmDialog.vue'),
      source('../src/components/panes/SessionConfirmDialog.vue'),
      source('../src/components/panes/FolderPickerDialog.vue'),
    ])
    for (const [name, src] of [['RenameDialog', migrated[0]], ['StopConfirmDialog', migrated[1]], ['SessionConfirmDialog', migrated[2]], ['FolderPickerDialog', migrated[3]]] as const) {
      expect(src, name).not.toMatch(/z-index:\s*var\(--z-modal\)/)
    }
  })
})

describe('B1 theme contracts: 三主题块形状与关键值（P0 对比度 + 颜色令牌地基）', () => {
  function themeBlocks(css: string): { light: string; dark: string; systemDark: string } {
    return {
      light: css.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      dark: css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '',
      systemDark:
        css.match(/@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?:root\s*\{([\s\S]*?)\n\s*\}\n\}/)?.[1] ?? '',
    }
  }

  function tokenNames(block: string): Set<string> {
    return new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map(([, name]) => name))
  }

  function tokenMap(block: string): Map<string, string> {
    return new Map(
      [...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
    )
  }

  it('三主题块各恰 49 个颜色令牌，且名称集合全等', async () => {
    const css = await source('../src/style.css')
    const { light, dark, systemDark } = themeBlocks(css)
    const names = { light: tokenNames(light), dark: tokenNames(dark), systemDark: tokenNames(systemDark) }
    expect(names.light.size).toBe(49)
    expect(names.dark.size).toBe(49)
    expect(names.systemDark.size).toBe(49)
    expect(names.dark).toEqual(names.light)
    expect(names.systemDark).toEqual(names.light)
  })

  it('B1 关键值：composer 前景、surface hover、diff 降饱和、链接令牌；旧别名已删除', async () => {
    const css = await source('../src/style.css')
    const { light, dark, systemDark } = themeBlocks(css)
    const tokens = { light: tokenMap(light), dark: tokenMap(dark), systemDark: tokenMap(systemDark) }
    // composer 前景：light 用白（on #3b5cf6 CR 5.17），dark 两块对齐 --on-primary（CR≈7.0）
    expect(tokens.light.get('--composer-on-accent')).toBe('#ffffff')
    expect(tokens.dark.get('--composer-on-accent')).toBe('var(--on-primary)')
    expect(tokens.systemDark.get('--composer-on-accent')).toBe('var(--on-primary)')
    // surface hover（light 微修 / dark 阶梯上移）
    expect(tokens.light.get('--surface-hover')).toBe('#eaeaea')
    expect(tokens.dark.get('--surface-hover')).toBe('#353535')
    expect(tokens.systemDark.get('--surface-hover')).toBe('#353535')
    // dark diff 降饱和（untracked #90a4ae 保持不动）
    expect(tokens.dark.get('--diff-modified-fg')).toBe('#d29a4a')
    expect(tokens.dark.get('--diff-added-fg')).toBe('#6faf73')
    expect(tokens.dark.get('--diff-deleted-fg')).toBe('#d1655f')
    expect(tokens.dark.get('--diff-untracked-fg')).toBe('#90a4ae')
    // 链接令牌在三块存在；旧别名在三块及全文件均无定义
    for (const [theme, map] of Object.entries(tokens) as [string, Map<string, string>][]) {
      expect(map.has('--link'), theme).toBe(true)
      expect(map.has('--link-hover'), theme).toBe(true)
      expect(map.has('--warning'), theme).toBe(false)
      expect(map.has('--text-primary'), theme).toBe(false)
      expect(map.has('--text-secondary'), theme).toBe(false)
    }
    expect(css).not.toMatch(/^\s*--warning:/m)
    expect(css).not.toMatch(/^\s*--text-primary:/m)
    expect(css).not.toMatch(/^\s*--text-secondary:/m)
  })
})

import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

function declarations(block: string): Map<string, string> {
  return new Map(
    [...block.matchAll(/(--toast-(?:bg|fg|success-container|warning-container|error-container))\s*:\s*([^;]+);/g)]
      .map(([, name, value]) => [name, value.trim()]),
  )
}

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
const globalCss = () => Promise.all([
  source('../src/styles/tokens.css'),
  source('../src/styles/themes.css'),
  source('../src/styles/base.css'),
  source('../src/styles/primitives.css'),
]).then((parts) => parts.join('\n'))

describe('Task 1: Semantic Tokens, Type Scale, and Numeric Typography', () => {
  it('retains synchronized type scale, usage tokens and Noto CJK fallback across explicit themes', async () => {
    const [styleSource, usageRingSource, folderPickerSource, contextTabSource, rightPaneSource] =
      await Promise.all([
        globalCss(),
        source('../src/components/panes/UsageRing.vue'),
        source('../src/components/panes/FolderPickerDialog.vue'),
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

    // 两个显式主题块同步包含 usage tokens；主题初始化在 mount 前写 data-theme。
    const lightBlock = styleSource.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? ''
    const darkBlock = styleSource.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? ''
    for (const block of [lightBlock, darkBlock]) {
      expect(block).toContain('--usage-low-fg')
      expect(block).toContain('--usage-medium-fg')
      expect(block).toContain('--usage-high-fg')
      expect(block).toContain('--usage-critical-fg')
    }
    const normalize = (s: string) => s.replace(/\s+/g, ' ').trim()
    expect(normalize(darkBlock)).toContain(normalize('--usage-low-fg: var(--primary);'))

    // UsageRing level color consumption (T1-C1) — tolerate quote style and whitespace
    expect(usageRingSource).toMatch(/\[data-level=["']low["']\]\s*\{\s*--usage-color:\s*var\(--usage-low-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']medium["']\]\s*\{\s*--usage-color:\s*var\(--usage-medium-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']high["']\]\s*\{\s*--usage-color:\s*var\(--usage-high-fg\);\s*\}/)
    expect(usageRingSource).toMatch(/\[data-level=["']critical["']\]\s*\{\s*--usage-color:\s*var\(--usage-critical-fg\);\s*\}/)
    // ensure old success token no longer used for medium
    expect(usageRingSource).not.toContain('--state-success-fg')

    // FolderPickerDialog: 17px replaced, mono + tabular nums for path/code
    expect(folderPickerSource).not.toMatch(/font-size:\s*17px/)
    expect(folderPickerSource).toContain('var(--fs-title)')
    expect(folderPickerSource).toContain('var(--font-mono)')
    expect(folderPickerSource).toContain('tabular-nums')

    // ContextTab numeric values use tabular-nums
    expect(contextTabSource).toContain('tabular-nums')

    // RightPane T1-C4: relevant tab/数字元数据补 tabular-nums（最小改动，不改布局/字号/结构）
    expect(rightPaneSource).toMatch(/\.right-pane__tab[\s\S]*?font-variant-numeric:\s*tabular-nums/)
    expect(rightPaneSource).toContain('tabular-nums')
  })
})

describe('visual token contracts', () => {
  it('defines synchronized toast tokens in each theme and consumes base tokens in ToastHost', async () => {
    const [css, toastHost] = await Promise.all([
      globalCss(),
      source('../src/ui/feedback/ToastHost.vue'),
    ])
    const light = declarations(css.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '')
    const dark = declarations(css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '')

    for (const [theme, tokens] of [['light', light], ['dark', dark]] as const) {
      expect(Object.fromEntries(tokens), theme).toEqual(expect.objectContaining({
        '--toast-bg': expect.any(String),
        '--toast-fg': expect.any(String),
        '--toast-success-container': expect.any(String),
        '--toast-warning-container': expect.any(String),
        '--toast-error-container': expect.any(String),
      }))
    }
    expect(css).not.toContain('prefers-color-scheme')
    expect(toastHost).toMatch(/\.toast-host\s*\{[\s\S]*?z-index:\s*var\(--z-toast\)/)
    expect(toastHost).toMatch(/\.toast-host__item\s*\{[\s\S]*?background:\s*var\(--toast-bg\)/)
    expect(toastHost).toMatch(/\.toast-host__item\s*\{[\s\S]*?color:\s*var\(--toast-fg\)/)
  })

  it('F-027 DialogShell 统一模态视觉常量：遮罩 z-index/scrim、面板圆角 --r-xl 与 focus-ring', async () => {
    // 三个 pane 模态迁移后，模态壳的
    // 视觉契约收敛到 DialogShell 单一来源（原各对话框内联的同构断言随之退役）。
    const shell = await source('../src/components/DialogShell.vue')
    expect(shell).toMatch(/\.dialog-shell\s*\{[\s\S]*?z-index:\s*var\(--z-modal\)/)
    expect(shell).toMatch(/\.dialog-shell\s*\{[\s\S]*?background:\s*var\(--scrim\)/)
    expect(shell).toMatch(/\.dialog-shell__panel\s*\{[\s\S]*?border-radius:\s*var\(--r-xl\)/)
    expect(shell).toMatch(/\.dialog-shell__panel:focus-visible\s*\{[\s\S]*?var\(--focus-ring-color\)/)
    // 迁移完成的四模态自身不再内联遮罩/z-index（避免壳外私设层级）
    const migrated = await Promise.all([
      source('../src/components/panes/RenameDialog.vue'),
      source('../src/components/panes/SessionConfirmDialog.vue'),
      source('../src/components/panes/FolderPickerDialog.vue'),
    ])
    for (const [name, src] of [['RenameDialog', migrated[0]], ['SessionConfirmDialog', migrated[1]], ['FolderPickerDialog', migrated[2]]] as const) {
      expect(src, name).not.toMatch(/z-index:\s*var\(--z-modal\)/)
    }
  })
})

describe('B1 theme contracts: 显式主题块形状与关键值（P0 对比度 + 颜色令牌地基）', () => {
  function themeBlocks(css: string): { light: string; dark: string } {
    return {
      light: css.match(/:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '',
      dark: css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\s*\}/)?.[1] ?? '',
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

  it('显式主题块各恰 46 个颜色令牌，且名称集合全等', async () => {
    const css = await globalCss()
    const { light, dark } = themeBlocks(css)
    const names = { light: tokenNames(light), dark: tokenNames(dark) }
    // R1.4：四个零消费死令牌（slim-fg / untracked-fg / inverse 二件套，审计⑧）
    // 移除后 49 → 45（tests/ 引用按方案 R1.4-C1 同步）。
    // R3.3：三块新增 --composer-accent-default（oracle 裁决 2）后 45 → 46。
    expect(names.light.size).toBe(46)
    expect(names.dark.size).toBe(46)
    expect(names.dark).toEqual(names.light)
    expect(css).not.toContain('prefers-color-scheme')
  })

  it('B1 关键值：composer 前景、surface hover、diff 降饱和、链接令牌；旧别名已删除', async () => {
    const css = await globalCss()
    const { light, dark } = themeBlocks(css)
    const tokens = { light: tokenMap(light), dark: tokenMap(dark) }
    // composer 前景：两个显式主题块均恒为白色。
    expect(tokens.light.get('--composer-on-accent')).toBe('#ffffff')
    expect(tokens.dark.get('--composer-on-accent')).toBe('#ffffff')
    // surface hover（light 微修 / dark 阶梯上移）
    expect(tokens.light.get('--surface-hover')).toBe('#eaeaea')
    expect(tokens.dark.get('--surface-hover')).toBe('#353535')
    // dark diff 降饱和（R1.4：untracked 死令牌已删除）
    expect(tokens.dark.get('--diff-modified-fg')).toBe('#d29a4a')
    expect(tokens.dark.get('--diff-added-fg')).toBe('#6faf73')
    expect(tokens.dark.get('--diff-deleted-fg')).toBe('#d1655f')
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

describe('B3 质感层契约：滚动条结构属性归属', () => {
  it('只保留标准滚动条属性并删除 WebKit pseudo 路径', async () => {
    const css = await globalCss()
    expect(css).toMatch(/scrollbar-width:\s*thin/)
    expect(css).toMatch(/scrollbar-color:\s*color-mix/)
    expect(css).not.toContain('::-webkit-scrollbar')
    expect(css).not.toContain('@supports not selector(::-webkit-scrollbar)')
  })
})

describe('B4 别名收尾契约：--border-color 删除、--scrim 迁入显式主题块', () => {
  it('--border-color 全文件无定义无消费；--scrim 两块各有一份且仅块内定义', async () => {
    const css = await globalCss()
    expect(css).not.toMatch(/--border-color\s*:/)
    expect(css).not.toMatch(/var\(--border-color\)/)
    const blocks = [
      ['light', /:root,\s*:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\s*\}/],
      ['dark', /:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\s*\}/],
    ] as const
    for (const [name, re] of blocks) {
      const block = css.match(re)?.[1] ?? ''
      const count = [...block.matchAll(/--scrim\s*:/g)].length
      expect(count, `${name} 块应恰有一个 --scrim 定义`).toBe(1)
      expect(block).toMatch(/--scrim:\s*rgb\(0 0 0 \/ 40%\)/)
    }
    // 全文件 --scrim 定义总数 = 2（块外无全局定义残留）
    expect([...css.matchAll(/--scrim\s*:/g)].length).toBe(2)
    // 死档 icon lg/xl 删除，xs/sm/md 保留
    expect(css).not.toMatch(/--icon-(lg|xl)\s*:/)
    for (const t of ['--icon-xs', '--icon-sm', '--icon-md']) {
      expect(css).toMatch(new RegExp(`${t}\\s*:`))
    }
  })
})

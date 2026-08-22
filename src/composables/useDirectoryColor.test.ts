import { describe, expect, it } from 'vitest'
import { ref, type ComputedRef } from 'vue'
import {
  DIRECTORY_PALETTE,
  accentForeground,
  contrastRatio,
  directoryColor,
  djb2,
  paletteForegroundColor,
  useDirectoryColor,
} from './useDirectoryColor'

describe('djb2', () => {
  it('空串返回种子值 5381', () => {
    expect(djb2('')).toBe(5381)
  })

  it('已知输入稳定（5381*33+97）', () => {
    expect(djb2('a')).toBe(177670)
  })

  it('同一输入多次调用结果一致（确定性）', () => {
    const p = '/home/mar/personal_projects/oc-webui'
    expect(djb2(p)).toBe(djb2(p))
  })

  it('返回无符号 32 位整数', () => {
    const h = djb2('/some/fairly/long/directory/path/✓')
    expect(h).toBeGreaterThanOrEqual(0)
    expect(h).toBeLessThanOrEqual(0xffffffff)
    expect(Number.isInteger(h)).toBe(true)
  })
})

describe('directoryColor', () => {
  it('同一路径恒同色', () => {
    const p = '/home/mar/projects/foo'
    expect(directoryColor(p)).toBe(directoryColor(p))
  })

  it('结果恒在 16 色调色板内', () => {
    const samples = [
      '',
      '/',
      '/home',
      '/home/mar',
      '/home/mar/personal_projects/oc-webui',
      '/tmp/x',
      'relative/path',
      '/a/b/c/d/e/f/g',
      '/路径/含中文',
      '/path with spaces',
      '/very/' + 'deep/'.repeat(40) + 'path',
      '/Users/mar/work/api',
      '/Users/mar/work/web',
      '/Users/mar/work/infra',
      '/opt/λ',
      '/0',
    ]
    for (const s of samples) {
      expect(DIRECTORY_PALETTE).toContain(directoryColor(s))
    }
  })

  it('索引由 djb2 % 16 决定', () => {
    const p = '/home/mar/projects/foo'
    expect(directoryColor(p)).toBe(DIRECTORY_PALETTE[djb2(p) % 16])
  })
})

describe('useDirectoryColor', () => {
  it('裸值与 ref 输入均返回 ComputedRef 色值', () => {
    const p = '/home/mar/projects/foo'
    expect(useDirectoryColor(p).value).toBe(directoryColor(p))
    const dirRef = ref(p)
    const color = useDirectoryColor(dirRef)
    expect(color.value).toBe(directoryColor(p))
    dirRef.value = '/other/dir'
    expect(color.value).toBe(directoryColor('/other/dir'))
    // 类型断言：确为 ComputedRef 形态
    const asComputed: ComputedRef<string> = color
    expect(asComputed.value).toBe(directoryColor('/other/dir'))
  })
})

describe('accentForeground（B1：彩色 accent 上的前景对比度择优）', () => {
  // 以下辅助函数为测试内独立实现（WCAG 亮度/对比度/color-mix 量化），
  // 刻意不 import 生产代码的亮度逻辑，作为独立契约自证。
  function luminance(hex: string): number {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
  }

  function contrast(a: string, b: string): number {
    const la = luminance(a)
    const lb = luminance(b)
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  }

  /** color-mix(in srgb, hex share, black)：每通道 round(hex*share) 后量化为 8bit hex。 */
  function mixWithBlack(hex: string, share: number): string {
    const mixed = [1, 3, 5].map((i) =>
      Math.round(parseInt(hex.slice(i, i + 2), 16) * share)
        .toString(16)
        .padStart(2, '0')
        .toUpperCase(),
    )
    return `#${mixed.join('')}`
  }

  it.each(DIRECTORY_PALETTE)('%s：normal 与 85% 混黑 hover 前景 CR 均 ≥3（图标级）', (color) => {
    const fg = accentForeground(color)
    expect(contrast(fg, color)).toBeGreaterThanOrEqual(3)
    expect(contrast(fg, mixWithBlack(color, 0.85))).toBeGreaterThanOrEqual(3)
  })

  it('最坏样本 #9B72CF：85% 混黑量化为 #8461B0，暗前景 CR≈3.18 ≥3', () => {
    const hover = mixWithBlack('#9B72CF', 0.85)
    // 三审核正：155/114/207 × 0.85 = 131.75/96.9/175.95 → round → #8461B0（非 #845FB0）
    expect(hover).toBe('#8461B0')
    // 该色两候选中暗前景胜出（normal CR 4.19 > 白前景 3.68）
    expect(accentForeground('#9B72CF')).toBe('#1d2530')
    const ratio = contrast('#1d2530', hover)
    expect(ratio).toBeGreaterThanOrEqual(3)
    expect(ratio).toBeCloseTo(3.18, 1)
  })

  it('静态主色补充：#ffffff on #3b5cf6 ≥4.5；#0f1a4e on #8fa3f8 ≥4.5', () => {
    expect(contrast('#ffffff', '#3b5cf6')).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#0f1a4e', '#8fa3f8')).toBeGreaterThanOrEqual(4.5)
  })
})

describe('paletteForegroundColor（审计③：浅色前景变体，oracle 裁决 8 分档）', () => {
  it('文字档（默认 4.6）：16 色全部对 #fafafa CR ≥ 4.6', () => {
    for (const c of DIRECTORY_PALETTE) {
      const fg = paletteForegroundColor(c)
      expect(contrastRatio(fg, '#fafafa')).toBeGreaterThanOrEqual(4.6)
    }
  })
  it('图标档（3.05）：16 色全部对 #fafafa CR ≥ 3', () => {
    for (const c of DIRECTORY_PALETTE) {
      const fg = paletteForegroundColor(c, 3.05)
      expect(contrastRatio(fg, '#fafafa')).toBeGreaterThanOrEqual(3)
    }
  })
  it('保持 16 个可区分输出（未坍缩为同一深色）', () => {
    expect(new Set(DIRECTORY_PALETTE.map(paletteForegroundColor)).size).toBe(16)
  })
})

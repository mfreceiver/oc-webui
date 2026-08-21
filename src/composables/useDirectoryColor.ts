import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'

/**
 * 目录色点调色板（redesign §5.1，16 色，浅深主题共用，
 * 与 ocdroid SemanticColors.agentPalette 一致）。
 */
export const DIRECTORY_PALETTE = [
  '#6CB4EE',
  '#E8A838',
  '#66BB6A',
  '#AB7FD0',
  '#5B9BD5',
  '#ED7D31',
  '#70AD47',
  '#9B72CF',
  '#E06666',
  '#4ECDC4',
  '#F4B942',
  '#6C8EBF',
  '#CC6B99',
  '#7EC8A0',
  '#D4A76A',
  '#8FBCBB',
] as const

/** djb2 字符串哈希（无符号 32 位）。 */
export function djb2(input: string): number {
  let hash = 5381
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33 + input.charCodeAt(i)) | 0
  }
  return hash >>> 0
}

/** 同一路径恒同色：djb2(directory) % 16 → 调色板色值。 */
export function directoryColor(directory: string): string {
  return DIRECTORY_PALETTE[djb2(directory) % DIRECTORY_PALETTE.length]
}

/** accentForeground 的两个前景候选（在彩色底上按对比度择优）。 */
export type AccentForeground = '#ffffff' | '#1d2530'

const ACCENT_FG_LIGHT: AccentForeground = '#ffffff'
const ACCENT_FG_DARK: AccentForeground = '#1d2530'

function channels(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ]
}

/** WCAG 相对亮度：sRGB 分量线性化（阈值 0.03928）后加权。 */
function relativeLuminance(hex: string): number {
  const linearize = (channel: number) => {
    const c = channel / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = channels(hex)
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

/** WCAG 对比度 CR=(L1+0.05)/(L2+0.05)。 */
function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/**
 * 彩色底（目录 hash 色/composer accent）上的前景色：
 * 在亮/暗两个候选中取 WCAG 对比度更高者。
 * 16 色调色板及其 85% 混黑 hover 态下，选中前景 CR 均 ≥3（图标级 3:1）。
 */
export function accentForeground(bg: string): AccentForeground {
  return contrastRatio(bg, ACCENT_FG_DARK) >= contrastRatio(bg, ACCENT_FG_LIGHT)
    ? ACCENT_FG_DARK
    : ACCENT_FG_LIGHT
}

/** 组合式封装：接受 ref/getter/裸值，返回颜色 ComputedRef。 */
export function useDirectoryColor(directory: MaybeRefOrGetter<string>): ComputedRef<string> {
  return computed(() => directoryColor(toValue(directory)))
}

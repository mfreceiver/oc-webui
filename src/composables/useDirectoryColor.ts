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

/** 组合式封装：接受 ref/getter/裸值，返回颜色 ComputedRef。 */
export function useDirectoryColor(directory: MaybeRefOrGetter<string>): ComputedRef<string> {
  return computed(() => directoryColor(toValue(directory)))
}

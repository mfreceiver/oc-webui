/**
 * 项目主题色点（左栏改造 ②）：directory 字符串 hash → 固定色板，
 * 同 key 恒同色、纯函数零依赖（无 Vue/IO）。
 *
 * 色板取自左栏既有目录色 token（useDirectoryColor DIRECTORY_PALETTE）中
 * 区分度最高的 12 色（去掉与 #6CB4EE/#E8A838/#66BB6A/#4ECDC4 就近重复的
 * 4 色），全部为中亮度（HSL L≈55-70%），浅/深主题均可读。
 */
export const PROJECT_COLOR_PALETTE = [
  '#6CB4EE', // 浅蓝
  '#E8A838', // 琥珀
  '#66BB6A', // 绿
  '#AB7FD0', // 淡紫
  '#ED7D31', // 橙
  '#9B72CF', // 深紫
  '#E06666', // 红
  '#4ECDC4', // 青
  '#F4B942', // 金
  '#6C8EBF', // 钢蓝
  '#CC6B99', // 玫红
  '#8FBCBB', // 灰青
] as const

/** djb2 字符串哈希（无符号 32 位；与 useDirectoryColor 同算法，独立实现保持零依赖）。 */
function djb2(input: string): number {
  let hash = 5381
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 33 + input.charCodeAt(i)) | 0
  }
  return hash >>> 0
}

/** 项目主题色：djb2(key) % 色板长度 → 固定色值；同 key 恒同色。 */
export function projectColorOf(key: string): string {
  return PROJECT_COLOR_PALETTE[djb2(key) % PROJECT_COLOR_PALETTE.length]
}

import { describe, expect, it } from 'vitest'
import { PROJECT_COLOR_PALETTE, projectColorOf } from './projectColor'

/** 固定样本目录（锚定快照）：10 目录 → 10 个互不碰撞颜色（djb2 % 12 实测）。 */
const ANCHORED_SAMPLES: ReadonlyArray<readonly [string, string]> = [
  ['/home/mar/oc-webui', '#E06666'],
  ['/home/mar/ocdroid', '#4ECDC4'],
  ['/srv/api', '#F4B942'],
  ['/srv/web', '#ED7D31'],
  ['/opt/tools', '#8FBCBB'],
  ['/data/warehouse', '#6CB4EE'],
  ['/work/gamma', '#9B72CF'],
  ['/mnt/media', '#66BB6A'],
  ['/srv/static', '#CC6B99'],
  ['/home/mar/dotfiles', '#E8A838'],
]

describe('projectColorOf：项目主题色纯函数（左栏改造 ②）', () => {
  it('同 key 恒同色（重复调用稳定）', () => {
    for (const [dir] of ANCHORED_SAMPLES) {
      const first = projectColorOf(dir)
      expect(first).toBe(projectColorOf(dir))
      expect(first).toBe(projectColorOf(`${dir}`)) // 等值字符串
    }
  })

  it('固定样本锚定快照：10 目录颜色互不碰撞', () => {
    const colors = ANCHORED_SAMPLES.map(([dir]) => projectColorOf(dir))
    expect(new Set(colors).size).toBe(ANCHORED_SAMPLES.length)
    for (const [dir, expected] of ANCHORED_SAMPLES) {
      expect(projectColorOf(dir)).toBe(expected)
    }
  })

  it('输出恒属于色板（12 色，8-12 区间），任意字符串不越界', () => {
    const probes = ['', '/', 'a', 'Çhinese/目录', String.fromCharCode(0), '\n\t']
    for (let i = 0; i < 200; i++) probes.push(`dir-${i}-${(i * 7919) % 1013}`)
    for (const key of [...probes, ...ANCHORED_SAMPLES.map(([d]) => d)]) {
      expect(PROJECT_COLOR_PALETTE).toContain(projectColorOf(key))
    }
  })

  it('色板暗色主题可读：所有颜色 HSL 亮度在 40%-75% 区间', () => {
    for (const hex of PROJECT_COLOR_PALETTE) {
      const r = Number.parseInt(hex.slice(1, 3), 16) / 255
      const g = Number.parseInt(hex.slice(3, 5), 16) / 255
      const b = Number.parseInt(hex.slice(5, 7), 16) / 255
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const lightness = ((max + min) / 2) * 100
      expect(lightness).toBeGreaterThanOrEqual(40)
      expect(lightness).toBeLessThanOrEqual(75)
    }
  })
})

import { describe, expect, it, vi } from 'vitest'
import { syncedSpinnerStyle } from './spin'

const SPIN_PERIOD_MS = 800

/** 断言 style 格式合法且 delay 对齐网格：(t − delayMs) mod 800 ≈ 0（允许 toFixed 舍入误差 ≤0.5ms）。 */
function assertGridAligned(t: number, style: Record<string, string>): void {
  expect(style).toHaveProperty('animationDelay')
  const animationDelay = style.animationDelay
  expect(animationDelay).toBeDefined()
  if (animationDelay === undefined) throw new Error('animationDelay 缺失')
  const m = /^-(\d+\.\d{3})s$/.exec(animationDelay)
  expect(m, `animationDelay 格式非法: ${animationDelay}`).not.toBeNull()
  const delayText = m?.[1]
  if (delayText === undefined) throw new Error(`animationDelay 格式非法: ${animationDelay}`)
  const delaySec = Number.parseFloat(delayText)
  expect(delaySec).toBeGreaterThanOrEqual(0)
  expect(delaySec).toBeLessThan(0.8)
  // 动画起点 = t − delayMs，应落在 800ms 网格上（允许 toFixed 舍入 ≤0.5ms 误差）
  const delayMs = Math.round(delaySec * 1000)
  const gridRemainder = (t - delayMs) % SPIN_PERIOD_MS
  const distFromGrid = Math.min(gridRemainder, SPIN_PERIOD_MS - gridRemainder)
  expect(distFromGrid).toBeLessThanOrEqual(0.5)
}

describe('syncedSpinnerStyle', () => {
  it('格式合法：{ animationDelay: "-N.NNNs" }', () => {
    const style = syncedSpinnerStyle()
    expect(style.animationDelay).toMatch(/^-?\d+\.\d{3}s$/)
  })

  it('任意时刻调用，delay 对齐 800ms 网格', () => {
    const t = Date.now()
    assertGridAligned(t, syncedSpinnerStyle())
  })

  it('相隔 100ms 调用的两次结果各自对齐自己时刻的网格', () => {
    const t1 = Date.now()
    const a = syncedSpinnerStyle()
    // 模拟 100ms 后第二次调用
    vi.setSystemTime(t1 + 100)
    const t2 = Date.now()
    const b = syncedSpinnerStyle()
    assertGridAligned(t1, a)
    assertGridAligned(t2, b)
    vi.useRealTimers()
  })

  it('相隔 400ms（半周期）调用的两次结果各自对齐自己时刻的网格', () => {
    const t1 = Date.now()
    const a = syncedSpinnerStyle()
    vi.setSystemTime(t1 + 400)
    const t2 = Date.now()
    const b = syncedSpinnerStyle()
    assertGridAligned(t1, a)
    assertGridAligned(t2, b)
    vi.useRealTimers()
  })

  it('相隔 700ms 调用的两次结果各自对齐自己时刻的网格', () => {
    const t1 = Date.now()
    const a = syncedSpinnerStyle()
    vi.setSystemTime(t1 + 700)
    const t2 = Date.now()
    const b = syncedSpinnerStyle()
    assertGridAligned(t1, a)
    assertGridAligned(t2, b)
    vi.useRealTimers()
  })

  /* ---------------- 冻结 bug 修复后的调用契约 ---------------- */

  it('返回值已冻结：渲染期间就地改写 animationDelay（重 seek 冻结路径）被阻断', () => {
    const style = syncedSpinnerStyle() as Record<string, string>
    expect(Object.isFrozen(style)).toBe(true)
    expect(() => {
      style.animationDelay = '-0.4s'
    }).toThrow()
    // 原 delay 未被污染
    expect(style.animationDelay).toMatch(/^-\d+\.\d{3}s$/)
  })

  it('挂载时刻语义：同一时刻取的快照值稳定，跨时刻取值各自对齐网格（互不追赶）', () => {
    // 契约：调用方在 setup 里取一次常量。这里验证「一次快照」本身的时间不变性
    // 基础：同一时刻两次调用产生相同 delay（确定性），且该值只属于取值时刻的网格。
    vi.setSystemTime(1_700_000_000_000 + 123)
    const a = syncedSpinnerStyle()
    const b = syncedSpinnerStyle()
    expect(b.animationDelay).toBe(a.animationDelay)
    vi.useRealTimers()
  })
})

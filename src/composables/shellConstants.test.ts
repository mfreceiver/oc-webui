/**
 * shellConstants 单元测试：常量值快照 + clamp 字符串拼装验证。
 * 值变更时更新快照即可。
 */
import { describe, expect, it } from 'vitest'
import {
  CENTER_PRESSURE,
  CHAT_INLINE_GUTTER,
  CHAT_MEASURE,
  DRAWER_LEFT,
  DRAWER_LEFT_VW,
  DRAWER_RIGHT,
  DRAWER_RIGHT_VW,
  RAIL_THREE,
  SHELL_MAX_WIDTH,
  TWO_RAIL_MAX,
  TWO_RAIL_MIN,
  TWO_RAIL_VW,
  railTwoWidth,
} from './shellConstants'

describe('shellConstants 常量值快照', () => {
  it('轨道宽度', () => {
    expect(RAIL_THREE).toBe(400)
    expect(TWO_RAIL_MIN).toBe(280)
    expect(TWO_RAIL_MAX).toBe(320)
    expect(TWO_RAIL_VW).toBe(0.3)
  })

  it('外壳最大宽度', () => {
    expect(SHELL_MAX_WIDTH).toBe(1800)
  })

  it('中栏压力阈值', () => {
    expect(CENTER_PRESSURE).toBe(720)
  })

  it('抽屉宽度', () => {
    expect(DRAWER_LEFT).toBe(320)
    expect(DRAWER_LEFT_VW).toBe(0.85)
    expect(DRAWER_RIGHT).toBe(400)
    expect(DRAWER_RIGHT_VW).toBe(0.90)
  })

  it('聊天列布局', () => {
    expect(CHAT_INLINE_GUTTER).toBe(16)
    expect(CHAT_MEASURE).toBe(1080)
  })
})

describe('shellConstants 导出函数', () => {
  it('railTwoWidth 与 CSS clamp(280px, 30vw, 320px) 等价', () => {
    // 下限段
    expect(railTwoWidth(700)).toBeCloseTo(280, 6)
    expect(railTwoWidth(933.33)).toBeCloseTo(280, 6)
    // 中段
    expect(railTwoWidth(1000)).toBeCloseTo(300, 6)
    expect(railTwoWidth(1024)).toBeCloseTo(307.2, 6)
    // 上限段
    expect(railTwoWidth(1200)).toBeCloseTo(320, 6)
  })
})

describe('shellConstants CSS clamp 字符串拼装', () => {
  it('two-rail clamp 字符串与 MainShell 当前值等价', () => {
    const clamp = `clamp(${TWO_RAIL_MIN}px, ${TWO_RAIL_VW * 100}vw, ${TWO_RAIL_MAX}px)`
    expect(clamp).toBe('clamp(280px, 30vw, 320px)')
  })

  it('左抽屉 min() 字符串', () => {
    const left = `min(${DRAWER_LEFT}px, ${DRAWER_LEFT_VW * 100}vw)`
    expect(left).toBe('min(320px, 85vw)')
  })

  it('右抽屉 min() 字符串', () => {
    const right = `min(${DRAWER_RIGHT}px, ${DRAWER_RIGHT_VW * 100}vw)`
    expect(right).toBe('min(400px, 90vw)')
  })
})

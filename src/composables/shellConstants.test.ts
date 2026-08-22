/**
 * shellConstants 单元测试（B2 几何批）：流体轨常量值快照 + 派生关系验证。
 * 值变更时更新快照即可。
 */
import { describe, expect, it } from 'vitest'
import {
  C_CAP,
  C_COMFORT,
  C_FLOOR,
  CHAT_INLINE_GUTTER,
  CHAT_MEASURE,
  DRAWER_LEFT,
  DRAWER_LEFT_VW,
  DRAWER_RIGHT,
  DRAWER_RIGHT_VW,
  DRAG_STEP,
  L_DRAG_MAX,
  L_GROW,
  L_MAX,
  L_MIN,
  R_DRAG_MAX,
  R_GROW,
  R_MAX,
  R_MIN,
  SHELL_MAX_WIDTH,
} from './shellConstants'

describe('shellConstants 常量值快照（B2 流体轨）', () => {
  it('轨道流体区间：L [300,400]，R [320,400]', () => {
    expect(L_MIN).toBe(300)
    expect(L_MAX).toBe(400)
    expect(R_MIN).toBe(320)
    expect(R_MAX).toBe(400)
  })

  it('生长配额：R 先长 +80，L 后长 +100（与区间上界一致）', () => {
    expect(R_GROW).toBe(R_MAX - R_MIN)
    expect(L_GROW).toBe(L_MAX - L_MIN)
    expect([R_GROW, L_GROW]).toEqual([80, 100])
  })

  it('中栏三阈：下限 720 / pin 舒适 880 / 帽 1080（= --chat-measure）', () => {
    expect(C_FLOOR).toBe(720)
    expect(C_COMFORT).toBe(880)
    expect(C_CAP).toBe(1080)
    expect(C_CAP).toBe(CHAT_MEASURE) // 与聊天列唯一最大宽度单一来源对齐
  })

  it('外壳最大宽度', () => {
    expect(SHELL_MAX_WIDTH).toBe(1800)
  })

  it('抽屉宽度', () => {
    expect(DRAWER_LEFT).toBe(320)
    expect(DRAWER_LEFT_VW).toBe(0.85)
    expect(DRAWER_RIGHT).toBe(400)
    expect(DRAWER_RIGHT_VW).toBe(0.9)
  })

  it('聊天列布局', () => {
    expect(CHAT_INLINE_GUTTER).toBe(16)
    expect(CHAT_MEASURE).toBe(1080)
  })

  it('B4 拖拽调宽：用户显式宽覆盖流体生长（区间宽于流体档）', () => {
    expect(L_DRAG_MAX).toBe(480)
    expect(R_DRAG_MAX).toBe(640)
    expect(DRAG_STEP).toBe(16)
  })
})

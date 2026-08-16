import { describe, expect, it } from 'vitest'
import { advanceWatermark } from './watermark'

describe('advanceWatermark (R5 幂等规则)', () => {
  it('advances on strictly greater updatedAt', () => {
    expect(advanceWatermark({ updatedAt: 100, messageID: 'a' }, { updatedAt: 200, messageID: 'b' }))
      .toEqual({ updatedAt: 200, messageID: 'b' })
  })

  it('advances on equal updatedAt with greater messageID (tie-break)', () => {
    expect(advanceWatermark({ updatedAt: 100, messageID: 'msg_a' }, { updatedAt: 100, messageID: 'msg_b' }))
      .toEqual({ updatedAt: 100, messageID: 'msg_b' })
  })

  it('does not advance on equal updatedAt with same or lesser messageID (幂等)', () => {
    expect(advanceWatermark({ updatedAt: 100, messageID: 'msg_b' }, { updatedAt: 100, messageID: 'msg_b' })).toBeNull()
    expect(advanceWatermark({ updatedAt: 100, messageID: 'msg_b' }, { updatedAt: 100, messageID: 'msg_a' })).toBeNull()
  })

  it('does not advance on equal updatedAt when current lacks messageID but next has one', () => {
    // next carries a messageID, current doesn't → tie-break 仍前进（消息级新增）
    expect(advanceWatermark({ updatedAt: 100 }, { updatedAt: 100, messageID: 'msg_a' }))
      .toEqual({ updatedAt: 100, messageID: 'msg_a' })
  })

  it('does not advance on equal updatedAt when next lacks messageID but current has one', () => {
    expect(advanceWatermark({ updatedAt: 100, messageID: 'msg_a' }, { updatedAt: 100 })).toBeNull()
  })

  it('ignores regressed updatedAt (回退不删数据)', () => {
    expect(advanceWatermark({ updatedAt: 200, messageID: 'a' }, { updatedAt: 100, messageID: 'z' })).toBeNull()
  })

  it('defensively ignores non-finite / missing updatedAt in next', () => {
    expect(advanceWatermark({ updatedAt: 100 }, { updatedAt: Number.NaN })).toBeNull()
    expect(advanceWatermark({ updatedAt: 100 }, {} as { updatedAt?: number })).toBeNull()
  })

  it('seeds from null current when next.updatedAt finite', () => {
    expect(advanceWatermark(null, { updatedAt: 50, messageID: 'a' }))
      .toEqual({ updatedAt: 50, messageID: 'a' })
  })

  it('seeds defensively when current.updatedAt invalid', () => {
    expect(advanceWatermark({ updatedAt: Number.NaN }, { updatedAt: 50 }))
      .toEqual({ updatedAt: 50, messageID: undefined })
  })
})

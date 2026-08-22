import { describe, expect, it } from 'vitest'
import { formatCompactRelative, formatRelativeTime } from './time'

/** 本地时区安全的时刻构造（避免 CI 时区差异）。 */
function at(y: number, mo: number, d: number, h = 12, mi = 0): number {
  return new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
}

describe('formatCompactRelative', () => {
  it('无效/缺失输入 → -', () => {
    expect(formatCompactRelative(null)).toBe('-')
    expect(formatCompactRelative(undefined)).toBe('-')
    expect(formatCompactRelative('not-a-date')).toBe('-')
  })

  it('<60s → N sec（含轻微未来偏移）', () => {
    const now = at(2026, 8, 17)
    expect(formatCompactRelative(now - 59_000, now)).toBe('59 sec')
    expect(formatCompactRelative(now - 1_000, now)).toBe('1 sec')
    expect(formatCompactRelative(now + 30_000, now)).toBe('1 sec')
  })

  it('1-59 分钟 → N min', () => {
    const now = at(2026, 8, 17)
    expect(formatCompactRelative(now - 60_000, now)).toBe('1 min')
    expect(formatCompactRelative(now - 6 * 60_000, now)).toBe('6 min')
    expect(formatCompactRelative(now - 59 * 60_000, now)).toBe('59 min')
  })

  it('1-23 小时 → N hr', () => {
    const now = at(2026, 8, 17)
    expect(formatCompactRelative(now - 3_600_000, now)).toBe('1 hr')
    expect(formatCompactRelative(now - 9 * 3_600_000, now)).toBe('9 hr')
    expect(formatCompactRelative(now - 23 * 3_600_000, now)).toBe('23 hr')
  })

  it('≥1 天 → N day（30 天内）', () => {
    const now = at(2026, 8, 17, 12)
    expect(formatCompactRelative(now - 24 * 3_600_000, now)).toBe('1 day')
    expect(formatCompactRelative(now - 3 * 86_400_000, now)).toBe('3 day')
    expect(formatCompactRelative(now - 6 * 86_400_000, now)).toBe('6 day')
  })

  it('>30 天 → YYYY-M-D 绝对日期', () => {
    const now = at(2026, 8, 17, 12)
    expect(formatCompactRelative(at(2026, 7, 15, 12), now)).toBe('2026-7-15')
    expect(formatCompactRelative(at(2025, 12, 31, 12), now)).toBe('2025-12-31')
  })
})

describe('formatRelativeTime', () => {
  it('无效/缺失输入 → -', () => {
    expect(formatRelativeTime(null)).toBe('-')
    expect(formatRelativeTime(undefined)).toBe('-')
    expect(formatRelativeTime('')).toBe('-')
    expect(formatRelativeTime('not-a-date')).toBe('-')
    expect(formatRelativeTime(Number.NaN)).toBe('-')
  })

  it('<60s → 刚刚（含轻微未来时钟偏移）', () => {
    const now = at(2026, 8, 17)
    expect(formatRelativeTime(now - 59_000, now)).toBe('刚刚')
    expect(formatRelativeTime(now - 1_000, now)).toBe('刚刚')
    expect(formatRelativeTime(now + 30_000, now)).toBe('刚刚')
  })

  it('1-59 分钟 → N 分钟前', () => {
    const now = at(2026, 8, 17)
    expect(formatRelativeTime(now - 60_000, now)).toBe('1 分钟前')
    expect(formatRelativeTime(now - 90_000, now)).toBe('1 分钟前')
    expect(formatRelativeTime(now - 59 * 60_000, now)).toBe('59 分钟前')
  })

  it('1-23 小时 → N 小时前', () => {
    const now = at(2026, 8, 17)
    expect(formatRelativeTime(now - 3_600_000, now)).toBe('1 小时前')
    expect(formatRelativeTime(now - 3.5 * 3_600_000, now)).toBe('3 小时前')
    expect(formatRelativeTime(now - 23 * 3_600_000, now)).toBe('23 小时前')
  })

  it('>24h 且为上一日历日 → 昨天', () => {
    const now = at(2026, 8, 17, 12)
    // 25h 前 = 昨天 11:00（本地）
    expect(formatRelativeTime(now - 25 * 3_600_000, now)).toBe('昨天')
  })

  it('2-7 天 → M-D', () => {
    const now = at(2026, 8, 17, 12)
    expect(formatRelativeTime(at(2026, 8, 15, 12), now)).toBe('8-15')
    expect(formatRelativeTime(at(2026, 8, 10, 12), now)).toBe('8-10')
  })

  it('>7 天 → YYYY-M-D 绝对日期', () => {
    const now = at(2026, 8, 17, 12)
    expect(formatRelativeTime(at(2026, 8, 9, 12), now)).toBe('2026-8-9')
    expect(formatRelativeTime(at(2025, 12, 31, 12), now)).toBe('2025-12-31')
    expect(formatRelativeTime(at(2026, 1, 2, 12), now)).toBe('2026-1-2')
  })

  it('接受 Date 实例；now 缺省取 Date.now()', () => {
    expect(formatRelativeTime(new Date(Date.now() - 30_000))).toBe('刚刚')
    expect(formatRelativeTime(new Date('2026-08-16T00:00:00Z'), new Date('2026-08-16T00:00:30Z'))).toBe(
      '刚刚',
    )
  })

  it('wire v4 兼容：纯数字字符串（epoch 毫秒）按数字时间戳解析（Date.parse 不认裸数字串）', () => {
    const now = at(2026, 8, 17, 12)
    expect(formatRelativeTime(String(now - 30_000), now)).toBe('刚刚')
    expect(formatRelativeTime(String(now - 2 * 60_000), now)).toBe('2 分钟前')
    // 非纯数字字符串仍走 Date.parse（非法 → '-'）
    expect(formatRelativeTime('not-a-date', now)).toBe('-')
  })

  it('跨月/跨年边界走日历日差（非 24h 倍数）', () => {
    // 8-1 07:00 → 8-31 09:00：30 天 → 绝对
    expect(formatRelativeTime(at(2026, 8, 1, 7), at(2026, 8, 31, 9))).toBe('2026-8-1')
    // 7-31 23:00 → 8-2 01:00：2 个日历日 → M-D
    expect(formatRelativeTime(at(2026, 7, 31, 23), at(2026, 8, 2, 1))).toBe('7-31')
  })
})

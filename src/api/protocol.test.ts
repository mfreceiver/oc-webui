import { describe, expect, it } from 'vitest'
import { finalizedPartsOf, partHasFinalEnd, type MessagePartSkeleton, type MessageSkeleton } from './protocol'

/** 构造带覆盖键的 part skeleton（宽松索引签名透传）。 */
function part(over: Record<string, unknown>): MessagePartSkeleton {
  return { id: 'p1', type: 'text', text: 't', ...over }
}

/** 构造消息骨架（parts 可传非数组做畸形边界）。 */
function msgOf(parts: unknown): MessageSkeleton {
  return { info: { id: 'm1', role: 'assistant' }, parts } as MessageSkeleton
}

// β 门控建议-5（4.12.0 修订六终态收口）：time 为 /full-only 键、
// MessagePartSkeleton 为宽松索引签名——窄化边界（malformed time/end 形状）
// 表格锁定，防散落形状判断回归。
describe('protocol β 窄化边界（partHasFinalEnd / finalizedPartsOf）', () => {
  describe('partHasFinalEnd：malformed time/end 形状表格', () => {
    const cases: ReadonlyArray<[name: string, over: Record<string, unknown>, expected: boolean]> = [
      ['time 缺席（skeleton 结构性不含）', {}, false],
      ['time null', { time: null }, false],
      ['time 非对象（string）', { time: '2026-01-01T00:00:00Z' }, false],
      ['time 非对象（number）', { time: 1_767_225_600 }, false],
      ['time 数组', { time: [] }, false],
      ['time 空对象（end 缺席）', { time: {} }, false],
      ['end undefined', { time: { start: 'x', end: undefined } }, false],
      ['end null', { time: { end: null } }, false],
      ['end 空串', { time: { end: '' } }, false],
      ['end 数组', { time: { end: [] } }, false],
      ['end 对象', { time: { end: { iso: 'x' } } }, false],
      ['end NaN', { time: { end: Number.NaN } }, false],
      ['end Infinity', { time: { end: Number.POSITIVE_INFINITY } }, false],
      ['end 有限 number 0（有效纪元值）', { time: { end: 0 } }, true],
      ['end 有限正数', { time: { end: 1_767_225_600_000 } }, true],
      ['end 非空 string（ISO 时间戳）', { time: { end: '2026-08-23T12:00:00Z' } }, true],
    ]
    it.each(cases)('%s → %s', (_name, over, expected) => {
      expect(partHasFinalEnd(part(over))).toBe(expected)
    })
  })

  describe('finalizedPartsOf：畸形/边界收集', () => {
    it('parts 非数组（undefined/对象）→ 空集', () => {
      expect(finalizedPartsOf(msgOf(undefined))).toEqual([])
      expect(finalizedPartsOf(msgOf({ not: 'array' }))).toEqual([])
    })

    it('part.id 缺席/空串/非字符串 → 跳过（不参与流所有权匹配）', () => {
      const m = msgOf([
        part({ id: undefined, time: { end: '2026-08-23T12:00:00Z' } }),
        part({ id: '', time: { end: '2026-08-23T12:00:00Z' } }),
        part({ id: 42, time: { end: '2026-08-23T12:00:00Z' } }),
      ])
      expect(finalizedPartsOf(m)).toEqual([])
    })

    it('time.end 无效的 part 不收集；有效终态收集（text 非 string → null）', () => {
      const m = msgOf([
        part({ id: 'pBad', time: { end: '' } }), // 无效 end：跳过
        part({ id: 'pText', text: '终稿', time: { end: '2026-08-23T12:00:00Z' } }),
        part({ id: 'pFolded', text: undefined, time: { end: 1_767_225_600_000 } }), // 折叠 part：text=null
      ])
      expect(finalizedPartsOf(m)).toEqual([
        { partID: 'pText', text: '终稿' },
        { partID: 'pFolded', text: null },
      ])
    })

    it('无任何终态 part → 空集（不推断未完成，也不虚增收口）', () => {
      expect(finalizedPartsOf(msgOf([part({}), part({ time: { start: 'x' } })]))).toEqual([])
    })
  })
})

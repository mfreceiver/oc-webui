import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  READINESS_FEATURE_IDS,
  classifyReadiness,
  expandCapabilityGate,
  extractFullPartText,
  isThinRouteNotFound,
  optInFeature,
} from './readiness'

/** C-030 U 十一项全集的数组形式（与服务端恒发 required 同形）。 */
const U = [...READINESS_FEATURE_IDS]

/** 最小合法 ModeInfo 形状（capabilities 可覆盖注入）。 */
function mode(caps4: unknown, caps3?: unknown): never {
  return {
    selectedWireVersion: 4,
    versions: {
      current: 4,
      available: [3, 4],
      capabilities: { ...(caps3 === undefined ? {} : { '3': caps3 }), '4': caps4 },
    },
  } as never
}

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('classifyReadiness：合法形状', () => {
  it('无 readiness 键（4.0.0 旧 sidecar）→ 非矛盾，satisfied=null（opt-in 自然 false）', () => {
    const result = classifyReadiness({ globalSessions: true })
    expect(result).toEqual({ contradiction: null, ready: null, satisfied: null })
  })

  it('caps4 缺席/非对象 → 同上（非矛盾）', () => {
    expect(classifyReadiness(undefined).contradiction).toBeNull()
    expect(classifyReadiness('nope').contradiction).toBeNull()
  })

  it('全量满足（required=U ⊆ satisfied=U + expand 键在场）→ 无矛盾', () => {
    const result = classifyReadiness({
      readiness: { ready: true, required: U, satisfied: U },
      expand: { categories: ['part_text'], fragmentMaxBytes: 65_536 },
    })
    expect(result.contradiction).toBeNull()
    expect(result.ready).toBe(true)
    expect(result.satisfied?.has('messages.expand.v4')).toBe(true)
  })

  it('部分满足（required=U ⊄ satisfied，ready=false）→ 无矛盾（合法部分放量）', () => {
    const result = classifyReadiness({
      readiness: { ready: false, required: U, satisfied: ['method.boundary.v4', 'session.post-actions.v4'] },
    })
    expect(result.contradiction).toBeNull()
  })
})

describe('classifyReadiness：C-033 七矛盾逐条', () => {
  it('① ready 与 f(required)⊆f(satisfied) 不一致（ready=true 而子集不成立）', () => {
    // satisfied 缺末位 sessions.details.v4（仍含 messages.expand.v4）——
    // ready=true 但 required ⊄ satisfied → ①（判定序在 ⑤ 前）。
    const result = classifyReadiness({
      readiness: { ready: true, required: U, satisfied: U.slice(0, -1) },
    })
    expect(result.contradiction).toBe(1)
  })

  it('① 反向：ready=false 而子集成立', () => {
    const result = classifyReadiness({
      readiness: { ready: false, required: U, satisfied: U },
      expand: { categories: ['part_text'], fragmentMaxBytes: 1 },
    })
    expect(result.contradiction).toBe(1)
  })

  it('② required ≠ U（缺失 → 空集也是 ≠U）', () => {
    const result = classifyReadiness({ readiness: { satisfied: U } })
    expect(result.contradiction).toBe(2)
  })

  it('② required 部分集（合法 string[] 但 ≠U）', () => {
    const result = classifyReadiness({ readiness: { required: U.slice(0, 5), satisfied: U } })
    expect(result.contradiction).toBe(2)
  })

  it('② required 缺 1 项（4.10.x 旧十项清单）或多 1 项（重复）→ 长度不匹配', () => {
    // 4.11.0 扩容回归锚点：旧 sidecar 十项 required 长度 10 ≠ 11 → ②；
    // 重复项全为已知 ID（every 通过）→ 仅长度分支命中 → ②。
    expect(classifyReadiness({ readiness: { required: U.slice(0, -1), satisfied: U } }).contradiction).toBe(2)
    expect(classifyReadiness({ readiness: { required: [...U, 'selector.v4'], satisfied: U } }).contradiction).toBe(2)
  })

  it('③ required 含未知 ID ∉ U', () => {
    const result = classifyReadiness({ readiness: { required: [...U.slice(0, -1), 'bogus.v9'], satisfied: U } })
    expect(result.contradiction).toBe(3)
  })

  it('③ satisfied 含未知 ID ∉ U', () => {
    const result = classifyReadiness({ readiness: { required: U, satisfied: [...U.slice(0, -1), 'bogus.v9'] } })
    expect(result.contradiction).toBe(3)
  })

  it('④ readiness 非对象', () => {
    expect(classifyReadiness({ readiness: 'broken' }).contradiction).toBe(4)
  })

  it('④ ready 非布尔', () => {
    expect(classifyReadiness({ readiness: { ready: 'yes', required: U, satisfied: U } }).contradiction).toBe(4)
  })

  it('④ required 非字符串数组（含数字元素）', () => {
    expect(
      classifyReadiness({ readiness: { required: [...U.slice(0, -1), 42], satisfied: U } }).contradiction,
    ).toBe(4)
  })

  it('⑤ satisfied 含 messages.expand.v4 而 expand 键缺席', () => {
    const result = classifyReadiness({ readiness: { required: U, satisfied: U } }) // 无 expand 键
    expect(result.contradiction).toBe(5)
  })

  it('⑤ 反向：expand 键在场而 messages.expand.v4 ∉ satisfied', () => {
    const satisfied = U.filter((id) => id !== 'messages.expand.v4')
    const result = classifyReadiness({
      readiness: { required: U, satisfied },
      expand: { categories: ['part_text'], fragmentMaxBytes: 65_536 },
    })
    expect(result.contradiction).toBe(5)
  })

  it('⑤ readiness 缺席而 expand 存在', () => {
    const result = classifyReadiness({ expand: { categories: ['part_text'], fragmentMaxBytes: 65_536 } })
    expect(result.contradiction).toBe(5)
  })

  it('⑥ expand 键形状非法（categories 非数组 / fragmentMaxBytes 非正有限数）', () => {
    const base = { readiness: { ready: true, required: U, satisfied: U } }
    expect(classifyReadiness({ ...base, expand: { categories: 'nope', fragmentMaxBytes: 1 } }).contradiction).toBe(6)
    expect(classifyReadiness({ ...base, expand: { categories: ['part_text'], fragmentMaxBytes: 0 } }).contradiction).toBe(6)
    expect(classifyReadiness({ ...base, expand: { categories: ['part_text'] } }).contradiction).toBe(6)
  })

  it('⑦ satisfied 含 session.post-actions.v4 缺 method.boundary.v4', () => {
    const satisfied = U.filter((id) => id !== 'method.boundary.v4')
    const result = classifyReadiness({
      // ready 缺席（required ⊄ satisfied 时不可判 ①）——直击 ⑦ 依赖对
      readiness: { required: U, satisfied },
      expand: { categories: ['part_text'], fragmentMaxBytes: 65_536 },
    })
    expect(result.contradiction).toBe(7)
  })
})

describe('optInFeature（C-032 公式）', () => {
  it('三条件齐备 → enabled', () => {
    const result = optInFeature(
      mode({ readiness: { ready: false, required: U, satisfied: ['method.boundary.v4', 'session.post-actions.v4'] } }),
      'session.post-actions.v4',
    )
    expect(result).toEqual({ enabled: true, contradiction: null })
  })

  it('available 缺 4 → false（不以 current 推断）', () => {
    const m = {
      selectedWireVersion: 4,
      versions: {
        current: 4,
        available: [3],
        capabilities: { '4': { readiness: { ready: false, required: U, satisfied: ['session.post-actions.v4'] } } },
      },
    } as never
    // 注意：available 缺 4 时 detectApiMode 门闩本就不会选 4——此处直测公式第二条件
    expect(optInFeature(m, 'session.post-actions.v4').enabled).toBe(false)
  })

  it('satisfied 缺目标 feature → false；无 readiness（4.0.0）→ false', () => {
    expect(optInFeature(mode({ readiness: { required: U, satisfied: [] } }), 'session.post-actions.v4').enabled).toBe(false)
    expect(optInFeature(mode({ globalSessions: true }), 'session.post-actions.v4').enabled).toBe(false)
    expect(optInFeature(null, 'session.post-actions.v4').enabled).toBe(false)
  })

  it('矛盾存在 → 恒 false + console.warn 上报（fail-close，不回退静态键）', () => {
    const result = optInFeature(
      mode({ readiness: { ready: true, required: U, satisfied: U.slice(0, -1) }, expand: { categories: ['part_text'], fragmentMaxBytes: 1 } }),
      'messages.expand.v4',
    )
    expect(result.enabled).toBe(false)
    expect(result.contradiction).toBe(1)
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('C-033'))
  })
})

describe('expandCapabilityGate（F-008）', () => {
  it('探测读 capabilities["3"].expand（C-021）→ enabled + 类目集 + fragmentMaxBytes', () => {
    const gate = expandCapabilityGate(
      mode({ readiness: { ready: true, required: U, satisfied: U }, expand: { categories: ['part_text'], fragmentMaxBytes: 1 } }, { expand: { categories: ['part_text', 'info_summary_diffs'], fragmentMaxBytes: 262_144 } }),
    )
    expect(gate.enabled).toBe(true)
    expect(gate.categories.has('info_summary_diffs')).toBe(true)
    expect(gate.fragmentMaxBytes).toBe(262_144)
  })

  it('mode=null → no-mode 确定性降级', () => {
    expect(expandCapabilityGate(null)).toMatchObject({ enabled: false, reason: 'no-mode' })
  })

  it('["3"].expand 缺席（旧 sidecar）→ v3-expand-missing（非矛盾，容忍缺失）', () => {
    const gate = expandCapabilityGate(mode({ readiness: { ready: false, required: U, satisfied: [] } }))
    expect(gate).toMatchObject({ enabled: false, reason: 'v3-expand-missing' })
  })

  it('readiness 矛盾（⑤）→ contradiction fail-close + warn', () => {
    const gate = expandCapabilityGate(
      mode({ readiness: { ready: true, required: U, satisfied: U } }, { expand: { categories: ['part_text'], fragmentMaxBytes: 1 } }), // caps4 无 expand 键 → ⑤
    )
    expect(gate).toMatchObject({ enabled: false, reason: 'contradiction' })
    expect(console.warn).toHaveBeenCalled()
  })
})

describe('F-008 辅助', () => {
  it('isThinRouteNotFound：code 精确匹配', () => {
    expect(isThinRouteNotFound({ code: 'thin_route_not_found' })).toBe(true)
    expect(isThinRouteNotFound({ code: 'malformed_response' })).toBe(false)
    expect(isThinRouteNotFound(new Error('x'))).toBe(false)
  })

  it('extractFullPartText：按 partID 定位 + 顶层/data 键防御提取 + 未命中 null', () => {
    const full = {
      info: {},
      parts: [
        { id: 'p0', text: '第一段' },
        { id: 'p1', data: { output: '第二段' } },
        { id: 'p2' },
      ],
    } as never
    expect(extractFullPartText(full, 'p0')).toBe('第一段')
    expect(extractFullPartText(full, 'p1')).toBe('第二段')
    expect(extractFullPartText(full, 'p2')).toBeNull()
    expect(extractFullPartText(full, 'missing')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'

import { FALLBACK_CONTEXT_LIMIT, resolveContextLimit } from './contextLimit'

describe('resolveContextLimit（F-025 提取纯函数）', () => {
  it('精确模型带合法 limit.context → 精确值，非估算', () => {
    const provider = {
      models: [
        { id: 'm1', limit: { context: 128_000 } },
        { id: 'm2', limit: { context: 8_000 } },
      ],
    }
    expect(resolveContextLimit(provider, 'm1')).toEqual({ limit: 128_000, estimated: false })
  })

  it('F-015 三子键形状：仅 input/output 在场（无 context）→ 走同 provider max/兜底链', () => {
    const provider = {
      models: [
        { id: 'm1', limit: { input: 60_000, output: 4_096 } },
        { id: 'm2', limit: { context: 200_000 } },
      ],
    }
    // m1 自身无 context → 同 provider max（m2 的 200k），estimated
    expect(resolveContextLimit(provider, 'm1')).toEqual({ limit: 200_000, estimated: true })
  })

  it('精确模型无 context → 同 provider 任意模型取 max，estimated=true', () => {
    const provider = {
      models: [
        { id: 'target' },
        { id: 'other', limit: { context: 60_000 } },
        { id: 'other2', limit: { context: 30_000 } },
      ],
    }
    expect(resolveContextLimit(provider, 'target')).toEqual({ limit: 60_000, estimated: true })
  })

  it('provider 全员无 limit.context → 200k 兜底，estimated=true', () => {
    expect(resolveContextLimit({ models: [{ id: 'target' }, { id: 'x', limit: { input: 1 } }] }, 'target')).toEqual({
      limit: FALLBACK_CONTEXT_LIMIT,
      estimated: true,
    })
    expect(FALLBACK_CONTEXT_LIMIT).toBe(200_000)
  })

  it('provider 缺席（undefined）→ 200k 兜底', () => {
    expect(resolveContextLimit(undefined, 'target')).toEqual({ limit: 200_000, estimated: true })
  })

  it('非法 context 值（0/负数/NaN/非数值）不参与任何一级判定', () => {
    const provider = {
      models: [
        { id: 'target', limit: { context: 0 } },
        { id: 'bad', limit: { context: Number.NaN } },
        { id: 'neg', limit: { context: -5 } },
        { id: 'str', limit: { context: 'unlimited' as unknown as number } },
        { id: 'ok', limit: { context: 50_000 } },
      ],
    }
    expect(resolveContextLimit(provider, 'target')).toEqual({ limit: 50_000, estimated: true })
  })
})

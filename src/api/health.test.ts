import { describe, expect, it } from 'vitest'

import { checkVersionGate, compareVersions, type HealthResponse } from './health'

/**
 * F-033（2026-08 审计整改批 3）：checkVersionGate 边界表单测——纯函数直测，
 * 不 mock 被测函数、不 mock fetch（getHealth/probeEndpoints 的网络面不在本
 * 文件范围）。八用例覆盖方案 §3 B3 指定边界。
 */

/** 最小合法 v4 health 载荷（live-probe 补-1 实测形状的骨架）。 */
function healthy(overrides: Record<string, unknown> = {}): HealthResponse {
  return {
    slimapi_contract: 4,
    sidecar: { ok: true, version: '4.4.0' },
    server: { api_version: 4, accepted_client_versions: [3, 4] },
    schema: { degraded: false, version: 4, clientMin: 3, clientMax: 4 },
    features: {},
    ...overrides,
  } as HealthResponse
}

describe('P6 auxiliary 块（可选加性——旧响应缺省视为 available）', () => {
  it('auxiliary.available=false 可解析（health 投影源降级信号），checkVersionGate 不受影响', () => {
    const degraded = healthy({ auxiliary: { available: false, mode: 'degraded' } })
    expect(degraded.auxiliary).toEqual({ available: false, mode: 'degraded' })
    // 降级不阻塞版本门闩（auxiliary 只影响展示/退避，不影响 wire 协商）
    expect(checkVersionGate(degraded).status).toBe('pass')
  })

  it('auxiliary 缺席（旧服务端）→ undefined，门闩行为不变', () => {
    const legacy = healthy()
    expect(legacy.auxiliary).toBeUndefined()
    expect(checkVersionGate(legacy).status).toBe('pass')
  })
})

describe('checkVersionGate（F-033 边界表）', () => {
  it('区间内：client=4 ∈ [3,4] → pass，accepted 回传 [min,max]', () => {
    const result = checkVersionGate(healthy())
    expect(result).toEqual({
      status: 'pass',
      clientVersion: 4,
      apiVersion: 4,
      accepted: [3, 4],
    })
  })

  it('边界值：client===min 与 client===max 均含端点 → pass', () => {
    expect(checkVersionGate(healthy(), 3).status).toBe('pass')
    expect(checkVersionGate(healthy(), 4).status).toBe('pass')
  })

  it('区间外：client 低于下限 / 高于上限 → fail 且 reason 指明方向', () => {
    const low = checkVersionGate(healthy(), 2)
    expect(low.status).toBe('fail')
    expect(low.reason).toContain('低于 sidecar 接受下限 3')
    const high = checkVersionGate(healthy(), 5)
    expect(high.status).toBe('fail')
    expect(high.reason).toContain('高于 sidecar 接受上限 4')
  })

  it('词法非法：api_version 为空串/NaN → fail（isVersionValue 拒绝）', () => {
    const empty = checkVersionGate({
      ...healthy(),
      server: { api_version: '', accepted_client_versions: [3, 4] },
    } as unknown as HealthResponse)
    expect(empty.status).toBe('fail')
    expect(empty.reason).toContain('server.api_version 缺失或无效')
    const nan = checkVersionGate({
      ...healthy(),
      server: { api_version: Number.NaN, accepted_client_versions: [3, 4] },
    } as unknown as HealthResponse)
    expect(nan.status).toBe('fail')
    expect(nan.reason).toContain('server.api_version 缺失或无效')
  })

  it('accepted 空/长度不足（<2）→ fail', () => {
    const result = checkVersionGate({
      ...healthy(),
      server: { api_version: 4, accepted_client_versions: [4] },
    } as unknown as HealthResponse)
    expect(result.status).toBe('fail')
    expect(result.reason).toContain('长度不足（1 < 2）')
  })

  it('sidecar.ok=false（自报不健康）→ fail，不进入版本比较', () => {
    const result = checkVersionGate({
      ...healthy(),
      sidecar: { ok: false, version: '4.4.0' },
    } as HealthResponse)
    expect(result.status).toBe('fail')
    expect(result.reason).toContain('sidecar 自报不健康')
  })

  it('缺失字段：server/sidecar 整体缺席 → fail（各带具体 reason）', () => {
    const noServer = checkVersionGate({ ...healthy(), server: undefined } as unknown as HealthResponse)
    expect(noServer.status).toBe('fail')
    expect(noServer.reason).toContain('health.server 缺失或不是对象')
    const noSidecar = checkVersionGate({ ...healthy(), sidecar: undefined } as unknown as HealthResponse)
    expect(noSidecar.status).toBe('fail')
    expect(noSidecar.reason).toContain('health.sidecar 缺失或不是对象')
  })

  it('错类型：accepted 元素为字符串数字（"4"）/min>max 倒置 → fail（wire 契约整数）', () => {
    const strDigit = checkVersionGate({
      ...healthy(),
      server: { api_version: 4, accepted_client_versions: ['3', 4] },
    } as unknown as HealthResponse)
    expect(strDigit.status).toBe('fail')
    expect(strDigit.reason).toContain('含非有限整数元素')
    const inverted = checkVersionGate({
      ...healthy(),
      server: { api_version: 4, accepted_client_versions: [4, 3] },
    } as unknown as HealthResponse)
    expect(inverted.status).toBe('fail')
    expect(inverted.reason).toContain('区间无效（min 4 > max 3）')
  })
})

/** compareVersions 既有导出的邻接行为（区间比较依赖它，锁语义）。 */
describe('compareVersions 邻接锁定', () => {
  it('整数按 major 比较；点分串逐段比较；缺失段补 0', () => {
    expect(compareVersions(3, 4)).toBeLessThan(0)
    expect(compareVersions(4, 4)).toBe(0)
    expect(compareVersions('4.0.1', 4)).toBeGreaterThan(0)
    expect(compareVersions('4.0', '4.0.0')).toBe(0)
  })
})

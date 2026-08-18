/**
 * B5b-2 单元测试：v4 SSE 重放去重（src/sse/replay.ts）。
 *
 * 覆盖工单「测试」行的去重面：
 *  - ID 语法矩阵（g:/t: 合法形态 + 全部非法形态 → null fail-safe）；
 *  - 同 (scope,epoch) 等值/回退 seq 抑制（REPLAY-010）；
 *  - epoch 变化 + seq 归零不误抑制（新序号世界）；
 *  - global/token 双流同 (epoch,seq) 互不干扰（REPLAY-011——独立实例 +
 *    跨 scope ID fail-safe 投放不污染状态）；
 *  - meta 帧观察（epoch 切换序号世界 / 同 epoch 不重置 / 畸形 meta 容忍）；
 *  - reset（token 流会话切换语义）。
 *
 * 纯单元：无 DOM / fetch 依赖（parse.ts 同款纯模块策略）。重放窗口 O(缺口)
 * 与 Last-Event-ID 集成断言在 connect.test.ts / useTokenStream.test.ts。
 */

import { describe, expect, it } from 'vitest'
import type { SseFrame } from './parse'
import { createSseReplayDedup, parseSseReplayId } from './replay'

const E1 = '0123456789abcdef'
const E2 = 'fedcba9876543210'

/** 有 data 的最小帧（无 data 不 dispatch——parse.ts 语义）。 */
function frame(id: string | undefined, event = 'session.digest', data = '{}'): SseFrame {
  const f: SseFrame = { event, data }
  if (id !== undefined) f.id = id
  return f
}

/** slimapi.meta 帧（v4 additive 扩展字段）。 */
function meta(data: string): SseFrame {
  return frame(undefined, 'slimapi.meta', data)
}

describe('parseSseReplayId', () => {
  it('全局域：g:<epoch>:<seq> 恰三段 → 解析', () => {
    expect(parseSseReplayId(`g:${E1}:1`)).toEqual({ scope: 'global', epoch: E1, seq: 1 })
    expect(parseSseReplayId(`g:${E1}:0`)).toEqual({ scope: 'global', epoch: E1, seq: 0 })
    expect(parseSseReplayId(`g:${E1}:00042`)).toEqual({ scope: 'global', epoch: E1, seq: 42 }) // 前导零容忍
  })

  it('全局域非法形态 → null（多余段/epoch 非 16hex/seq 非十进制/超精度）', () => {
    expect(parseSseReplayId(`g:${E1}:1:2`)).toBeNull() // 四段
    expect(parseSseReplayId(`g:${E1}`)).toBeNull() // 两段
    expect(parseSseReplayId(`g:short:1`)).toBeNull() // epoch 不足 16
    expect(parseSseReplayId(`g:0123456789abcdef0:1`)).toBeNull() // epoch 超 16
    expect(parseSseReplayId(`g:0123456789ABCDEF:1`)).toBeNull() // 大写 hex
    expect(parseSseReplayId(`g:${E1}:xyz`)).toBeNull()
    expect(parseSseReplayId(`g:${E1}:-1`)).toBeNull()
    expect(parseSseReplayId(`g:${E1}:1.5`)).toBeNull()
    expect(parseSseReplayId(`g:${E1}:99999999999999999999`)).toBeNull() // 超 MAX_SAFE
  })

  it('token 域：t:<sid>:<epoch>:<seq> → sid rsplit 语义（可含冒号）', () => {
    expect(parseSseReplayId(`t:sess-1:${E1}:7`)).toEqual({ scope: 'token', sid: 'sess-1', epoch: E1, seq: 7 })
    expect(parseSseReplayId(`t:a:b:c:${E1}:9`)).toEqual({ scope: 'token', sid: 'a:b:c', epoch: E1, seq: 9 })
    expect(parseSseReplayId(`t:weird:id:${E2}:12`)).toEqual({ scope: 'token', sid: 'weird:id', epoch: E2, seq: 12 })
  })

  it('token 域非法形态 → null（空 sid / 段数不足 / epoch/seq 同全局域规）', () => {
    expect(parseSseReplayId(`t::${E1}:1`)).toBeNull() // 空 sid
    expect(parseSseReplayId(`t:sess-1:${E1}`)).toBeNull() // 三段
    expect(parseSseReplayId(`t:sess-1:bad:1`)).toBeNull()
    expect(parseSseReplayId(`t:sess-1:${E1}:nope`)).toBeNull()
  })

  it('未知域标签 / 空串 → null', () => {
    expect(parseSseReplayId('x:1:2:3')).toBeNull()
    expect(parseSseReplayId('')).toBeNull()
    expect(parseSseReplayId('g:')).toBeNull()
  })
})

describe('createSseReplayDedup', () => {
  it('同 (scope,epoch)：等值（重放已见）与回退（乱序）一律抑制，严格单调推进', () => {
    const d = createSseReplayDedup('global')
    expect(d.admit(frame(`g:${E1}:1`))).toBe(true)
    expect(d.admit(frame(`g:${E1}:2`))).toBe(true)
    expect(d.admit(frame(`g:${E1}:2`))).toBe(false) // 等值 = 重放已见帧
    expect(d.admit(frame(`g:${E1}:1`))).toBe(false) // 回退
    expect(d.admit(frame(`g:${E1}:5`))).toBe(true) // 单调推进（允许跳号——缺口帧）
    expect(d.lastAppliedSeq).toBe(5)
    expect(d.admit(frame(`g:${E1}:4`))).toBe(false)
  })

  it('epoch 变化（meta 观察）→ 重置序号世界：seq 归零/变小不误抑制', () => {
    const d = createSseReplayDedup('global')
    expect(d.admit(meta(JSON.stringify({ capabilities: { sseReplay: true }, epoch: E1, seqBase: 0 })))).toBe(true)
    expect(d.admit(frame(`g:${E1}:10`))).toBe(true)
    // 服务端重启（新 epoch）：meta 先行切换世界。
    expect(d.admit(meta(JSON.stringify({ epoch: E2, seqBase: 0 })))).toBe(true)
    expect(d.epoch).toBe(E2)
    expect(d.admit(frame(`g:${E2}:1`))).toBe(true) // 归零不误抑制
    expect(d.admit(frame(`g:${E2}:1`))).toBe(false) // 新世界内等值仍抑制
  })

  it('ID 内 epoch 变更（meta 未及观察的防御路径）→ 切换世界后投放', () => {
    const d = createSseReplayDedup('global')
    expect(d.admit(frame(`g:${E1}:10`))).toBe(true)
    // 未发 meta，ID 直接带新 epoch：切世界 + 投放；旧 epoch 低 seq 不再抑制新世界。
    expect(d.admit(frame(`g:${E2}:2`))).toBe(true)
    expect(d.epoch).toBe(E2)
    expect(d.admit(frame(`g:${E2}:2`))).toBe(false)
    // 旧 epoch 帧迟到一个（跨世界乱序）：epoch 不同 → 切回旧世界投放（fail-safe
    // 宽松：不丢弃，语义校验归业务层）。
    expect(d.admit(frame(`g:${E1}:9`))).toBe(true)
  })

  it('meta：同 epoch 不重置；畸形 meta（非 JSON/无 epoch/格式错）容忍且不重置', () => {
    const d = createSseReplayDedup('global')
    expect(d.admit(frame(`g:${E1}:10`))).toBe(true)
    expect(d.admit(meta('not json'))).toBe(true)
    expect(d.admit(meta(JSON.stringify({ subscriberId: 'x' })))).toBe(true) // v3 形 meta 无 epoch
    expect(d.admit(meta(JSON.stringify({ epoch: 'nothex' })))).toBe(true)
    expect(d.admit(meta(JSON.stringify({ epoch: 42 })))).toBe(true)
    expect(d.epoch).toBe(E1) // 未被畸形 meta 干扰
    // 同 epoch meta（重连首帧）→ 不重置：已见 seq 仍抑制（重放去重语义核心）。
    expect(d.admit(meta(JSON.stringify({ epoch: E1 })))).toBe(true)
    expect(d.admit(frame(`g:${E1}:10`))).toBe(false)
    expect(d.admit(meta(JSON.stringify([1, 2])))).toBe(true) // JSON 数组容忍
  })

  it('双流隔离（REPLAY-011）：global/token 各自实例同 (epoch,seq) 互不干扰', () => {
    const g = createSseReplayDedup('global')
    const t = createSseReplayDedup('token', { expectedSid: () => 'sess-1' })
    expect(g.admit(frame(`g:${E1}:5`))).toBe(true)
    expect(t.admit(frame(`t:sess-1:${E1}:5`))).toBe(true) // token 流 seq 5 与全局流无关
    expect(g.admit(frame(`g:${E1}:5`))).toBe(false)
    expect(t.admit(frame(`t:sess-1:${E1}:5`))).toBe(false)
    expect(g.lastAppliedSeq).toBe(5)
    expect(t.lastAppliedSeq).toBe(5)
    // 跨 scope ID 抵达对方流：fail-safe 投放（不参与去重），且不污染状态——
    // 全局流收 t:… 后 g:5 依旧抑制，反之亦然。
    expect(g.admit(frame(`t:sess-1:${E1}:9`))).toBe(true)
    expect(t.admit(frame(`g:${E1}:9`))).toBe(true)
    expect(g.admit(frame(`g:${E1}:5`))).toBe(false)
    expect(t.admit(frame(`t:sess-1:${E1}:5`))).toBe(false)
  })

  it('token 域 expectedSid：跨 sid ID fail-safe 投放且不推进本流状态', () => {
    const t = createSseReplayDedup('token', { expectedSid: () => 'sess-1' })
    expect(t.admit(frame(`t:sess-1:${E1}:3`))).toBe(true)
    expect(t.admit(frame(`t:sess-other:${E1}:99`))).toBe(true) // 跨 sid：投放
    expect(t.lastAppliedSeq).toBe(3) // 未被 sess-other 的 99 推进
    expect(t.admit(frame(`t:sess-1:${E1}:3`))).toBe(false) // 本流抑制照常
    // expectedSid 返回 null（当前无会话）→ 跳过域校验（宽松投放）。
    const t2 = createSseReplayDedup('token', { expectedSid: () => null })
    expect(t2.admit(frame(`t:any:${E1}:1`))).toBe(true)
  })

  it('解析失败 / 无 id 帧恒投放（fail-safe）', () => {
    const d = createSseReplayDedup('global')
    expect(d.admit(frame(undefined))).toBe(true) // meta/resync/heartbeat 无 id
    expect(d.admit(frame('g:oops'))).toBe(true) // 解析失败
    expect(d.admit(frame('legacy-opaque-id'))).toBe(true)
    expect(d.lastAppliedSeq).toBeNull() // 全部未参与去重
  })

  it('reset：清空世界与水位（token 流会话切换语义）', () => {
    const d = createSseReplayDedup('token', { expectedSid: () => 'sess-1' })
    expect(d.admit(meta(JSON.stringify({ epoch: E1 })))).toBe(true)
    expect(d.admit(frame(`t:sess-1:${E1}:8`))).toBe(true)
    d.reset()
    expect(d.epoch).toBeNull()
    expect(d.lastAppliedSeq).toBeNull()
    // 重置后同帧再投放（新会话序号世界从零开始）。
    expect(d.admit(frame(`t:sess-1:${E1}:1`))).toBe(true)
  })
})

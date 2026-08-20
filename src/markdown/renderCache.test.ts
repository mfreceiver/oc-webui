// src/markdown/renderCache.test.ts
//
// F-041（审计整改 B6）验收数值断言（方案 §3-B6 冻结）：
//   ① 无关响应式更新未变消息：新增 renderMarkdown 调用 = 0（全命中）
//   ② 单条内容变化：仅该条重渲染，新增调用 = 1
//   ③ highlighter 就绪翻转：全量失效重建，新增调用次数 ≤ 缓存内条目数
//      （且恰等于条目数——确定性上界）
//   ④ 超容量（>500）：最旧条目确定性淘汰（重渲染该条才重新计算），最新 500 命中
//   ⑤ 无稳定 ID 行不缓存（每次直调）
//
// renderer 以计数 mock 替身（onHighlighterReady 捕获 renderCache 的自接线回调，
// fireReady 模拟就绪翻转；不 mock 被测模块本身）。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  let calls = 0
  let registered: Array<(ready: boolean) => void> = []
  return {
    calls: () => calls,
    resetCalls: () => {
      calls = 0
    },
    fireReady: () => {
      for (const cb of registered) cb(true)
    },
    mocks: {
      renderMarkdown: (text: string): string => {
        calls += 1
        return `<md>${text}</md>`
      },
      onHighlighterReady: (cb: (ready: boolean) => void): void => {
        registered.push(cb)
      },
      offHighlighterReady: (cb: (ready: boolean) => void): void => {
        registered = registered.filter((c) => c !== cb)
      },
    },
  }
})

vi.mock('./renderer', () => ({
  renderMarkdown: h.mocks.renderMarkdown,
  onHighlighterReady: h.mocks.onHighlighterReady,
  offHighlighterReady: h.mocks.offHighlighterReady,
}))

import { bumpRendererEpochForTests, cachedRenderMarkdown, cacheSizeForTests, clearCacheForTests, epochsForTests } from './renderCache'

describe('F-041 renderMarkdown 记忆化（LRU ≤500）', () => {
  beforeEach(() => {
    h.resetCalls()
    clearCacheForTests()
  })

  it('① 未变消息重复渲染零新增调用（全命中）；② 单条内容变化仅该条重渲染 +1', () => {
    expect(cachedRenderMarkdown('文本 A', 'msg-a')).toBe('<md>文本 A</md>')
    expect(cachedRenderMarkdown('文本 B', 'msg-b')).toBe('<md>文本 B</md>')
    expect(h.calls()).toBe(2)

    // ① 无关更新带动的全量重渲染：全命中，零新增
    expect(cachedRenderMarkdown('文本 A', 'msg-a')).toBe('<md>文本 A</md>')
    expect(cachedRenderMarkdown('文本 B', 'msg-b')).toBe('<md>文本 B</md>')
    expect(h.calls()).toBe(2)

    // ② msg-a 内容变化：仅该条 miss 重算
    expect(cachedRenderMarkdown('文本 A（修订）', 'msg-a')).toBe('<md>文本 A（修订）</md>')
    expect(h.calls()).toBe(3)
    // 旧内容键仍在缓存（LRU 容量内），回看旧文本不再重算
    expect(cachedRenderMarkdown('文本 A', 'msg-a')).toBe('<md>文本 A</md>')
    expect(h.calls()).toBe(3)
  })

  it('③ highlighter 就绪翻转：代次入键全量失效，重建调用次数恰等于缓存条目数', () => {
    cachedRenderMarkdown('t1', 'm1')
    cachedRenderMarkdown('t2', 'm2')
    cachedRenderMarkdown('t3', 'm3')
    expect(h.calls()).toBe(3)
    expect(epochsForTests().highlighter).toBe(0)

    h.fireReady() // 就绪翻转（renderCache 自接线回调 → highlighterEpoch += 1）
    expect(epochsForTests().highlighter).toBe(1)

    h.resetCalls()
    cachedRenderMarkdown('t1', 'm1')
    cachedRenderMarkdown('t2', 'm2')
    cachedRenderMarkdown('t3', 'm3')
    expect(h.calls()).toBe(3) // ≤ 缓存条目数（恰等：全量重建一次）
    // 代次失配是惰性失效：旧代条目仍占位（3+3=6），由 LRU 容量自然淘汰——
    // 方案断言的「重建调用次数 ≤ 缓存条目数」已在上一行锁定
    expect(cacheSizeForTests()).toBe(6)

    // 翻转后稳定：再次全量渲染零新增
    cachedRenderMarkdown('t1', 'm1')
    cachedRenderMarkdown('t2', 'm2')
    cachedRenderMarkdown('t3', 'm3')
    expect(h.calls()).toBe(3)
  })

  it('④ 超容量：最旧条目确定性淘汰，最新 500 命中', () => {
    for (let i = 0; i < 501; i += 1) cachedRenderMarkdown(`t${i}`, `m${i}`)
    expect(cacheSizeForTests()).toBe(500) // m0 已被淘汰

    // 最新 500 全命中：零新增
    h.resetCalls()
    for (let i = 1; i <= 500; i += 1) expect(cachedRenderMarkdown(`t${i}`, `m${i}`)).toBe(`<md>t${i}</md>`)
    expect(h.calls()).toBe(0)

    // 最旧的 m0 已淘汰：重渲染触发重算（确定性——非随机逐出）
    expect(cachedRenderMarkdown('t0', 'm0')).toBe('<md>t0</md>')
    expect(h.calls()).toBe(1)
    // m0 重入后 m1 成为最旧，再超容时被淘汰
    expect(cacheSizeForTests()).toBe(500)
    cachedRenderMarkdown('t501', 'm501')
    expect(cacheSizeForTests()).toBe(500)
    h.resetCalls()
    expect(cachedRenderMarkdown('t1', 'm1')).toBe('<md>t1</md>') // m1 被淘汰 → 重算
    expect(h.calls()).toBe(1)
    expect(cachedRenderMarkdown('t501', 'm501')).toBe('<md>t501</md>')
  })

  it('⑤ 无稳定 ID 行不缓存（每次直调 renderMarkdown）', () => {
    expect(cachedRenderMarkdown('本地回显', null)).toBe('<md>本地回显</md>')
    expect(cachedRenderMarkdown('本地回显', null)).toBe('<md>本地回显</md>')
    expect(h.calls()).toBe(2)
    expect(cacheSizeForTests()).toBe(0)
  })

  it('缓存键含完整文本：同 ID 不同文本不串位；renderer 代次推进同款全量失效', () => {
    expect(cachedRenderMarkdown('甲', 'm1')).toBe('<md>甲</md>')
    expect(cachedRenderMarkdown('乙', 'm1')).toBe('<md>乙</md>') // 同 ID 不同文本 → 各自键
    expect(h.calls()).toBe(2)

    h.resetCalls()
    cachedRenderMarkdown('甲', 'm1')
    cachedRenderMarkdown('乙', 'm1')
    expect(h.calls()).toBe(0) // 两键均在缓存

    bumpRendererEpochForTests()
    h.resetCalls()
    cachedRenderMarkdown('甲', 'm1')
    expect(h.calls()).toBe(1) // 代次失配 → 重建
  })
})

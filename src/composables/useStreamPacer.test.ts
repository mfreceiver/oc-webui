// useStreamPacer 单测（redesign §6.P2）：150ms 节流 / 窗口外首字节即显 /
// 窗口内只标记到期 flush / 终态 liveDone 立即 flush。vi.useFakeTimers 控制
// Date.now 与 setTimeout（vitest fake timers 同时 mock Date）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, nextTick, type EffectScope } from 'vue'
import { useStreamPacer, STREAM_WINDOW_MS } from './useStreamPacer'

let scope: EffectScope | undefined

function setup() {
  const liveText = ref('')
  const liveDone = ref(false)
  scope = effectScope()
  const pacer = scope.run(() => useStreamPacer(liveText, liveDone))!
  return { liveText, liveDone, pacer }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  scope?.stop()
  scope = undefined
  vi.useRealTimers()
})

describe('useStreamPacer', () => {
  it('首字节（窗口外）立即更新 displayText', async () => {
    const { liveText, pacer } = setup()
    expect(pacer.displayText.value).toBe('')
    liveText.value = 'hello'
    await nextTick()
    // 不推进任何定时器——窗口外首字节必须即时可见。
    expect(pacer.displayText.value).toBe('hello')
  })

  it('窗口内的增量只标记，150ms 窗口到期后 flush 最新全文', async () => {
    const { liveText, pacer } = setup()
    liveText.value = 'a'
    await nextTick()
    expect(pacer.displayText.value).toBe('a')

    // 窗口内连续增量（不推进时间）——displayText 保持旧值。
    liveText.value = 'ab'
    await nextTick()
    liveText.value = 'abc'
    await nextTick()
    expect(pacer.displayText.value).toBe('a')

    // 窗口到期：一次性 flush 到最新全文（中间态 'ab' 不渲染）。
    vi.advanceTimersByTime(STREAM_WINDOW_MS)
    await nextTick()
    expect(pacer.displayText.value).toBe('abc')
  })

  it('窗口到期后回到「窗口外」语义：下一个 chunk 再次立即更新', async () => {
    const { liveText, pacer } = setup()
    liveText.value = 'a'
    await nextTick()
    liveText.value = 'ab'
    await nextTick()
    vi.advanceTimersByTime(STREAM_WINDOW_MS)
    await nextTick()
    expect(pacer.displayText.value).toBe('ab')

    // flush 后开启新窗口：先让新窗口完整流逝（无 pending，无事发生），
    // 此刻距上次 flush 已 ≥150ms → 新 chunk 立即渲染。
    vi.advanceTimersByTime(STREAM_WINDOW_MS)
    await nextTick()
    expect(pacer.displayText.value).toBe('ab')
    liveText.value = 'abc'
    await nextTick()
    expect(pacer.displayText.value).toBe('abc')
  })

  it('liveDone（终态）到达时无视窗口立即 flush', async () => {
    const { liveText, liveDone, pacer } = setup()
    liveText.value = 'a'
    await nextTick()
    // 窗口内追加终稿 + 终态同 tick 到达。
    liveText.value = 'a-final'
    liveDone.value = true
    await nextTick()
    expect(pacer.displayText.value).toBe('a-final')
    // 无残留定时器任务。
    expect(vi.getTimerCount()).toBe(0)
  })

  it('终态后的尾帧文本立即同步（不经窗口）', async () => {
    const { liveText, liveDone, pacer } = setup()
    liveDone.value = true
    await nextTick()
    liveText.value = 'tail'
    await nextTick()
    expect(pacer.displayText.value).toBe('tail')
  })

  it('手动 flush 幂等对齐最新全文', async () => {
    const { liveText, pacer } = setup()
    liveText.value = 'x'
    await nextTick()
    liveText.value = 'xy'
    await nextTick()
    expect(pacer.displayText.value).toBe('x')
    pacer.flush()
    expect(pacer.displayText.value).toBe('xy')
    pacer.flush()
    expect(pacer.displayText.value).toBe('xy')
  })
})

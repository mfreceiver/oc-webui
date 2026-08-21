// useElapsedTimer 单测（redesign §3.6 RunningPill mm:ss）：
// running 变 true 起计时（清零）每秒 tick；变 false 停止保留最后值；
// label 恒 mm:ss（≥1h 溢出到 mm 进位，不做小时位）。
// vi.useFakeTimers 同时 mock setInterval 与 Date（见 useStreamPacer.test.ts 同款做法）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope, type Ref } from 'vue'
import { useElapsedTimer, type UseElapsedTimerReturn } from './useElapsedTimer'

let scope: EffectScope | undefined

function setup(initialRunning = false): { running: Ref<boolean>; timer: UseElapsedTimerReturn } {
  const running = ref(initialRunning)
  scope = effectScope()
  const timer = scope.run(() => useElapsedTimer(running))!
  return { running, timer }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  scope?.stop()
  scope = undefined
  vi.useRealTimers()
})

describe('useElapsedTimer', () => {
  it('未运行：恒 00:00，推进时间不 tick（无 interval 在跑）', () => {
    const { timer } = setup(false)
    expect(timer.elapsedSec.value).toBe(0)
    expect(timer.elapsedLabel.value).toBe('00:00')
    vi.advanceTimersByTime(10_000)
    expect(timer.elapsedSec.value).toBe(0)
    expect(timer.elapsedLabel.value).toBe('00:00')
  })

  it('running=true 起步（immediate）：从 00:00 起每秒 tick，65s → 01:05', () => {
    const { timer } = setup(true)
    expect(timer.elapsedLabel.value).toBe('00:00')
    vi.advanceTimersByTime(1000)
    expect(timer.elapsedSec.value).toBe(1)
    expect(timer.elapsedLabel.value).toBe('00:01')
    vi.advanceTimersByTime(64_000)
    expect(timer.elapsedSec.value).toBe(65)
    expect(timer.elapsedLabel.value).toBe('01:05')
  })

  it('false → true：起跑清零计时（丢弃此前状态）', async () => {
    const { running, timer } = setup(false)
    vi.advanceTimersByTime(30_000)
    expect(timer.elapsedSec.value).toBe(0)
    running.value = true
    await nextTick()
    expect(timer.elapsedSec.value).toBe(0)
    vi.advanceTimersByTime(2000)
    expect(timer.elapsedSec.value).toBe(2)
    expect(timer.elapsedLabel.value).toBe('00:02')
  })

  it('true → false：停止并保留最后值（不再随时间推进）', async () => {
    const { running, timer } = setup(true)
    vi.advanceTimersByTime(5000)
    expect(timer.elapsedSec.value).toBe(5)
    running.value = false
    await nextTick()
    vi.advanceTimersByTime(60_000)
    expect(timer.elapsedSec.value).toBe(5)
    expect(timer.elapsedLabel.value).toBe('00:05')
  })

  it('停止后再起跑重新清零：5s → 停 → 起跑立即 00:00', async () => {
    const { running, timer } = setup(true)
    vi.advanceTimersByTime(5000)
    running.value = false
    await nextTick()
    running.value = true
    await nextTick()
    expect(timer.elapsedSec.value).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(timer.elapsedSec.value).toBe(1)
    expect(timer.elapsedLabel.value).toBe('00:01')
  })

  it('≥1h 溢出到分钟位（不做小时位）：3600s → 60:00', () => {
    const { timer } = setup(true)
    vi.advanceTimersByTime(3_600_000)
    expect(timer.elapsedSec.value).toBe(3600)
    expect(timer.elapsedLabel.value).toBe('60:00')
  })

  it('effect scope 注销：stop 后 interval 清理，不再 tick', () => {
    const { timer } = setup(true)
    vi.advanceTimersByTime(2000)
    expect(timer.elapsedSec.value).toBe(2)
    scope!.stop()
    vi.advanceTimersByTime(30_000)
    expect(timer.elapsedSec.value).toBe(2) // 冻结在注销前
  })
})

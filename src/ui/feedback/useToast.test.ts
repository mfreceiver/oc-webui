import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_TOAST_DURATION, useToast } from './useToast'

const { toasts, push, remove, clear } = useToast()

beforeEach(() => {
  vi.useFakeTimers()
  clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useToast', () => {
  it('push 默认 info + 默认过期并入栈，返回递增 id', () => {
    const first = push('已保存')
    const second = push('再次保存')
    expect(first).toBeGreaterThan(0)
    expect(second).toBeGreaterThan(first)
    expect(toasts.value).toHaveLength(2)
    expect([...toasts.value]).toMatchObject([
      { kind: 'info', message: '已保存', duration: DEFAULT_TOAST_DURATION },
      { kind: 'info', message: '再次保存', duration: DEFAULT_TOAST_DURATION },
    ])
  })

  it('kind 与 duration 可配', () => {
    push('导出失败', { kind: 'error', duration: 100 })
    expect([...toasts.value]).toMatchObject([
      { kind: 'error', message: '导出失败', duration: 100 },
    ])
  })

  it('到期自动移除', () => {
    push('临时通知', { duration: 100 })
    vi.advanceTimersByTime(99)
    expect(toasts.value).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(toasts.value).toHaveLength(0)
  })

  it('duration=0 常驻，不随时间移除', () => {
    push('常驻通知', { duration: 0 })
    vi.advanceTimersByTime(60_000)
    expect(toasts.value).toHaveLength(1)
  })

  it('remove 手动移除并清理计时器', () => {
    const id = push('手动移除', { duration: 50 })
    remove(id)
    expect(toasts.value).toHaveLength(0)
    vi.advanceTimersByTime(50)
    expect(toasts.value).toHaveLength(0)
  })

  it('remove 只命中目标 id', () => {
    const keepId = push('保留', { duration: 0 })
    const dropId = push('丢弃', { duration: 0 })
    remove(dropId)
    expect(toasts.value).toHaveLength(1)
    expect(toasts.value[0]?.id).toBe(keepId)
  })

  it('多实例共享同一模块级栈', () => {
    const another = useToast()
    push('共享栈', { duration: 0 })
    expect(another.toasts.value).toHaveLength(1)
    expect(toasts.value).toHaveLength(1)
  })
})

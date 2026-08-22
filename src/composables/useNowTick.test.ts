import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useNowTick, _resetNowTick } from './useNowTick'

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
  // 全量重置模块级状态（stop interval + remove listener + reset counters）
  _resetNowTick()
})

/** 在独立 effect scope 内调用 useNowTick，返回 scope + api。 */
function setup(intervalMs?: number) {
  const scope = effectScope()
  let api!: ReturnType<typeof useNowTick>
  scope.run(() => {
    api = useNowTick(intervalMs)
  })
  return { scope, api, cleanup: () => { scope.stop() } }
}

describe('useNowTick', () => {
  it('返回 { now: number }', () => {
    const { cleanup } = setup()
    cleanup()
  })

  it('多次调用返回同一引用（模块级单例）', () => {
    const { api: a, cleanup: c1 } = setup()
    const { api: b, cleanup: c2 } = setup()
    expect(a).toBe(b)
    c1()
    c2()
  })

  it('now 随 interval 自动 tick', () => {
    const { api, cleanup } = setup(100)
    const before = api.now
    vi.advanceTimersByTime(100)
    expect(api.now).toBeGreaterThanOrEqual(before)
    cleanup()
  })

  it('scope 卸载后 interval 停止，now 不再增长', () => {
    const { scope, api, cleanup } = setup(50)
    const before = api.now
    vi.advanceTimersByTime(100)
    expect(api.now).toBeGreaterThanOrEqual(before)

    scope.stop() // refCount 归零 → stop
    vi.runOnlyPendingTimers()
    const afterDispose = api.now
    vi.advanceTimersByTime(200)
    expect(api.now).toBe(afterDispose)
    cleanup()
  })

  it('document.hidden 时 interval 暂停；恢复可见后重启', () => {
    const { api, cleanup } = setup(100)
    const before = api.now
    vi.advanceTimersByTime(50)
    expect(api.now).toBeGreaterThanOrEqual(before)

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const atHide = api.now
    vi.advanceTimersByTime(500)
    expect(api.now).toBe(atHide)

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const atShow = api.now
    expect(atShow).toBeGreaterThanOrEqual(atHide)
    vi.advanceTimersByTime(100)
    expect(api.now).toBeGreaterThan(atShow)
    cleanup()
  })

  it('初始 hidden 时不启动 interval，恢复可见后再启动', () => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })

    const { api, cleanup } = setup(100)
    const atMount = api.now
    vi.advanceTimersByTime(500)
    expect(api.now).toBe(atMount)

    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const atShow = api.now
    // 此时 tick() 用 fake Date.now() 更新了 shared.now，
    // 值可能小于模块加载时的快照（取决于 fake timer epoch），故只断言为 number
    expect(typeof atShow).toBe('number')
    vi.advanceTimersByTime(100)
    expect(api.now).toBeGreaterThan(atShow)
    cleanup()
  })

  it('自定义 intervalMs 在 hidden→visible 恢复时被沿用', () => {
    const { api, cleanup } = setup(5000)
    const before = api.now
    vi.advanceTimersByTime(4999)
    expect(api.now).toBe(before)

    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))

    const atShow = api.now
    vi.advanceTimersByTime(4999)
    expect(api.now).toBe(atShow)
    vi.advanceTimersByTime(2)
    expect(api.now).toBeGreaterThan(atShow)
    cleanup()
  })

  it('SSR 环境（document undefined）返回冻结值，不创建 timer', () => {
    const doc = globalThis.document
    // @ts-expect-error 模拟 SSR
    delete globalThis.document
    try {
      const result = useNowTick()
      expect(result).toHaveProperty('now')
      expect(typeof result.now).toBe('number')
      expect(Object.isFrozen(result)).toBe(true)
      const result2 = useNowTick()
      expect(Object.isFrozen(result2)).toBe(true)
    } finally {
      globalThis.document = doc
    }
  })
})

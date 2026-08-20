/**
 * useDirectories 数据流测试（F-016：自 useSessionList 剥离的目录最小面）。
 * 覆盖：冷启动、directoriesState 三态（F4）、stale 防护（F7）、
 * resync/server.connected 节流恢复（仅目录端点），以及 F-016 验收：
 * 启动与恢复全程不发起会话列表请求（getSessions 零调用）。
 */
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { getDirectories, getSessions } from '../api/endpoints'
import { useDirectories, type UseDirectoriesReturn } from './useDirectories'

vi.mock('../api/endpoints', () => ({
  getDirectories: vi.fn(),
  getSessions: vi.fn(),
}))

let scope: EffectScope | null = null

function setup(): UseDirectoriesReturn {
  scope = effectScope()
  return scope.run(() => useDirectories())!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getDirectories).mockReset().mockResolvedValue([])
  // F-016 验收锚点：目录面不得发起会话列表请求——mock 为炸弹，任何调用即失败。
  vi.mocked(getSessions).mockReset().mockImplementation(() => {
    throw new Error('F-016 违约：useDirectories 路径发起了 getSessions 请求')
  })
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
})

describe('useDirectories', () => {
  it('冷启动即拉目录：loaded + 数据落地（F-016：无会话列表请求）', async () => {
    vi.mocked(getDirectories).mockResolvedValue([{ directory: '/p/x', activeRootSessionCount: 1 }])
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([{ directory: '/p/x', activeRootSessionCount: 1 }])
    expect(api.directoriesState.value).toBe('loaded')
    expect(getDirectories).toHaveBeenCalledTimes(1)
    expect(getSessions).not.toHaveBeenCalled()
  })

  it('冷启动即失败：directories 空数组 + state=failed（不与「成功空表」混淆）', async () => {
    vi.mocked(getDirectories).mockRejectedValue(
      new ApiError({ code: 'network_error', message: '网络请求失败 /slimapi/directories', httpStatus: 0 }),
    )
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([])
    expect(api.directoriesState.value).toBe('failed')
  })

  it('resync → 节流目录恢复：5s 窗口内合并为一次重拉，且不发会话列表请求', async () => {
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(getDirectories).toHaveBeenCalledTimes(1)
    api.onResync() // server.connected 欢迎帧
    api.onResync() // 同窗口重连 → 合并
    await vi.advanceTimersByTimeAsync(4_999)
    expect(getDirectories).toHaveBeenCalledTimes(1) // 窗口内合并
    await vi.advanceTimersByTimeAsync(1)
    expect(getDirectories).toHaveBeenCalledTimes(2) // 恰一次重拉
    expect(getSessions).not.toHaveBeenCalled() // F-016：恢复只触目录端点
  })

  it('作用域销毁清除挂起的节流定时器（不泄漏重拉）', async () => {
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    api.onResync()
    scope?.stop()
    scope = null
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getDirectories).toHaveBeenCalledTimes(1) // 销毁后不再重拉
  })
})

describe('useDirectories F7（stale 响应防护）', () => {
  it('stale loadDirectories response (older call resolving late) does not overwrite the newer one', async () => {
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([]) // beforeEach 默认空
    let resolveSlow!: (d: { directory: string }[]) => void
    vi.mocked(getDirectories)
      .mockReset()
      .mockImplementationOnce(
        () => new Promise<{ directory: string }[]>((r) => { resolveSlow = r }),
      )
      .mockResolvedValueOnce([{ directory: '/fast' }])
    void api.loadDirectories() // 慢调用（挂起）
    await api.loadDirectories() // 快调用立即完成
    expect(api.directories.value).toEqual([{ directory: '/fast' }])
    resolveSlow([{ directory: '/slow-stale' }]) // 旧响应晚到
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([{ directory: '/fast' }]) // 未被旧响应覆盖
  })
})

describe('useDirectories F4（rev-sgpt B5b 终审：directoriesState 权威状态）', () => {
  it('三态转移：创建即 pending（在途）→ 成功 loaded；再拉失败 → failed（seq 守卫）', async () => {
    // 在途：挂起 promise 未结算 → pending。
    let resolveDirs: (v: { directory: string; activeRootSessionCount: number }[]) => void = () => {}
    vi.mocked(getDirectories).mockReturnValue(
      new Promise((r) => {
        resolveDirs = r
      }),
    )
    const api = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directoriesState.value).toBe('pending')

    resolveDirs([{ directory: '/p/x', activeRootSessionCount: 1 }])
    await vi.advanceTimersByTimeAsync(0)
    expect(api.directories.value).toEqual([{ directory: '/p/x', activeRootSessionCount: 1 }])
    expect(api.directoriesState.value).toBe('loaded')

    // 失败：显式 failed（directories 保留旧值，但权威性已失——空组判定回退 unknown）。
    vi.mocked(getDirectories).mockRejectedValue(new Error('boom'))
    await api.loadDirectories()
    expect(api.directoriesState.value).toBe('failed')
    expect(api.directories.value).toEqual([{ directory: '/p/x', activeRootSessionCount: 1 }])

    // 恢复：重试成功 → 回到 loaded。
    vi.mocked(getDirectories).mockResolvedValue([{ directory: '/p/y', activeRootSessionCount: 0 }])
    await api.loadDirectories()
    expect(api.directoriesState.value).toBe('loaded')
    expect(api.directories.value).toEqual([{ directory: '/p/y', activeRootSessionCount: 0 }])
  })
})

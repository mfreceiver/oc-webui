/**
 * usePendingCards 数据流测试：mock @/api/endpoints 双聚合端点 + fake timers。
 * 覆盖：冷启动 allSettled 双拉、一败一成、asked 2s trailing 节流合并
 * （v1/v2 前缀双形态归一）、resolved 乐观移除（F6 (directory,id) 二元组 +
 * 冲突/缺失放弃）、F1 partial envelope 保留合并 + directoryErrors 暴露、
 * F2 刷新代次乱序丢弃 + scope dispose 清 timer/失活、F3 mode 注入。
 */
import { effectScope, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPermissions, getQuestions } from '../api/endpoints'
import type { PermissionEntry, QpControlFrame, QpDirectoryError, QuestionEntry } from '../api/protocol'
import { usePendingCards, type PendingCardsState } from './usePendingCards'

vi.mock('../api/endpoints', () => ({
  getQuestions: vi.fn(),
  getPermissions: vi.fn(),
}))

const QUESTIONS: QuestionEntry[] = [
  {
    id: 'q_1',
    sessionID: 'ses_1',
    directory: '/w',
    questions: [{ question: '继续？', options: [{ label: '是' }] }],
  },
]

const PERMISSIONS: PermissionEntry[] = [
  { id: 'p_1', sessionID: 'ses_1', directory: '/w', permission: 'bash', patterns: [], metadata: {}, always: [] },
  { id: 'p_2', sessionID: 'ses_2', directory: '/other', permission: 'webfetch', patterns: [], metadata: {}, always: [] },
]

function qEnvelope(items: QuestionEntry[] = QUESTIONS, auth: string[] | null = null) {
  return { items, errors: [], authoritativeDirectories: auth, discoveryComplete: true }
}

function pEnvelope(items: PermissionEntry[] = PERMISSIONS, auth: string[] | null = null) {
  return { items, errors: [], authoritativeDirectories: auth, discoveryComplete: true }
}

let scope: EffectScope | null = null

function setup(mode: 'v2' | 'v3' = 'v2'): PendingCardsState {
  scope?.stop()
  scope = effectScope()
  return scope.run(() => usePendingCards(ref(mode)))!
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(getQuestions).mockReset().mockResolvedValue(qEnvelope())
  vi.mocked(getPermissions).mockReset().mockResolvedValue(pEnvelope())
})

afterEach(() => {
  scope?.stop()
  scope = null
  vi.useRealTimers()
})

describe('usePendingCards', () => {
  it('冷启动：创建即并行拉取两聚合端点，items 各自落位，无错误', async () => {
    const cards = setup()
    expect(cards.loading.value).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
    expect(getQuestions).toHaveBeenCalledWith('v2')
    expect(getPermissions).toHaveBeenCalledWith('v2')
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(cards.permissions.value).toEqual(PERMISSIONS)
    expect(cards.error.value).toBeNull()
    expect(cards.directoryErrors.value).toEqual([])
    expect(cards.loading.value).toBe(false)
  })

  it('F3 mode 注入：读取当前 mode.value，切换后重拉用新值', async () => {
    const cards = setup('v3')
    await vi.advanceTimersByTimeAsync(0)
    expect(getQuestions).toHaveBeenCalledWith('v3')
    expect(getQuestions).not.toHaveBeenCalledWith('v2')
    await cards.refresh()
    expect(getQuestions).toHaveBeenLastCalledWith('v3')
  })

  it('一败一成（allSettled）：questions 失败不拖 permissions；error 记录失败侧，成功侧数据保留', async () => {
    vi.mocked(getQuestions).mockRejectedValue(new Error('boom'))
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.questions.value).toEqual([])
    expect(cards.permissions.value).toEqual(PERMISSIONS)
    expect(cards.error.value).toContain('questions')
    expect(cards.error.value).toContain('boom')
    expect(cards.loading.value).toBe(false)
  })

  it('F1 全量（authoritativeDirectories=null）：整体替换 questions/permissions', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    const freshQ: QuestionEntry[] = [
      { id: 'q_9', sessionID: 'ses_9', directory: '/new', questions: [] },
    ]
    vi.mocked(getQuestions).mockResolvedValueOnce(qEnvelope(freshQ, null))
    await cards.refresh()
    expect(cards.questions.value).toEqual(freshQ)
  })

  it('F1 partial（authoritativeDirectories 数组）：仅替换所列目录，其它目录旧卡片保留', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1', 'p_2'])
    const newW: PermissionEntry = {
      id: 'p_3', sessionID: 'ses_3', directory: '/w', permission: 'edit', patterns: [], metadata: {}, always: [],
    }
    vi.mocked(getPermissions).mockResolvedValueOnce(pEnvelope([newW], ['/w']))
    await cards.refresh()
    // /w 的 p_1 被替换为 p_3；/other 的 p_2（不在权威列表）保留
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2', 'p_3'])
    expect(cards.permissions.value.every((p) => p.id !== 'p_1')).toBe(true)
  })

  it('F1 isolated errors：envelope.errors 暴露为 directoryErrors，成功无错后清空', async () => {
    vi.mocked(getQuestions).mockResolvedValueOnce({
      items: [],
      errors: [{ directory: '/x', code: 'dir_offline' }],
      authoritativeDirectories: ['/w'],
      discoveryComplete: false,
    })
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.directoryErrors.value).toEqual([{ directory: '/x', code: 'dir_offline' }])
    await cards.refresh() // 全部成功 → 清空
    expect(cards.directoryErrors.value).toEqual([])
  })

  it('F8 per-lane：questions rejected 保留该 lane 旧错；permissions fulfilled 用本轮替换；双成功全清', async () => {
    function envelopeWith(errors: QpDirectoryError[]) {
      return { items: [], errors, authoritativeDirectories: null, discoveryComplete: true }
    }
    const QX: QpDirectoryError = { directory: '/qx', code: 'dir_offline' }
    const PA: QpDirectoryError = { directory: '/pa', code: 'dir_offline' }
    const PB: QpDirectoryError = { directory: '/pb', code: 'dir_offline' }

    const cards = setup()
    await vi.advanceTimersByTimeAsync(0) // 冷启动双成功无错
    expect(cards.directoryErrors.value).toEqual([])

    // 轮 1：双 fulfilled，各带 1 条 isolated 错误
    vi.mocked(getQuestions).mockResolvedValueOnce(envelopeWith([QX]))
    vi.mocked(getPermissions).mockResolvedValueOnce(envelopeWith([PA]))
    await cards.refresh()
    expect(cards.directoryErrors.value).toEqual([QX, PA])

    // 轮 2：questions rejected（/qx 侧必须保留旧值，不被另一 lane 成功清空）
    //        + permissions fulfilled（/pa → /pb 替换）
    vi.mocked(getQuestions).mockRejectedValueOnce(new Error('lane down'))
    vi.mocked(getPermissions).mockResolvedValueOnce(envelopeWith([PB]))
    await cards.refresh()
    expect(cards.directoryErrors.value).toEqual([QX, PB])

    // 轮 3：双 fulfilled 无错 → 两侧都清
    await cards.refresh()
    expect(cards.directoryErrors.value).toEqual([])
  })

  it('asked 节流合并：question.asked + question.v2.asked + permission.v2.asked 3 帧 → 2s 后仅一次重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()

    cards.onEvent({ directory: '/w', type: 'question.asked', properties: { id: 'q_9' } })
    cards.onEvent({ directory: '/w', type: 'question.v2.asked', properties: { id: 'q_10' } })
    cards.onEvent({ directory: '/unknown-dir', type: 'permission.v2.asked', properties: {} })

    await vi.advanceTimersByTimeAsync(1_999)
    expect(getQuestions).not.toHaveBeenCalled() // trailing：窗口内不重拉
    await vi.advanceTimersByTimeAsync(1)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
    expect(cards.error.value).toBeNull()
  })

  it('节流窗口滚动：2s 后新帧重新调度（不清零合并语义 = 固定 trailing）', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()

    cards.onEvent({ type: 'permission.asked', properties: {} })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    cards.onEvent({ type: 'permission.asked', properties: {} })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(2)
  })

  it('F7 六种 IMMEDIATE 帧逐一消费：4×asked（含 .v2 归一）各自调度重拉', async () => {
    for (const type of [
      'question.asked',
      'question.v2.asked',
      'permission.asked',
      'permission.v2.asked',
    ]) {
      const cards = setup()
      await vi.advanceTimersByTimeAsync(0)
      vi.mocked(getQuestions).mockClear()
      cards.onEvent({ directory: '/w', type, properties: {} })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(getQuestions, `${type} 应触发一次重拉`).toHaveBeenCalledTimes(1)
      scope?.stop()
      scope = null
    }
  })

  it('resolved 乐观移除（F6 二元组）：permission.v2.resolved(directory=/w, requestID=p_1) → 立删 + 节流重拉兜底', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.permissions.value).toHaveLength(2)

    vi.mocked(getPermissions).mockClear()
    const frame: QpControlFrame = {
      directory: '/w',
      type: 'permission.v2.resolved',
      properties: { sessionID: 'ses_1', requestID: 'p_1', reply: 'once' },
    }
    cards.onEvent(frame)
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2']) // 立即移除，不等重拉
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1) // 兜底重拉已发生
  })

  it('resolved（v1 前缀）以 properties.id + directory 二元组移除', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ directory: '/other', type: 'permission.resolved', properties: { id: 'p_2' } })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1'])
  })

  it('F6 多 id 字段同值（requestID==id）→ 一致，正常移除', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({
      directory: '/w',
      type: 'permission.resolved',
      properties: { requestID: 'p_1', id: 'p_1' },
    })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2'])
  })

  it('F6 跨目录同 id 不误删：directory=/w + id=p_2（p_2 在 /other）→ 保留，仅重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ directory: '/w', type: 'permission.resolved', properties: { id: 'p_2' } })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1', 'p_2'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('F6 id 字段冲突（requestID≠id）→ 放弃乐观删除，仅重拉兜底', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({
      directory: '/w',
      type: 'permission.resolved',
      properties: { requestID: 'p_1', id: 'p_x' },
    })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1', 'p_2'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('F6 frame.directory 缺失 → 不动本地列表（即使 id 命中），仅重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ type: 'permission.resolved', properties: { id: 'p_1' } })
    expect(cards.permissions.value).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('resolved properties 无可用 id → 不动本地列表，仅调度重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ directory: '/w', type: 'permission.resolved', properties: { reply: 'reject' } })
    expect(cards.permissions.value).toHaveLength(2)
    vi.mocked(getPermissions).mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('未知/无关帧（如 session.digest、缺 type）安全忽略：不调度重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    cards.onEvent({ type: 'session.digest', properties: { sessionID: 's' } })
    cards.onEvent({ directory: '/w', properties: {} })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getQuestions).not.toHaveBeenCalled()
  })

  it('F2 慢请求乱序：旧代次响应晚到被丢弃，状态=最新代次', async () => {
    let resolveSlow!: (v: ReturnType<typeof qEnvelope>) => void
    vi.mocked(getQuestions).mockImplementationOnce(
      () => new Promise((resolve) => { resolveSlow = resolve }),
    )
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.loading.value).toBe(true) // 首代悬挂中

    const fresh: QuestionEntry[] = [
      { id: 'q_new', sessionID: 'ses_2', directory: '/w2', questions: [] },
    ]
    vi.mocked(getQuestions).mockResolvedValueOnce(qEnvelope(fresh))
    await cards.refresh() // 第二代完成
    expect(cards.questions.value).toEqual(fresh)

    resolveSlow(qEnvelope()) // 第一代晚到 → 丢弃，不覆盖
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.questions.value).toEqual(fresh)
    expect(cards.loading.value).toBe(false)
  })

  it('F2 scope dispose：清 2s 节流 timer，不再发起重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    cards.onEvent({ directory: '/w', type: 'question.asked', properties: {} })
    scope?.stop()
    scope = null
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getQuestions).not.toHaveBeenCalled()
  })

  it('F2 dispose 后晚到响应不写状态', async () => {
    let resolveSlow!: (v: ReturnType<typeof qEnvelope>) => void
    vi.mocked(getQuestions).mockImplementationOnce(
      () => new Promise((resolve) => { resolveSlow = resolve }),
    )
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    scope?.stop()
    scope = null
    resolveSlow(qEnvelope())
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.questions.value).toEqual([])
    expect(cards.loading.value).toBe(true) // 失活后不清（无人消费）
  })

  it('refresh()：可手动全量刷新，成功后清除既有 error；与 SSE 节流共用同一路径', async () => {
    vi.mocked(getQuestions).mockRejectedValueOnce(new Error('first fails'))
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.error.value).toContain('first fails')
    cards.onEvent({ directory: '/w', type: 'question.asked', properties: {} }) // 节流路径
    await vi.advanceTimersByTimeAsync(2_000)
    expect(cards.error.value).toBeNull()
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(getQuestions).toHaveBeenCalledTimes(2) // 冷启动 + 节流 refresh（手动同路径）
  })
})

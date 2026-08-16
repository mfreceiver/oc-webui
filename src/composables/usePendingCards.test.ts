/**
 * usePendingCards 数据流测试：mock @/api/endpoints 双聚合端点 + fake timers。
 * 覆盖：冷启动 allSettled 双拉、一败一成、asked 2s trailing 节流合并
 * （v1/v2 前缀双形态归一）、resolved 乐观移除 + 兜底重拉、未知帧忽略。
 */
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPermissions, getQuestions } from '../api/endpoints'
import type { PermissionEntry, QpControlFrame, QuestionEntry } from '../api/protocol'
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

function qEnvelope(items: QuestionEntry[] = QUESTIONS) {
  return { items, errors: [], authoritativeDirectories: null, discoveryComplete: true }
}

function pEnvelope(items: PermissionEntry[] = PERMISSIONS) {
  return { items, errors: [], authoritativeDirectories: null, discoveryComplete: true }
}

let scope: EffectScope | null = null

function setup(): PendingCardsState {
  scope = effectScope()
  return scope.run(() => usePendingCards())!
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
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(cards.permissions.value).toEqual(PERMISSIONS)
    expect(cards.error.value).toBeNull()
    expect(cards.loading.value).toBe(false)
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

  it('resolved 乐观移除：permission.v2.resolved（properties.requestID）→ 本地立删 + 节流重拉兜底', async () => {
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

  it('resolved（v1 前缀）以 properties.id 移除同 id 条目', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ type: 'permission.resolved', properties: { id: 'p_2' } })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1'])
  })

  it('resolved properties 无可用 id → 不动本地列表，仅调度重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ type: 'permission.resolved', properties: { reply: 'reject' } })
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

  it('refresh()：可手动全量刷新，成功后清除既有 error', async () => {
    vi.mocked(getQuestions).mockRejectedValueOnce(new Error('first fails'))
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.error.value).toContain('first fails')
    await cards.refresh()
    expect(cards.error.value).toBeNull()
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(getQuestions).toHaveBeenCalledTimes(2)
  })
})

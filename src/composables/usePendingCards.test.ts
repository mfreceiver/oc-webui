/**
 * usePendingCards 数据流测试：mock @/api/endpoints 双聚合端点 + fake timers。
 * 覆盖：冷启动 allSettled 双拉、一败一成、asked 帧直投与三级目录降级
 * （v1/v2 前缀双形态归一）、resolved 乐观移除（F6 (directory,id) 二元组 +
 * 冲突/缺失放弃）、F1 partial envelope 保留合并 + directoryErrors 暴露、
 * F2 刷新代次乱序丢弃 + scope dispose 清 timer/失活。
 */
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPermissions, getQuestions } from '../api/endpoints'
import type { PermissionEntry, QpControlFrame, QpDirectoryError, QuestionEntry } from '../api/protocol'
import { clearSidDirectoryCache, recordSidDirectory } from './sidDirectoryCache'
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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let scope: EffectScope | null = null

function setup(): PendingCardsState {
  scope?.stop()
  scope = effectScope()
  return scope.run(() => usePendingCards())!
}

beforeEach(() => {
  vi.useFakeTimers()
  clearSidDirectoryCache()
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
    expect(getQuestions).toHaveBeenCalledWith()
    expect(getPermissions).toHaveBeenCalledWith()
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(cards.permissions.value).toEqual(PERMISSIONS)
    expect(cards.error.value).toBeNull()
    expect(cards.directoryErrors.value).toEqual([])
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

  it('asked 帧 L1 直投：question + permission 插卡且聚合端点零重拉，permission v2→v1 映射正确', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()

    cards.onEvent({
      directory: '/direct',
      type: 'question.v2.asked',
      properties: {
        id: 'q_direct',
        sessionID: 'ses_direct_q',
        questions: [{ question: '继续？', header: '确认', options: [{ label: '是', description: '继续执行' }], multiple: true, custom: false }],
        tool: { messageID: 'msg_q', callID: 'call_q' },
      },
    })
    cards.onEvent({
      directory: '/direct',
      type: 'permission.v2.asked',
      properties: {
        id: 'p_direct',
        sessionID: 'ses_direct_p',
        action: 'file.write',
        resources: ['/tmp/a'],
        save: ['file.write'],
        metadata: { reason: 'test' },
        source: { type: 'tool', messageID: 'msg_p', callID: 'call_p' },
      },
    })

    expect(getQuestions).not.toHaveBeenCalled()
    expect(getPermissions).not.toHaveBeenCalled()
    expect(cards.questions.value.find((card) => card.id === 'q_direct')).toEqual({
      id: 'q_direct',
      sessionID: 'ses_direct_q',
      directory: '/direct',
      questions: [{ question: '继续？', header: '确认', options: [{ label: '是', description: '继续执行' }], multiple: true, custom: false }],
      tool: { messageID: 'msg_q', callID: 'call_q' },
    })
    expect(cards.permissions.value.find((card) => card.id === 'p_direct')).toEqual({
      id: 'p_direct',
      sessionID: 'ses_direct_p',
      directory: '/direct',
      permission: 'file.write',
      patterns: ['/tmp/a'],
      always: ['file.write'],
      metadata: { reason: 'test' },
      tool: { type: 'tool', messageID: 'msg_p', callID: 'call_p' },
    })
  })

  it('在途旧 refresh 的全量 envelope 不覆盖 L1 直投 question', async () => {
    const questionsRequest = deferred<ReturnType<typeof qEnvelope>>()
    const permissionsRequest = deferred<ReturnType<typeof pEnvelope>>()
    vi.mocked(getQuestions).mockReturnValueOnce(questionsRequest.promise)
    vi.mocked(getPermissions).mockReturnValueOnce(permissionsRequest.promise)
    const cards = setup()

    cards.onEvent({
      directory: '/race',
      type: 'question.asked',
      properties: {
        id: 'q_race_full',
        sessionID: 'ses_race_full',
        questions: [{ question: '仍在吗？' }],
      },
    })
    expect(cards.questions.value.some((card) => card.id === 'q_race_full')).toBe(true)

    questionsRequest.resolve(qEnvelope([], null))
    permissionsRequest.resolve(pEnvelope([], null))
    await vi.advanceTimersByTimeAsync(0)

    expect(cards.questions.value.some((card) => card.id === 'q_race_full')).toBe(true)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('在途旧 refresh 的 partial envelope 不覆盖所列目录内直投 permission', async () => {
    const questionsRequest = deferred<ReturnType<typeof qEnvelope>>()
    const permissionsRequest = deferred<ReturnType<typeof pEnvelope>>()
    vi.mocked(getQuestions).mockReturnValueOnce(questionsRequest.promise)
    vi.mocked(getPermissions).mockReturnValueOnce(permissionsRequest.promise)
    const cards = setup()

    cards.onEvent({
      directory: '/race-partial',
      type: 'permission.asked',
      properties: {
        id: 'p_race_partial',
        sessionID: 'ses_race_partial',
        action: 'file.write',
        resources: ['/tmp/race'],
      },
    })
    expect(cards.permissions.value.some((card) => card.id === 'p_race_partial')).toBe(true)

    questionsRequest.resolve(qEnvelope([], ['/race-partial']))
    permissionsRequest.resolve(pEnvelope([], ['/race-partial']))
    await vi.advanceTimersByTimeAsync(0)

    expect(cards.permissions.value.some((card) => card.id === 'p_race_partial')).toBe(true)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('asked L2：帧无 directory 但 sidDirectoryCache 命中时直投且零重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()
    recordSidDirectory('ses_l2', '/cached')

    cards.onEvent({ type: 'permission.asked', properties: { id: 'p_l2', sessionID: 'ses_l2', action: 'bash', resources: [] } })
    expect(cards.permissions.value.find((card) => card.id === 'p_l2')).toEqual({
      id: 'p_l2', sessionID: 'ses_l2', directory: '/cached', permission: 'bash', patterns: [], always: [], metadata: {},
    })
    expect(getQuestions).not.toHaveBeenCalled()
    expect(getPermissions).not.toHaveBeenCalled()
  })

  it('asked L3：无 directory 且缓存未命中时不插卡并只调度一次权威刷新', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()

    cards.onEvent({ type: 'permission.asked', properties: { id: 'p_l3', sessionID: 'ses_l3', action: 'bash', resources: [] } })
    expect(cards.permissions.value.some((p) => p.id === 'p_l3')).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('asked 低于最小集：permission 缺 action/resources 时不插卡并走权威刷新', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()

    cards.onEvent({ directory: '/direct', type: 'permission.asked', properties: { id: 'p_low', sessionID: 'ses_low' } })
    expect(cards.permissions.value.some((p) => p.id === 'p_low')).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('asked 达最小集但不完整：question 缺 options、permission 缺可选字段仍插卡并填占位', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()

    cards.onEvent({ directory: '/partial', type: 'question.asked', properties: { id: 'q_partial', sessionID: 'ses_partial', questions: [{ question: '输入？' }] } })
    cards.onEvent({ directory: '/partial', type: 'permission.asked', properties: { id: 'p_partial', sessionID: 'ses_partial', action: 'bash', resources: [] } })
    expect(cards.questions.value.find((card) => card.id === 'q_partial')).toMatchObject({ directory: '/partial', questions: [{ question: '输入？', options: [] }] })
    expect(cards.permissions.value.find((card) => card.id === 'p_partial')).toMatchObject({ directory: '/partial', permission: 'bash', patterns: [], always: [], metadata: {} })
    expect(getQuestions).not.toHaveBeenCalled()
    expect(getPermissions).not.toHaveBeenCalled()
  })

  it('重复 asked 帧幂等：同一 (directory,id) 覆盖更新而不重复插卡', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ directory: '/w', type: 'permission.asked', properties: { id: 'p_same', sessionID: 'ses_same', action: 'bash', resources: ['/a'] } })
    cards.onEvent({ directory: '/w', type: 'permission.asked', properties: { id: 'p_same', sessionID: 'ses_same', action: 'file.write', resources: ['/b'] } })
    expect(cards.permissions.value.filter((p) => p.directory === '/w' && p.id === 'p_same')).toEqual([
      { id: 'p_same', sessionID: 'ses_same', directory: '/w', permission: 'file.write', patterns: ['/b'], always: [], metadata: {} },
    ])
  })

  it('refresh 失败不删除已有卡片（F8 对账语义）', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockRejectedValueOnce(new Error('authoritative down'))
    await cards.refresh()
    expect(cards.questions.value).toEqual(QUESTIONS)
    expect(cards.error.value).toContain('authoritative down')
  })

  it('权威 refresh 落地回填 sidDirectoryCache，后续无 directory asked 走 L2', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ type: 'question.asked', properties: { id: 'q_cached', sessionID: 'ses_1', questions: [{ question: '更新？' }] } })
    expect(cards.questions.value.find((q) => q.id === 'q_cached')?.directory).toBe('/w')
    expect(getQuestions).not.toHaveBeenCalled()
    expect(getPermissions).not.toHaveBeenCalled()
  })

  it('asked .v2 归一仍可直投；无关帧不调度重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    cards.onEvent({ directory: '/w', type: 'question.v2.asked', properties: { id: 'q_v2', sessionID: 'ses_v2', questions: [{ question: 'x' }] } })
    cards.onEvent({ type: 'session.digest', properties: { sessionID: 's' } })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(cards.questions.value.some((q) => q.id === 'q_v2')).toBe(true)
    expect(getQuestions).not.toHaveBeenCalled()
  })

  it('asked 低于最小集的 question（缺 questions/question）不插卡并调度刷新', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ directory: '/w', type: 'question.asked', properties: { id: 'q_low', sessionID: 'ses_low', questions: [] } })
    expect(cards.questions.value.some((q) => q.id === 'q_low')).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
  })

  it('asked 多帧固定 trailing 仅为降级刷新合并一次', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ type: 'permission.asked', properties: { id: 'p_1', sessionID: 'ses_1' } })
    cards.onEvent({ type: 'question.asked', properties: { id: 'q_1', sessionID: 'ses_1', questions: [] } })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('replied 乐观移除（F6 二元组）：permission.v2.replied(directory=/w, requestID=p_1) → 立删 + 节流重拉兜底', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.permissions.value).toHaveLength(2)

    vi.mocked(getPermissions).mockClear()
    const frame: QpControlFrame = {
      directory: '/w',
      type: 'permission.v2.replied',
      properties: { sessionID: 'ses_1', requestID: 'p_1', reply: 'once' },
    }
    cards.onEvent(frame)
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2']) // 立即移除，不等重拉
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1) // 兜底重拉已发生
  })

  // CQ-002：幽灵帧名（v3 遗留臆造名 permission.resolved/.v2.resolved——wire
  // 结构性不发布）反向用例：既不删卡也不触发重拉（修复前曾以幽灵名误测通过）。
  it('幽灵帧名 permission.resolved/.v2.resolved → 不删卡且不触发重拉（双断言）', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.permissions.value).toHaveLength(2)

    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ directory: '/w', type: 'permission.resolved', properties: { requestID: 'p_1' } })
    cards.onEvent({ directory: '/other', type: 'permission.v2.resolved', properties: { id: 'p_2' } })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1', 'p_2']) // 不删卡
    await vi.advanceTimersByTimeAsync(3_000)
    expect(getPermissions).not.toHaveBeenCalled() // 不触发重拉（非 RESOLVE_TYPES 帧，零副作用）
  })

  it('replied（v1 前缀）以 properties.id + directory 二元组移除', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ directory: '/other', type: 'permission.replied', properties: { id: 'p_2' } })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1'])
  })

  it('F6 多 id 字段同值（requestID==id）→ 一致，正常移除', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({
      directory: '/w',
      type: 'permission.replied',
      properties: { requestID: 'p_1', id: 'p_1' },
    })
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2'])
  })

  it('F6 跨目录同 id 不误删：directory=/w + id=p_2（p_2 在 /other）→ 保留，仅重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getPermissions).mockClear()
    cards.onEvent({ directory: '/w', type: 'permission.replied', properties: { id: 'p_2' } })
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
      type: 'permission.replied',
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
    cards.onEvent({ type: 'permission.replied', properties: { id: 'p_1' } })
    expect(cards.permissions.value).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('replied properties 无可用 id → 不动本地列表，仅调度重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({ directory: '/w', type: 'permission.replied', properties: { reply: 'reject' } })
    expect(cards.permissions.value).toHaveLength(2)
    vi.mocked(getPermissions).mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })

  it('question.replied 乐观移除：跨终端处置后立删卡片 + 节流重拉兜底', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.questions.value.map((q) => q.id)).toEqual(['q_1'])

    vi.mocked(getQuestions).mockClear()
    cards.onEvent({
      directory: '/w',
      type: 'question.replied',
      properties: { sessionID: 'ses_1', requestID: 'q_1', reply: '是' },
    })
    expect(cards.questions.value).toHaveLength(0) // 立即移除，不等重拉
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1) // 兜底重拉已发生
  })

  it('question.v2.rejected 乐观移除（v2 归一）', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    cards.onEvent({
      directory: '/w',
      type: 'question.v2.rejected',
      properties: { sessionID: 'ses_1', requestID: 'q_1' },
    })
    expect(cards.questions.value).toHaveLength(0)
  })

  it('question.replied 跨目录同 id 不误删：仅重拉兜底', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    cards.onEvent({
      directory: '/other',
      type: 'question.replied',
      properties: { requestID: 'q_1' },
    })
    expect(cards.questions.value.map((q) => q.id)).toEqual(['q_1'])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1)
  })

  it('question.replied 无 id / 缺 directory → 不动本地列表，仅重拉', async () => {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(getQuestions).mockClear()
    cards.onEvent({ type: 'question.replied', properties: { requestID: 'q_1' } })
    cards.onEvent({ directory: '/w', type: 'question.rejected', properties: { sessionID: 'ses_1' } })
    expect(cards.questions.value).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getQuestions).toHaveBeenCalledTimes(1) // 两帧合并一次 trailing 重拉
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

  it('R2 复审：在途旧 refresh 的 envelope 含同键旧版本时，直投新内容仍以直投为准', async () => {
    const questionsRequest = deferred<ReturnType<typeof qEnvelope>>()
    const permissionsRequest = deferred<ReturnType<typeof pEnvelope>>()
    vi.mocked(getQuestions).mockReturnValueOnce(questionsRequest.promise)
    vi.mocked(getPermissions).mockReturnValueOnce(permissionsRequest.promise)
    const cards = setup()

    cards.onEvent({
      directory: '/race',
      type: 'question.asked',
      properties: {
        id: 'q_same_key',
        sessionID: 'ses_same_key',
        questions: [{ question: '直投新内容', options: [] }],
      },
    })
    // 服务端快照早于直投：envelope 携带同 (directory,id) 的旧 questions 内容
    const staleCard: QuestionEntry = {
      id: 'q_same_key',
      sessionID: 'ses_same_key',
      directory: '/race',
      questions: [{ question: 'envelope 旧内容', options: [] }],
    }
    questionsRequest.resolve(qEnvelope([staleCard], null))
    permissionsRequest.resolve(pEnvelope([], null))
    await vi.advanceTimersByTimeAsync(0)

    const hit = cards.questions.value.find((c) => c.id === 'q_same_key')
    expect(hit).toBeDefined()
    expect(hit?.questions[0]?.question).toBe('直投新内容')
    expect(getQuestions).toHaveBeenCalledTimes(1)
  })

  it('R2 复审：replied 乐观移除后，在途旧 envelope 不得复活同键 permission', async () => {
    const questionsRequest = deferred<ReturnType<typeof qEnvelope>>()
    const permissionsRequest = deferred<ReturnType<typeof pEnvelope>>()
    vi.mocked(getQuestions).mockReturnValueOnce(questionsRequest.promise)
    vi.mocked(getPermissions).mockReturnValueOnce(permissionsRequest.promise)
    const cards = setup()

    cards.onEvent({
      directory: '/race',
      type: 'permission.replied',
      properties: { requestID: 'p_res' },
    })
    expect(cards.permissions.value.some((c) => c.id === 'p_res' && c.directory === '/race')).toBe(false)

    // 在途旧 envelope 仍携带该卡（服务端快照早于 resolved）
    const stalePerm: PermissionEntry = {
      id: 'p_res',
      sessionID: 'ses_res',
      directory: '/race',
      permission: 'bash',
      patterns: [],
      metadata: {},
      always: [],
    }
    questionsRequest.resolve(qEnvelope([], null))
    permissionsRequest.resolve(pEnvelope([stalePerm], null))
    await vi.advanceTimersByTimeAsync(0)

    expect(cards.permissions.value.some((c) => c.id === 'p_res' && c.directory === '/race')).toBe(false)
    expect(getPermissions).toHaveBeenCalledTimes(1)
  })
})

describe('usePendingCards F-019（V3-030：authoritativeDirectories=null 三条件自查）', () => {
  const newW: PermissionEntry = {
    id: 'p_3', sessionID: 'ses_3', directory: '/w', permission: 'edit', patterns: [], metadata: {}, always: [],
  }

  async function boot() {
    const cards = setup()
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_1', 'p_2'])
    return cards
  }

  it('条件① truncated===true → null 不作全量：items 目录集外旧卡保留', async () => {
    const cards = await boot()
    vi.mocked(getPermissions).mockResolvedValueOnce({
      items: [newW],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
      truncated: true,
    })
    await cards.refresh()
    // /other 的 p_2 保留（若盲信 null 全量替换则会只剩 p_3）
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2', 'p_3'])
  })

  it('条件② errors 非空 → null 不作全量：失败目录外旧卡保留', async () => {
    const cards = await boot()
    vi.mocked(getPermissions).mockResolvedValueOnce({
      items: [newW],
      errors: [{ directory: '/x', code: 'dir_offline' }],
      authoritativeDirectories: null,
      discoveryComplete: true,
    })
    await cards.refresh()
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2', 'p_3'])
    expect(cards.directoryErrors.value).toEqual([{ directory: '/x', code: 'dir_offline' }])
  })

  it('条件③ discoveryComplete===false → null 不作全量：items 目录集外旧卡保留', async () => {
    const cards = await boot()
    vi.mocked(getPermissions).mockResolvedValueOnce({
      items: [newW],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: false,
    })
    await cards.refresh()
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_2', 'p_3'])
  })

  it('三条件皆不命中（truncated 缺省/明确 false）→ null 全量替换语义不变（回归锚定）', async () => {
    const cards = await boot()
    vi.mocked(getPermissions).mockResolvedValueOnce({
      items: [newW],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
      truncated: false,
    })
    await cards.refresh()
    expect(cards.permissions.value.map((p) => p.id)).toEqual(['p_3'])
  })
})

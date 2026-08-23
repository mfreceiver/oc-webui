/**
 * usePendingCards（docs/archive/mvp-plan.md §8 M2 q/p 卡片数据层）：
 * 冷启动并行拉取两聚合端点（Promise.allSettled——一个失败不拖另一个）；
 * onEvent 消费 /slimapi/events 控制流 IMMEDIATE 帧（hub_types.py:71-76 六帧名
 * verbatim 直推 `{directory, type, properties}`）：
 * - question.asked / question.v2.asked / permission.asked / permission.v2.asked
 *   → 规范化后直投卡片；目录未知或载荷低于最小集时才走 2s trailing 权威重拉；
 * - permission.replied / permission.v2.replied → 乐观移除本地对应卡片
 *   （F6：按 (directory, canonicalId) 二元组匹配；frame.directory 缺失、无 id
 *   或 requestID/id/permissionID 多字段同现且值冲突 → 放弃乐观删除，仅安排
 *   重拉兜底）+ 节流重拉；
 * - question.replied / question.rejected（含 .v2）→ 同款乐观移除 questions
 *   卡片（R-4：slimapi hub IMMEDIATE 已扩充，跨终端处置即时广播）。
 * `.v2` 中段前缀归一：'question.v2.asked' → 'question.asked'（按 '.' 分段剔除
 * 'v2' 再连接）。帧 directory 未知目录也照常重拉（聚合端点自发现）。
 *
 * F1 partial envelope：authoritativeDirectories === null 才允许全量替换；
 * 数组（partial）→ 只移除+替换所列目录的卡片，其它目录旧卡片保留；
 * envelope.errors（per-dir isolated 失败）暴露为 directoryErrors ref，不吞。
 * F8（rev-sgpt M2 终审）per-lane 错误缓存：questions/permissions 两 lane 的
 * isolated 错误分别保存——某 lane 本轮 rejected 时该 lane 旧 directoryErrors
 * 原样保留（不因另一 lane 成功而清空），fulfilled 才用本轮 envelope.errors
 * 替换该 lane；对外 ref 始终为两 lane 拼接（questions → permissions 稳定序）。
 * F2 刷新代次：refresh() 自增 seq，响应提交前校验仍是最新代次才写状态/清
 * loading（旧代次丢弃）；onScopeDispose 清 timer + 失活（晚到响应不写状态）；
 * 手动刷新与 SSE 节流刷新共用同一 refresh 路径（天然合并）。
 */
import { onScopeDispose, ref, type Ref } from 'vue'
import { getPermissions, getQuestions } from '../api/endpoints'
import { lookupSidDirectory, recordSidDirectory } from './sidDirectoryCache'
import type {
  PermissionEntry,
  PermissionAskedProperties,
  QpControlFrame,
  QpDirectoryError,
  QpEnvelope,
  QuestionEntry,
  QuestionAskedProperties,
} from '../api/protocol'

/**
 * asked 事件（归一化后）与 resolved 事件。
 * R-4（hub_types.py IMMEDIATE 扩充）：question.replied/rejected 也即时广播——
 * 跨终端处置 question 后本端立删卡片，不待 digest。
 */
const ASKED_TYPES: ReadonlySet<string> = new Set([
  'question.asked',
  'permission.asked',
])
/** replied/rejected 帧（归一化后）；lane 由帧名前缀判定。
 * CQ-002：真实 wire 帧名为 permission.replied（4.5.0 F-001 事实锚）——
 * 此前集合内为幽灵名 permission.resolved（wire 不存在，永不命中）。 */
const RESOLVE_TYPES: ReadonlySet<string> = new Set([
  'permission.replied',
  'question.replied',
  'question.rejected',
])

/** resolved 帧 properties 里可能携带卡片 id 的字段（v2 Replied {sessionID, requestID, reply}；防御双读）。 */
const ID_KEYS: readonly string[] = ['requestID', 'id', 'permissionID']

/** 2s trailing 节流窗口（多帧合并为一次重拉）。 */
const REFRESH_THROTTLE_MS = 2_000

type MutationLane = 'questions' | 'permissions'
type PendingMutation = {
  sequence: number
  lane: MutationLane
  card: QuestionEntry | PermissionEntry
}
type PendingRemoval = {
  sequence: number
  lane: MutationLane
}

export interface PendingCardsState {
  questions: Ref<QuestionEntry[]>
  permissions: Ref<PermissionEntry[]>
  loading: Ref<boolean>
  /** 整体（非 isolated）失败描述；null = 无错。 */
  error: Ref<string | null>
  /** F1：per-directory isolated 失败（envelope.errors），供 UI 展示。 */
  directoryErrors: Ref<QpDirectoryError[]>
  refresh: () => Promise<void>
  onEvent: (frame: QpControlFrame) => void
}

export function usePendingCards(): PendingCardsState {
  const questions = ref<QuestionEntry[]>([])
  const permissions = ref<PermissionEntry[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const directoryErrors = ref<QpDirectoryError[]>([])

  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  /** F2 刷新代次：仅最新代次响应可写状态。 */
  let seq = 0
  /** 直投变更代次：保护 refresh 发起后、响应落地前新增的本地卡片。 */
  let mutationSeq = 0
  /** 仅保留尚未被一次 refresh 落地处理的直投变更，避免无界增长。 */
  const pendingMutations = new Map<string, PendingMutation>()
  /** R2 复审：resolved 乐观移除登记（同键直投被清后，在途旧 envelope 不得复活它）。 */
  const pendingRemovals = new Map<string, PendingRemoval>()
  /** scope 失活标记（dispose 后晚到响应不再写状态）。 */
  let disposed = false
  /** F8：per-lane isolated 错误缓存（rejected 侧本轮保留旧值）。 */
  let qDirErrors: QpDirectoryError[] = []
  let pDirErrors: QpDirectoryError[] = []

  /**
   * F-019（V3-030）三条件自查：authoritativeDirectories===null（全量权威）
   * 不可盲信——任一命中即退化为 partial 合并：
   * ① envelope.truncated === true（响应截断标记，开放键）；
   * ② envelope.errors 非空（存在 per-dir isolated 失败——全量替换会抹掉
   *    失败目录的旧卡片，与「失败目录状态未知」矛盾）；
   * ③ envelope.discoveryComplete === false（目录发现未完成，items 尚不完整）。
   * 退化语义 = 以 items 实际目录集为 partial 集，集合外旧卡片保留。
   */
  function authoritativeDirectorySet<T extends { directory: string }>(
    envelope: QpEnvelope<T>,
  ): string[] | null {
    const declared = envelope.authoritativeDirectories
    if (declared !== null) return declared
    if (
      envelope['truncated'] === true ||
      envelope.errors.length > 0 ||
      envelope.discoveryComplete === false
    ) {
      return [...new Set(envelope.items.map((item) => item.directory))]
    }
    return null
  }

  /**
   * F1 partial 应用：null（且 F-019 三条件自查通过）→ 全量替换；
   * 数组/自查退化 → 仅所列目录移除+替换，其它目录旧卡片保留。
   */
  function applyEnvelope<T extends { directory: string }>(
    current: T[],
    envelope: QpEnvelope<T>,
  ): T[] {
    const authDirs = authoritativeDirectorySet(envelope)
    if (authDirs === null) return envelope.items
    const dirs = new Set(authDirs)
    const kept = current.filter((card) => !dirs.has(card.directory))
    return [...kept, ...envelope.items]
  }

  function cardKey(card: { directory: string; id: string }): string {
    return `${card.directory}\u0000${card.id}`
  }

  function applyEnvelopeWithOverlay<T extends { directory: string; id: string }>(
    current: T[],
    envelope: QpEnvelope<T>,
    lane: MutationLane,
    mutationSeqAtStart: number,
  ): T[] {
    const next = applyEnvelope(current, envelope)
    const authoritativeDirectories =
      envelope.authoritativeDirectories === null
        ? null
        : new Set(envelope.authoritativeDirectories)

    // R2 复审修复：refresh 发起后的直投变更按 (directory,id) upsert 覆盖——
    // envelope 含同键旧版本（服务端快照早于直投）时同样以本地直投内容为准，
    // 而非仅补缺失项。
    const upserts = new Map<string, T>()
    for (const mutation of pendingMutations.values()) {
      if (mutation.lane !== lane || mutation.sequence <= mutationSeqAtStart) continue
      const card = mutation.card as unknown as T
      if (authoritativeDirectories !== null && !authoritativeDirectories.has(card.directory)) {
        continue
      }
      upserts.set(cardKey(card), card)
    }
    // R2 复审修复：resolved 乐观移除登记——同键条目不被在途旧 envelope 复活；
    // 若同键存在**更晚**的直投（re-asked），以后发的直投为准，移除作废。
    const removedKeys = new Set<string>()
    for (const [key, removal] of pendingRemovals) {
      if (removal.lane !== lane || removal.sequence <= mutationSeqAtStart) continue
      const later = pendingMutations.get(key)
      if (later !== undefined && later.sequence > removal.sequence) continue
      upserts.delete(key)
      removedKeys.add(key)
    }
    if (upserts.size === 0 && removedKeys.size === 0) return next
    return next
      .filter((card) => {
        const key = cardKey(card)
        return !removedKeys.has(key) && !upserts.has(key)
      })
      .concat([...upserts.values()])
  }

  function rememberDirectories<T extends { sessionID: string; directory: string }>(
    items: T[],
  ): void {
    for (const item of items) recordSidDirectory(item.sessionID, item.directory)
  }

  async function refresh(): Promise<void> {
    const mySeq = ++seq
    const mutationSeqAtStart = mutationSeq
    loading.value = true
    const [q, p] = await Promise.allSettled([getQuestions(), getPermissions()])
    if (disposed || mySeq !== seq) return // 旧代次/已销毁 → 丢弃
    if (q.status === 'fulfilled') {
      rememberDirectories(q.value.items)
      questions.value = applyEnvelopeWithOverlay(
        questions.value,
        q.value,
        'questions',
        mutationSeqAtStart,
      )
    }
    if (p.status === 'fulfilled') {
      rememberDirectories(p.value.items)
      permissions.value = applyEnvelopeWithOverlay(
        permissions.value,
        p.value,
        'permissions',
        mutationSeqAtStart,
      )
    }
    // F8：per-dir isolated 失败 per-lane 维护——fulfilled 用本轮 envelope.errors
    // 替换该 lane；rejected 保留该 lane 旧值（另一 lane 的成败互不影响）。
    if (q.status === 'fulfilled') qDirErrors = [...q.value.errors]
    if (p.status === 'fulfilled') pDirErrors = [...p.value.errors]
    directoryErrors.value = [...qDirErrors, ...pDirErrors]
    const failures: string[] = []
    if (q.status === 'rejected') failures.push(describe(q.reason, 'questions'))
    if (p.status === 'rejected') failures.push(describe(p.reason, 'permissions'))
    error.value = failures.length === 0 ? null : failures.join('；')
    loading.value = false
    pendingMutations.clear()
    pendingRemovals.clear()
  }

  function describe(reason: unknown, what: string): string {
    return reason instanceof Error ? `${what}：${reason.message}` : `${what}：拉取失败`
  }

  /** 2s trailing 节流：窗口内首个帧调度，后续帧合并（不清零重置——固定 trailing）。 */
  function scheduleRefresh(): void {
    if (refreshTimer !== null) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refresh()
    }, REFRESH_THROTTLE_MS)
  }

  /**
   * F6 解析 resolved 帧 id：收集出现的非空字符串 id 字段值；无任何字段 →
   * undefined（放弃）；多字段值冲突 → null（放弃，改为重拉兜底）；
   * 唯一值（多字段同值也算一致）→ 该值。
   */
  function resolveFrameId(props: Record<string, unknown>): string | null | undefined {
    const seen = new Set<string>()
    let any = false
    for (const key of ID_KEYS) {
      const v = props[key]
      if (typeof v === 'string' && v !== '') {
        seen.add(v)
        any = true
      }
    }
    if (!any) return undefined
    if (seen.size > 1) return null
    return seen.values().next().value as string
  }

  function asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  }

  function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value !== '' ? value : null
  }

  function normalizeQuestion(
    props: QuestionAskedProperties,
  ): Pick<QuestionEntry, 'id' | 'sessionID' | 'questions' | 'tool'> | null {
    const id = nonEmptyString(props.id)
    const sessionID = nonEmptyString(props.sessionID)
    if (id === null || sessionID === null || !Array.isArray(props.questions)) return null

    const questions = props.questions.flatMap((raw) => {
      const question = nonEmptyString(raw?.question)
      if (question === null) return []
      const info: QuestionEntry['questions'][number] = { question, options: [] }
      if (typeof raw.header === 'string') info.header = raw.header
      if (typeof raw.multiple === 'boolean') info.multiple = raw.multiple
      if (typeof raw.custom === 'boolean') info.custom = raw.custom
      if (Array.isArray(raw.options)) {
        info.options = raw.options.flatMap((option) => {
          const label = nonEmptyString(option?.label)
          if (label === null) return []
          return [
            {
              ...option,
              label,
              ...(typeof option.description === 'string'
                ? { description: option.description }
                : {}),
            },
          ]
        })
      }
      return [info]
    })
    if (questions.length === 0) return null

    const tool = asRecord(props.tool)
    return {
      id,
      sessionID,
      questions,
      ...(tool === null ? {} : { tool }),
    }
  }

  function normalizePermission(
    props: PermissionAskedProperties,
  ): Pick<PermissionEntry, 'id' | 'sessionID' | 'permission' | 'patterns' | 'metadata' | 'always' | 'tool'> | null {
    const id = nonEmptyString(props.id)
    const sessionID = nonEmptyString(props.sessionID)
    const permission = nonEmptyString(props.action)
    if (id === null || sessionID === null || permission === null || !Array.isArray(props.resources)) {
      return null
    }
    if (!props.resources.every((resource) => typeof resource === 'string')) return null
    const always = Array.isArray(props.save) && props.save.every((v) => typeof v === 'string')
      ? props.save
      : []
    const metadata = asRecord(props.metadata) ?? {}
    const tool = asRecord(props.source)
    return {
      id,
      sessionID,
      permission,
      patterns: [...props.resources],
      metadata,
      always: [...always],
      ...(tool === null ? {} : { tool }),
    }
  }

  function upsert<T extends { id: string; directory: string }>(items: T[], item: T): T[] {
    const index = items.findIndex((current) => current.id === item.id && current.directory === item.directory)
    if (index < 0) return [...items, item]
    const next = [...items]
    next[index] = item
    return next
  }

  function consumeAsked(normalized: string, frame: QpControlFrame): void {
    const props = asRecord(frame.properties)
    if (props === null) {
      scheduleRefresh()
      return
    }
    const candidate = normalized === 'question.asked'
      ? normalizeQuestion(props as QuestionAskedProperties)
      : normalizePermission(props as PermissionAskedProperties)
    if (candidate === null) {
      scheduleRefresh()
      return
    }
    const l1 = typeof frame.directory === 'string' && frame.directory !== '' ? frame.directory : null
    const directory = l1 ?? lookupSidDirectory(candidate.sessionID)
    if (directory === null) {
      scheduleRefresh()
      return
    }
    if (l1 !== null) recordSidDirectory(candidate.sessionID, l1)
    const entry = { ...candidate, directory }
    mutationSeq++
    if (normalized === 'question.asked') {
      const card = entry as QuestionEntry
      questions.value = upsert(questions.value, card)
      pendingMutations.set(cardKey(card), { sequence: mutationSeq, lane: 'questions', card })
    } else {
      const card = entry as PermissionEntry
      permissions.value = upsert(permissions.value, card)
      pendingMutations.set(cardKey(card), { sequence: mutationSeq, lane: 'permissions', card })
    }
  }

  /** SSE 控制流帧入口（IMMEDIATE 集合 6 帧；未知/其它帧安全忽略）。 */
  function onEvent(frame: QpControlFrame): void {
    const type = typeof frame?.type === 'string' ? frame.type : ''
    const normalized = type
      .split('.')
      .filter((seg) => seg !== 'v2')
      .join('.')
    if (RESOLVE_TYPES.has(normalized)) {
      const props = frame.properties
      const dir = frame?.directory
      const pid =
        typeof props === 'object' && props !== null && !Array.isArray(props)
          ? resolveFrameId(props as Record<string, unknown>)
          : undefined
      // lane 按帧名前缀判定：permission.* → permissions，question.* → questions。
      const lane: MutationLane = normalized.startsWith('question.') ? 'questions' : 'permissions'
      // F6：(directory, canonicalId) 二元组匹配；directory 缺失 / id 冲突或缺失 → 不动本地状态
      if (typeof dir === 'string' && dir !== '' && typeof pid === 'string') {
        const key = cardKey({ directory: dir, id: pid })
        mutationSeq++
        pendingMutations.delete(key)
        // R2 复审修复：乐观移除登记——在途旧 envelope 携带同键旧卡时不得复活。
        pendingRemovals.set(key, { sequence: mutationSeq, lane })
        if (lane === 'questions') {
          questions.value = questions.value.filter(
            (c) => !(c.directory === dir && c.id === pid),
          )
        } else {
          permissions.value = permissions.value.filter(
            (c) => !(c.directory === dir && c.id === pid),
          )
        }
      }
      scheduleRefresh()
      return
    }
    if (ASKED_TYPES.has(normalized)) {
      consumeAsked(normalized, frame)
    }
  }

  onScopeDispose(() => {
    disposed = true
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
  })

  void refresh() // 创建即拉取
  return { questions, permissions, loading, error, directoryErrors, refresh, onEvent }
}

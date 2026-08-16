/**
 * usePendingCards（mvp-plan §8 M2 q/p 卡片数据层）：
 * 冷启动并行拉取两聚合端点（Promise.allSettled——一个失败不拖另一个）；
 * onEvent 消费 /slimapi/events 控制流 IMMEDIATE 帧（hub_types.py:71-76 六帧名
 * verbatim 直推 `{directory, type, properties}`）：
 * - question.asked / question.v2.asked / permission.asked / permission.v2.asked
 *   → 2s trailing 节流重拉（多帧合并为一个 refresh）；
 * - permission.resolved / permission.v2.resolved → 乐观移除本地对应 id
 *   （properties.requestID ?? id，resolved/replied 事件 id 字段名按 v2 Replied
 *   schema {sessionID, requestID, reply} 防御双读）+ 节流重拉兜底；
 * - question 无 resolved IMMEDIATE 帧（终态 question.replied/rejected 走
 *   digest 路径）——移除依赖应答后/重拉兜底。
 * `.v2` 中段前缀归一：'question.v2.asked' → 'question.asked'（按 '.' 分段剔除
 * 'v2' 再连接）。帧 directory 未知目录也照常重拉（聚合端点自发现）。
 */
import { ref, type Ref } from 'vue'
import { getPermissions, getQuestions } from '../api/endpoints'
import type { PermissionEntry, QpControlFrame, QuestionEntry } from '../api/protocol'

/** asked → 节流重拉；resolved → 乐观移除 + 节流重拉；其余忽略。 */
const REFRESH_TYPES: ReadonlySet<string> = new Set([
  'question.asked',
  'permission.asked',
])
const RESOLVE_TYPES: ReadonlySet<string> = new Set(['permission.resolved'])

/** 2s trailing 节流窗口（多帧合并为一次重拉）。 */
const REFRESH_THROTTLE_MS = 2_000

export interface PendingCardsState {
  questions: Ref<QuestionEntry[]>
  permissions: Ref<PermissionEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  refresh: () => Promise<void>
  onEvent: (frame: QpControlFrame) => void
}

export function usePendingCards(): PendingCardsState {
  const questions = ref<QuestionEntry[]>([])
  const permissions = ref<PermissionEntry[]>([])
  const loading = ref(false)
  /** 非致命错误描述（另一端点成功时仍保留数据；null = 无错）。 */
  const error = ref<string | null>(null)

  let refreshTimer: ReturnType<typeof setTimeout> | null = null

  async function refresh(): Promise<void> {
    loading.value = true
    const [q, p] = await Promise.allSettled([getQuestions(), getPermissions()])
    if (q.status === 'fulfilled') {
      questions.value = q.value.items
    }
    if (p.status === 'fulfilled') {
      permissions.value = p.value.items
    }
    const failures: string[] = []
    if (q.status === 'rejected') failures.push(describe(q.reason, 'questions'))
    if (p.status === 'rejected') failures.push(describe(p.reason, 'permissions'))
    error.value = failures.length === 0 ? null : failures.join('；')
    loading.value = false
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

  /** SSE 控制流帧入口（IMMEDIATE 集合 6 帧；未知/其它帧安全忽略）。 */
  function onEvent(frame: QpControlFrame): void {
    const type = typeof frame?.type === 'string' ? frame.type : ''
    const normalized = type
      .split('.')
      .filter((seg) => seg !== 'v2')
      .join('.')
    if (RESOLVE_TYPES.has(normalized)) {
      const props = frame.properties
      const pid =
        typeof props === 'object' && props !== null
          ? readId(props as Record<string, unknown>)
          : undefined
      if (pid !== undefined) {
        permissions.value = permissions.value.filter((c) => c.id !== pid)
      }
      scheduleRefresh()
      return
    }
    if (REFRESH_TYPES.has(normalized)) {
      scheduleRefresh()
    }
  }

  function readId(props: Record<string, unknown>): string | undefined {
    for (const key of ['requestID', 'id', 'permissionID']) {
      const v = props[key]
      if (typeof v === 'string' && v !== '') return v
    }
    return undefined
  }

  void refresh() // 创建即拉取
  return { questions, permissions, loading, error, refresh, onEvent }
}

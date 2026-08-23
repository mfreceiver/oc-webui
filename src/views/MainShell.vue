<script setup lang="ts">
// MainShell（redesign §6.P0）：三栏外壳 + 启动编排。
//
// 启动链（loading/error/ready phases）与 SSE 帧派发逻辑自 HomeView.vue 原样迁移，
// 行为等价：
//   mode-detect：detectApiMode()（裸 GET /slimapi/versions，v4-only 协商）
//     ├─ 失败（网络错/畸形/无 wire=4）→ mode-failed：「无法判定服务模式」+ 重试，零下游请求
//     └─ wire=4（available 含 4 且 capabilities["4"].globalSessions===true）
//          → checking（getHealth() + checkVersionGate(h)；零下游）
//          ├─ 门闩 fail → gate-failed：原因展示，「重新检测」从 mode-detect 重来
//          └─ pass → probing（probeEndpoints() 5 GET，恒 ?v=4）
//               ├─ 含 fail（404+thin_route_not_found）→ probe-failed：不挂 SSE
//               └─ ok / 含 warn → ready：此刻才建 SSE 连接 + 会话列表
//
// ready 态 ReadyShell（内联 defineComponent + h()——useControlSse /
// useRecentSessions 等须在组件 setup 生命周期内创建且受 ready v-if 门控，卸载即
// 断连清理）承载三栏外壳：左栏 LeftPane（P1）+ 中栏（MessageView / 占位）+
// 右栏占位（P3 填充）。selected / msgView 收进 ReadyShell 内部——SSE digest /
// resync 由 handleSseFrame 直接投递给选中会话的 MessageView（等价 HomeView 的
// @digest/@resync 上抛再下投）。
//
// 断点（B2 合并）：desktop ≥768 / one <768；one 档双侧抽屉（遮罩
// var(--scrim)，200ms ease-out）。
import { computed, defineComponent, h, onMounted, onScopeDispose, onUnmounted, reactive, ref, watch, nextTick } from 'vue'
import { ApiError } from '../api/client'
import { errorCopy } from '../api/errorCopy'
import { checkVersionGate, getHealth, probeEndpoints, versionGateFromApiError } from '../api/health'
import type { HealthResponse, ProbeOutcome, VersionGateResult } from '../api/health'
import {
  abortSession,
  archiveSession,
  createSession,
  deleteSession,
  detectApiMode,
  getSessionSkeleton,
  permissionReply,
  questionReject,
  questionReply,
  renameSession,
} from '../api/endpoints'
import { SSE_EVENTS } from '../api/protocol'
import type {
  DigestPayload,
  ProviderErrorShape,
  PermissionEntry,
  PermissionReplyValue,
  QpControlFrame,
  QuestionEntry,
  SessionSkeleton,
} from '../api/protocol'
import { useBreakpoint } from '../composables/useBreakpoint'
import { clampPaneWidth, loadPaneWant, savePaneWant, usePaneSpace } from '../composables/usePaneState'
import {
  C_CAP,
  C_COMFORT,
  C_FLOOR,
  CHAT_MEASURE,
  DRAG_STEP,
  DRAWER_LEFT,
  DRAWER_LEFT_VW,
  DRAWER_RIGHT,
  DRAWER_RIGHT_VW,
  L_DRAG_MAX,
  L_MAX,
  L_MIN,
  R_DRAG_MAX,
  R_MAX,
  R_MIN,
  SHELL_MAX_WIDTH,
} from '../composables/shellConstants'
import { toggleDrawer } from '../composables/useDrawerState'
import { usePendingCards } from '../composables/usePendingCards'
import { useProjectFavorites } from '../composables/useProjectFavorites'
import { epochBump } from '../api/etagCache'
import { clearSyncTokens } from '../composables/useMessages'
import { useRecentSessions, sessionKey } from '../composables/useRecentSessions'
import { useDirectories } from '../composables/useDirectories'
import { useSessionSubtree } from '../composables/useSessionSubtree'
import { recordSidDirectory } from '../composables/sidDirectoryCache'
import { fetchSessionSkeletonCached } from '../composables/skeletonFetchCache'
import { onDigestTurnEdge, resetTurnEdges } from '../composables/useTurnEdges'
import { narrowSessionModel } from '../utils/model'
import { useControlSse } from '../sse/connect'
import type { SseFrame } from '../sse/parse'
import type { TodoSnapshot } from '../chat/todoState'
import { extractLatestTodos } from '../chat/todoState'
import ChatView from '../components/chat/ChatView.vue'
import { IconForum, IconInfo, IconMenu } from '../components/chat/icons'
import LeftPane from '../components/panes/LeftPane.vue'
import RenameDialog from '../components/panes/RenameDialog.vue'
import RightPane from '../components/panes/RightPane.vue'
import SessionConfirmDialog from '../components/panes/SessionConfirmDialog.vue'
import { APP_DISPLAY_NAME } from '../version'

type Phase = 'checking' | 'mode-failed' | 'gate-failed' | 'probing' | 'probe-failed' | 'ready'

const PHASE_LABELS: Record<Phase, string> = {
  checking: '启动自检：health / 版本门闩',
  'mode-failed': '无法判定服务模式（fail-closed，已停止一切下游请求）',
  'gate-failed': '版本门闩未通过（fail-closed，已停止一切下游请求）',
  probing: '能力探测：5 个加性端点',
  'probe-failed': '能力探测未通过（fail-closed，SSE 未启动）',
  ready: '就绪：门闩通过，SSE 已启动',
}

/** 选中会话（中栏 MessageView 数据源）。
 *  directory 为非空 string（rev-sgpt F2 视图侧不变量）：骨架 directory 缺失/空
 *  时不允许选中——禁止 {id, directory:null} 形态把消息请求降级到 sidecar 默认
 *  目录（读错会话）；API 层 fail-closed 校验之外的第二道消费端防线。 */
interface SelectedSession {
  id: string
  directory: string
}

/** ready 态三栏工作区：LeftPane（近期会话 + 已关联项目）+ 中栏 + 右栏占位。 */
const ReadyShell = defineComponent({
  name: 'ReadyShell',
  props: {
    serverMerge: { type: Boolean, required: true },
  },
  setup(props) {
    // 目录/近期会话先于 SSE 创建——冷启动请求先行，SSE 帧若早到由各
    // composable 的补偿路径兜住（onDigest/onResync 内部处理）。
    // F-016：全局会话列表/水位/status 机制（useSessionList）产物零消费已
    // 退役——目录走 useDirectories，会话/状态走 useRecentSessions。
    const dirs = useDirectories()
    const favs = useProjectFavorites()
    const recent = useRecentSessions({ favorites: favs.favorites, topology: true })
    const cards = usePendingCards()
    const subtree = useSessionSubtree()

    /**
     * 断点（B2 合并 desktop≥768 / one<768）与抽屉态：one 档双侧临时抽屉。
     * 进入 one 只收起临时抽屉，回到宽屏按用户偏好恢复。
     */
    const layout = useBreakpoint()
    const leftOpen = ref(false)
    const rightOpen = ref(false)

    /**
     * B1 侧栏状态机 + B2 流体轨（usePaneSpace）：每栏独立 DOCKED / HIDDEN /
     * AUTO_HIDDEN / FLOATING（one 档为 DRAWER 抽屉，由 leftOpen/rightOpen +
     * toggleDrawer 管理）。哲学（用户签字）：折叠/隐藏即释放轨道——中栏在剩余
     * 工作区内扩张居中。want = 用户偏好（DOCKED 的意图源），localStorage 持久化
     * （与未来拖拽宽度分开）；压力卸载（AUTO_HIDDEN）不动 want，解除后自动回归
     * DOCKED（迟滞，K 口径）；DOCKED 轨宽由求解器吃余量分配（R 先长、L 后长）。
     */
    const initialWant = loadPaneWant()
    const wantLeft = ref(initialWant.left)
    const wantRight = ref(initialWant.right)
    // want 持久化：sync flush 保证写入即时可见（刷新/重挂载恢复确定性）。
    watch(
      [wantLeft, wantRight],
      ([l, r]) => {
        savePaneWant({ left: l, right: r })
      },
      { flush: 'sync' },
    )
    const panes = usePaneSpace(layout, wantLeft, wantRight)
    const leftFloating = computed(() => panes.space.value.left.state === 'FLOATING')
    const rightFloating = computed(() => panes.space.value.right.state === 'FLOATING')

    /**
     * B3a 表现层动画编排：状态事件帧立即翻转（solver 输出直读，轨道变量即时
     * 释放/恢复），动画只作用于表现层。undock（DOCKED→HIDDEN/AUTO_HIDDEN）与
     * 浮窗关闭时栏以 is-leaving 退场（opacity/translateX 过渡），is-collapsed
     * （display:none）/aria-hidden/inert 与浮窗类卸载延后到 transitionend 提交
     * （监听挂 shell 根，按轨道变量/栏 opacity 事件路由）；transitionend 不达
     * （无 transition 环境/@property 降级/同值变化）时双 rAF 兜底提交，禁
     * setTimeout 补刀。dock 方向起始帧即去隐藏（无 deferral）。
     */
    const railExit = ref<{ left: 'rail' | 'float' | null; right: 'rail' | 'float' | null }>({
      left: null,
      right: null,
    })
    const paneEls: { left: HTMLElement | null; right: HTMLElement | null } = { left: null, right: null }
    const paneKindOf = (tier: string, state: string): 'rail' | 'float' | 'off' =>
      tier === 'desktop' ? (state === 'DOCKED' ? 'rail' : state === 'FLOATING' ? 'float' : 'off') : 'off'
    const prevPaneKinds: { left: 'rail' | 'float' | 'off'; right: 'rail' | 'float' | 'off' } = {
      left: 'off',
      right: 'off',
    }
    const commitRailExit = (side: 'left' | 'right') => {
      if (railExit.value[side] !== null) railExit.value = { ...railExit.value, [side]: null }
    }
    const armRailExit = (side: 'left' | 'right', kind: 'rail' | 'float') => {
      railExit.value = { ...railExit.value, [side]: kind }
      // 兜底：双 rAF 后若栏上无在途 transition（测试环境/@property 降级）直接
      // 提交；真实浏览器由 transitionend 提交，不会被兜底提前截断。
      if (typeof requestAnimationFrame !== 'function') return
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = paneEls[side]
          const cs = el && typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
          const live =
            !!cs && (cs.transitionDuration ?? '').split(',').some((d) => Number.parseFloat(d) > 0)
          if (!live) commitRailExit(side)
        })
      })
    }
    watch(
      () => [layout.value, panes.space.value.left.state, panes.space.value.right.state] as const,
      () => {
        for (const side of ['left', 'right'] as const) {
          const kind = paneKindOf(layout.value, panes.space.value[side].state)
          const prev = prevPaneKinds[side]
          prevPaneKinds[side] = kind
          if (kind === 'off' && (prev === 'rail' || prev === 'float')) {
            // 可见 → 隐藏：arm 退场（one 档抽屉语义无轨道动画，直接提交）。
            if (layout.value === 'desktop') armRailExit(side, prev)
            else commitRailExit(side)
          } else if (kind !== 'off' && railExit.value[side] !== null) {
            // 退场未完即回显（dock/浮窗）：取消提交，起始帧即全量可见。
            commitRailExit(side)
          }
        }
      },
      // immediate：mount 时播种 prevPaneKinds（首帧 DOCKED → 'rail'），否则首次
      // undock 因 prev='off' 不 arm。
      { immediate: true },
    )
    const onShellTransitionEnd = (e: TransitionEvent) => {
      if (e.propertyName === '--shell-left-w') return commitRailExit('left')
      if (e.propertyName === '--shell-right-w') return commitRailExit('right')
      // 退场栏自身的 opacity/transform 事件：按面板侧提交（scrim 的不路由）。
      if (e.propertyName !== 'opacity' && e.propertyName !== 'transform') return
      const target = e.target
      if (!(target instanceof Element) || !target.classList.contains('is-leaving')) return
      if (target.classList.contains('shell__left')) commitRailExit('left')
      else if (target.classList.contains('shell__right')) commitRailExit('right')
    }

    // 断档迁移：one 档收起抽屉（浮窗由 usePaneSpace 的 tier watch 关闭，want 保留）。
    // desktop 档抽屉态不适用（侧栏恒轨道/浮窗语义）。
    watch(
      layout,
      (next) => {
        if (next === 'one') {
          leftOpen.value = false
          rightOpen.value = false
        }
      },
      { immediate: true },
    )
    const showOverlay = computed(() => layout.value === 'one' && (leftOpen.value || rightOpen.value))

    // B4 拖拽调宽：拖拽中 is-dragging 抑制轨道 transition（跟手）；pointerup 提交持久化。
    // move 期间直接写 userWidths ref 即时求解，不落盘；双击手柄 / Escape 均复位（null 回流体）。
    const dragging = ref<'left' | 'right' | null>(null)
    const dragStart = { x: 0, w: 0 }
    const space = panes.space
    const paneWidths = panes.userWidths
    const setPaneWidth = panes.setPaneWidth

    function beginPaneDrag(side: 'left' | 'right', ev: PointerEvent): void {
      dragging.value = side
      dragStart.x = ev.clientX
      dragStart.w =
        side === 'left'
          ? paneWidths.left.value ?? space.value.left.width
          : paneWidths.right.value ?? space.value.right.width
      if (ev.currentTarget instanceof HTMLElement) ev.currentTarget.setPointerCapture(ev.pointerId)
    }
    /** 🔴3（B6）拖拽动态上限（restore 口径）：拖到的宽度在当前视口下必满足
     *  dock 判定——左 max(L_MIN, V−C_FLOOR)、右 max(R_MIN, V−L_eff−(pin?C_COMFORT:C_CAP))，
     *  再夹 [MIN, DRAG_MAX] 硬帽。效果：拖拽全程栏不转 AUTO_HIDDEN（手柄不卸载，
     *  锁死路径消失），且保存值刷新后必可 restore dock（连续性）。 */
    function paneDragMax(side: 'left' | 'right'): number {
      const vw = typeof window !== 'undefined' ? window.innerWidth : SHELL_MAX_WIDTH
      const hard = side === 'left' ? L_DRAG_MAX : R_DRAG_MAX
      const min = side === 'left' ? L_MIN : R_MIN
      const lEff = paneWidths.left.value !== null ? clampPaneWidth('left', paneWidths.left.value) : L_MIN
      const dyn =
        side === 'left'
          ? vw - C_FLOOR
          : vw - lEff - (panes.pinnedRight.value ? C_COMFORT : C_CAP)
      return Math.min(hard, Math.max(min, Math.round(dyn)))
    }
    function movePaneDrag(side: 'left' | 'right', ev: PointerEvent): void {
      if (dragging.value !== side) return
      const dx = ev.clientX - dragStart.x
      // 左栏向右拖增宽；右栏向左拖（dx<0）增宽。动态上限见 paneDragMax（🔴3）。
      const next = side === 'left' ? dragStart.w + dx : dragStart.w - dx
      paneWidths[side].value = Math.min(paneDragMax(side), Math.max(side === 'left' ? L_MIN : R_MIN, Math.round(next)))
    }
    function endPaneDrag(): void {
      if (dragging.value === null) return // 幂等：多路兜底（handle up/cancel、lostpointercapture、window 级）竞态安全
      const side = dragging.value
      dragging.value = null
      setPaneWidth(side, paneWidths[side].value)
    }
    /** 键盘步进（DRAG_STEP=16）与跳边；End=动态上限（restore 口径）、Home=最小。 */
    function stepPaneWidth(side: 'left' | 'right', ev: KeyboardEvent): void {
      const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
      const shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight'
      const min = side === 'left' ? L_MIN : R_MIN
      const max = paneDragMax(side)
      const now = paneWidths[side].value ?? space.value[side].width
      let next: number
      if (ev.key === grow) next = now + DRAG_STEP
      else if (ev.key === shrink) next = now - DRAG_STEP
      else if (ev.key === 'End') next = max
      else if (ev.key === 'Home') next = min
      else return
      if (next < min || next > max) return
      setPaneWidth(side, next)
    }

    // 🔴3 兜底硬保险：拖拽中窗口失焦/指针捕获转移等边缘，window 级
    // pointerup/pointercancel 亦路由 endPaneDrag（幂等 no-op 安全）。
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', endPaneDrag)
      window.addEventListener('pointercancel', endPaneDrag)
      onScopeDispose(() => {
        window.removeEventListener('pointerup', endPaneDrag)
        window.removeEventListener('pointercancel', endPaneDrag)
      })
    }

    function makeRailHandle(side: 'left' | 'right') {
      const docked = space.value[side].state === 'DOCKED'
      if (layout.value !== 'desktop' || !docked) return null
      const min = side === 'left' ? L_MIN : R_MIN
      return h('div', {
        class: 'shell__resize',
        role: 'separator',
        'aria-label': side === 'left' ? '调整左栏宽度' : '调整右栏宽度',
        // 🟠3（B6）separator ARIA：值域随动态上限（restore 口径）实时更新，
        // valuenow=eff 宽（未定制=流体分配值），controls 指向对应 pane id。
        'aria-orientation': 'vertical',
        'aria-valuemin': String(min),
        'aria-valuemax': String(paneDragMax(side)),
        'aria-valuenow': String(paneWidths[side].value ?? space.value[side].width),
        'aria-controls': `shell-pane-${side}`,
        'data-testid': `shell-resize-${side}`,
        tabindex: 0,
        onPointerdown: (ev: PointerEvent) => beginPaneDrag(side, ev),
        onPointermove: (ev: PointerEvent) => movePaneDrag(side, ev),
        onPointerup: endPaneDrag,
        onPointercancel: endPaneDrag,
        onLostpointercapture: endPaneDrag,
        onDblclick: () => setPaneWidth(side, null),
        onKeydown: (ev: KeyboardEvent) => stepPaneWidth(side, ev),
      })
    }

    /** 🟠2（B6）覆盖层（浮窗/抽屉）关闭时的焦点转移：activeElement 仍在关闭
     *  面板子树内（即将转 inert/aria-hidden）→ 聚焦对应顶栏开关，防焦点滞留。 */
    function refocusToggle(side: 'left' | 'right'): void {
      if (typeof document === 'undefined') return
      const pane = paneEls[side]
      const active = document.activeElement
      if (pane === null || !(active instanceof HTMLElement) || !pane.contains(active)) return
      const sel =
        side === 'left'
          ? '[data-testid="chat-topbar-left"], button[aria-label="切换左栏"]'
          : '[data-testid="chat-topbar-usage"], [data-testid="chat-topbar-usage-empty"], button[aria-label="打开右栏"]'
      document.querySelector<HTMLElement>(sel)?.focus()
    }
    /** 🟠2 one 档抽屉统一关闭链：焦点转移 + 双抽屉收起（overlay 点击 / Esc /
     *  选会话共用）。 */
    function closeDrawers(): void {
      refocusToggle('left')
      refocusToggle('right')
      leftOpen.value = false
      rightOpen.value = false
    }

    // 🟠2（B6）Esc 关闭链：one 档任一抽屉开 → 关（usePaneSpace 的 Esc 只作用于
    // desktop 浮窗，one 档由此处补齐，互不重复触发）；desktop 浮窗关时同步焦点
    // 转移（关闭本身由 usePaneSpace Esc 监听执行，幂等）。
    if (typeof window !== 'undefined') {
      const onShellKeydown = (ev: KeyboardEvent): void => {
        if (ev.key !== 'Escape') return
        if (layout.value === 'one') {
          if (leftOpen.value || rightOpen.value) closeDrawers()
        } else if (panes.floatOpen.value) {
          refocusToggle('left')
          refocusToggle('right')
          panes.closeFloats()
        }
      }
      window.addEventListener('keydown', onShellKeydown)
      onScopeDispose(() => window.removeEventListener('keydown', onShellKeydown))
    }

    /** 选中会话 + 聊天视图实例（digest/resync 投递目标）。 */
    const selected = ref<SelectedSession | null>(null)
    const selectedProjectDirectory = ref<string | null>(null)
    const msgView = ref<InstanceType<typeof ChatView> | null>(null)
    const busySessionIds = reactive(new Set<string>())
    const createLoading = ref(false)
    const folderPickerOpen = ref(false)

    /** 重命名流状态。 */
    const renameTarget = ref<{ session: SessionSkeleton; returnFocusEl: HTMLElement | null } | null>(null)
    const renamePending = ref(false)

    /** Todo 快照：从消息列表提取最新 todowrite 调用。 */
    const todos = computed<TodoSnapshot | null>(() => {
      const rows = msgView.value?.sessionMessages
      if (!rows || rows.length === 0) return null
      return extractLatestTodos(rows)
    })

    interface SessionConfirmation {
      action: 'archive' | 'delete'
      session: SessionSkeleton
      ids: string[]
      returnFocusEl: HTMLElement | null
    }
    const confirmation = ref<SessionConfirmation | null>(null)

    /** 轻量 toast（关联项目等瞬时提示）。 */
    type ToastVariant = 'info' | 'success' | 'warning' | 'error'
    interface ToastState {
      message: string
      variant: ToastVariant
    }
    const toast = ref<ToastState | null>(null)
    let toastTimer: ReturnType<typeof setTimeout> | undefined
    function showToast(message: string, variant: ToastVariant = 'info'): void {
      toast.value = { message, variant }
      if (toastTimer !== undefined) clearTimeout(toastTimer)
      toastTimer = setTimeout(() => {
        toast.value = null
        toastTimer = undefined
      }, 3200)
    }

    /**
     * N2（rev-sgpt M2 复审）：动作失败描述按 action owner 归属——键与
     * pendingActions 同源（`${directory}\u0000${id}`）。成功只清自己的键，
     * 失败只写自己的键——并发卡片操作互不覆盖/互不清除。
     */
    const actionErrors = reactive(new Map<string, string>())
    const staleNotice = ref(false)
    /** 下发 PendingCards 的普通对象形态（Vue props 传 Map 不惯用）。 */
    const cardErrors = computed(() => Object.fromEntries(actionErrors))

    /**
     * F4（rev-sgpt M2 终审）：per-card 写动作 in-flight 门闩。键 =
     * `${directory}\u0000${id}`（directory 一律取 card.directory，§6.1 红线）。
     */
    const pendingActions = reactive(new Set<string>())
    const pendingKeys = computed(() => [...pendingActions])

    function cardKey(directory: string, id: string): string {
      return `${directory}\u0000${id}`
    }

    function actionErrMsg(error: unknown, what: string): string {
      return `${what}：${errorCopy(error)}`
    }

    function cardIsAlive(key: string): boolean {
      return (
        cards.questions.value.some((c) => cardKey(c.directory, c.id) === key) ||
        cards.permissions.value.some((c) => cardKey(c.directory, c.id) === key)
      )
    }

    function isMissingCardError(error: unknown): boolean {
      if (!(error instanceof ApiError) || error.httpStatus < 400 || error.httpStatus >= 500) {
        return false
      }
      return /not[_-]?found/i.test(error.code)
    }

    /** §6.1 资源目录绑定红线：directory 一律取 card.directory，绝不读 UI 当前选中目录。 */
    async function actQuestionReply(card: QuestionEntry, answers: string[][]): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return
      pendingActions.add(key)
      try {
        await questionReply(card.id, answers, card.directory)
        if (!pendingActions.has(key)) return
        actionErrors.delete(key)
        // question 无 resolved IMMEDIATE 帧 → 本地乐观移除 + refresh 兜底。
        cards.questions.value = cards.questions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.questions.value = cards.questions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '提交回答失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    async function actQuestionReject(card: QuestionEntry): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return
      pendingActions.add(key)
      try {
        await questionReject(card.id, card.directory)
        if (!pendingActions.has(key)) return
        actionErrors.delete(key)
        cards.questions.value = cards.questions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.questions.value = cards.questions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '拒绝提问失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    async function actPermissionReply(
      card: PermissionEntry,
      value: PermissionReplyValue,
      message?: string,
    ): Promise<void> {
      const key = cardKey(card.directory, card.id)
      if (pendingActions.has(key)) return
      pendingActions.add(key)
      try {
        await permissionReply(card.sessionID, card.id, value, card.directory, message)
        if (!pendingActions.has(key)) return
        actionErrors.delete(key)
        // resolved SSE 帧也会乐观移除；本地立即移除更稳（帧丢失不悬挂）。
        cards.permissions.value = cards.permissions.value.filter(
          (c) => !(c.directory === card.directory && c.id === card.id),
        )
        void cards.refresh()
      } catch (error) {
        if (!pendingActions.has(key) || !cardIsAlive(key)) return
        if (isMissingCardError(error)) {
          actionErrors.delete(key)
          staleNotice.value = true
          cards.permissions.value = cards.permissions.value.filter(
            (c) => !(c.directory === card.directory && c.id === card.id),
          )
          return
        }
        actionErrors.set(key, actionErrMsg(error, '权限应答失败'))
      } finally {
        pendingActions.delete(key)
      }
    }

    // 卡片消失（乐观移除/SSE resolved/重拉替换）→ 清掉其残留错误键。
    watch([() => cards.questions.value, () => cards.permissions.value], ([qs, ps]) => {
      const alive = new Set<string>()
      for (const c of qs) alive.add(cardKey(c.directory, c.id))
      for (const c of ps) alive.add(cardKey(c.directory, c.id))
      for (const k of actionErrors.keys()) {
        if (!alive.has(k)) actionErrors.delete(k)
      }
    })

    /**
     * P1 徽标数据源：有 pending question/permission 卡片的 sessionID 集合
     * （SessionRow hasPending prop，优先级最高徽标）。
     */
    const pendingSids = computed<ReadonlySet<string>>(() => {
      const sids = new Set<string>()
      for (const c of cards.questions.value) sids.add(c.sessionID)
      for (const c of cards.permissions.value) sids.add(c.sessionID)
      return sids
    })

    /**
     * LeftPane 计数数据源（§2.3）：/directories 权威结果；pending/failed →
     * null（LinkedProjectsSection 降级显示「—」，不误判空）。
     */
    const directoriesForPane = computed(() =>
      dirs.directoriesState.value === 'loaded' ? dirs.directories.value : null,
    )

    /** 中栏 ChatView 顶栏标题（左栏 digest 数据源复用；title 缺失回退 null → id 前 8 位）。
     *  依次查：recent.sessions（根 top-N）→ fullMerged（全量根）→ skeletonFallback（异步单查，含子会话）。 */
    const selectedTitle = computed(() => {
      if (selected.value === null) return null
      const id = selected.value.id
      const hit = recent.sessions.value.find((s) => s.id === id)
      if (hit?.title) return hit.title
      const merged = recent.fullMerged.value.find((s) => s.id === id)
      if (merged?.title) return merged.title
      const fb = skeletonFallback.value
      if (fb?.id === id && fb?.title) return fb.title
      return null
    })

    /** 中栏 StatusSlot Retry/Running 数据源（statuses 键 `${directory} ${id}`，与 cardKey 同形）。 */
    const selectedStatus = computed(() => {
      if (selected.value === null) return null
      return recent.statuses.value[cardKey(selected.value.directory, selected.value.id)] ?? null
    })

    /** T8（ux-batch-d #6）：选中会话的 composite busy 状态（sessionKey 构键，
     *  禁手写 \u0000 拼接）；topologyComplete=false → StatusSlot 降级「?」语义。 */
    const selectedComposite = computed(() => {
      if (selected.value === null) return undefined
      return recent.compositeStatuses.value.get(
        sessionKey(selected.value.directory, selected.value.id),
      )
    })
    const topologyIncomplete = computed(() => !recent.topologyComplete.value)

    /** 右栏 ContextTab 会话卡 / DiffTab 统计条数据源（左栏骨架列表复用，零新请求）。
     *  精确（id+directory）→ id-only 两级匹配：recent.sessions 是 parent=none 根会话
     *  的 top-N 截断视图——选中子会话 / 被截断 / directory 已变更的会话会 miss
     *  精确匹配；id-only 兜底覆盖 fullMerged（截断前全量快照）。仍 miss →
     *  skeletonFallback 异步单查（watch 见下）。 */
    const selectedSkeletonExact = computed<SessionSkeleton | null>(() => {
      if (selected.value === null) return null
      const id = selected.value.id
      const directory = selected.value.directory
      return (
        recent.sessions.value.find((s) => s.id === id && s.directory === directory) ??
        recent.fullMerged.value.find((s) => s.id === id) ??
        null
      )
    })

    /** 单查兜底结果（锚定 selected.id；迟到/切换丢弃——见 watch）。 */
    const skeletonFallback = ref<SessionSkeleton | null>(null)

    const selectedSkeleton = computed<SessionSkeleton | null>(
      () => selectedSkeletonExact.value ?? skeletonFallback.value,
    )

    /** Lane J2：选中会话的父会话 id（子会话时非 null），经 LeftPane 传 RecentSectionsSection 用于三角高亮。 */
    const selectedParentId = computed<string | null>(() => selectedSkeleton.value?.parentID ?? null)

    // 兜底单查：精确命中即清空（回列表数据源）；miss（子会话/被 top-N 截断/
    // directory 变更）经共享去重层单查（changed 定向刷新同入口，勿裸调
    // getSessionSkeleton）。结果锚定当前 selected.id+directory——迟到/切换不串台。
    // 代次守卫：directory+id 变化后丢弃过期结果，防竞态。
    // 触发源除 selected 外还含精确命中态：列表刷新使会话跌出（hit→miss）
    // 同样要补兜底，不能只盯选中切换。
    watch(
      () => {
        if (selected.value === null) return null
        return {
          id: selected.value.id,
          directory: selected.value.directory,
          exact: selectedSkeletonExact.value !== null,
        }
      },
      (target) => {
        if (target === null || selectedSkeletonExact.value !== null) {
          skeletonFallback.value = null
          return
        }
        const sid = target.id
        const dir = target.directory
        void fetchSessionSkeletonCached(sid, dir).then(
          (skeleton) => {
            if (selected.value?.id !== sid || selected.value?.directory !== dir) return // 迟到/切换丢弃（含 directory 变化）
            if (selectedSkeletonExact.value !== null) return // 期间列表已覆盖
            skeletonFallback.value = skeleton
          },
          () => {
            // 单查失败：保持 null（ContextTab 按 session===null 显示「—」，不崩溃）。
            if (selected.value?.id === sid && selected.value?.directory === dir && selectedSkeletonExact.value === null) {
              skeletonFallback.value = null
            }
          },
        )
      },
      { immediate: true },
    )

    /** 父会话标题（子会话时有效）。computed 优先从列表查（updateLocalTitle 原地改 reactive，
     *  computed 自动跟随，重命名即时反映），miss 时异步单查 fallback（带代次守卫）。 */
    const parentTitleFallback = ref<string | null>(null)
    let parentTitleGen = 0

    const parentTitle = computed(() => {
      const sk = selectedSkeleton.value
      if (!sk?.parentID) return null
      const { parentID } = sk
      const found =
        recent.sessions.value.find((s) => s.id === parentID) ??
        recent.fullMerged.value.find((s) => s.id === parentID) ??
        null
      if (found?.title) return found.title
      return parentTitleFallback.value
    })

    watch(
      () => {
        const sk = selectedSkeleton.value
        if (!sk?.parentID) return null
        return { parentID: sk.parentID, directory: sk.directory, id: sk.id }
      },
      (target) => {
        if (target === null) {
          parentTitleFallback.value = null
          return
        }
        const myGen = ++parentTitleGen
        const { parentID, directory } = target

        // 列表 miss 时才异步
        const found =
          recent.sessions.value.find((s) => s.id === parentID) ??
          recent.fullMerged.value.find((s) => s.id === parentID) ??
          null
        if (found?.title) {
          parentTitleFallback.value = null
          return
        }

        // 列表 miss → 异步单查父骨架
        void getSessionSkeleton(parentID, { directory }).then(
          (parent) => {
            if (myGen !== parentTitleGen || selected.value?.id !== target.id) return // 代次守卫
            parentTitleFallback.value = parent.title ?? null
          },
          () => {
            if (myGen !== parentTitleGen || selected.value?.id !== target.id) return
            parentTitleFallback.value = null // 单查失败不显示父标题
          },
        )
      },
      { immediate: true },
    )

    /** P2 遗留项落地（P3）：cards 全局 loading/error/directoryErrors 同步横幅。
     *  挂载点决策：中栏 reconnect 横幅之下——这些错误作用于中栏 q/p 卡片
     *  （reply/reject/恢复），挂在卡片交互发生的栏可见性最高；ContextTab
     *  是「状态总览」默认折叠在右栏 tab 里，错误藏进去违背发现性。 */
    const cardsSyncIssue = computed<string | null>(() => {
      if (cards.error.value !== null && cards.error.value !== '') return cards.error.value
      if (cards.directoryErrors.value.length > 0) {
        return `${cards.directoryErrors.value.length} 个目录的待处理卡片同步失败，可稍后重试`
      }
      if (cards.loading.value) return '正在同步待处理问题与权限…'
      return null
    })

    // F1：业务事件直递——useControlSse 的 onFrame 在解析器派发处同步逐帧回调，
    // 每帧恰一次、不受 frames 50 帧诊断缓冲淘汰影响。分发（自 HomeView 原样迁移）：
    //   session.digest → JSON.parse(f.data) → recordSidDirectory
    //     + recent.onDigest + 选中会话 MessageView.onDigest；解析失败静默忽略；
    //   server.connected / resync → dirs.onResync + recent.onResync +
    //     MessageView.onResync（断网重连恢复消息流；reason 无关一律全量回退）；
    //   message（缺省 event 名——q/p 六 IMMEDIATE 帧）→ question./permission.
    //     前缀过滤 → cards.onEvent；其余（server.heartbeat 等）不触发重拉。
    /** T2（v4-adoption R1）：epoch 恢复决策——epoch 解析单一所有权在 replay 层，此处只消费 sse.epoch。 */
    let lastSeenEpoch: string | undefined = undefined // undefined = 未见过 meta（未建基线）
    let epochDecisionQueued = false
    let epochBatchHadResync = false
    // Q4：reconnect 对账的独立时间戳节流（去重 key 与 Q1 (sid,qid) Map 分维——
    // reconnect 对账不与 question barrier 互相吞掉）。
    const RECONNECT_RECONCILE_MIN_INTERVAL_MS = 30_000
    let lastReconnectReconcileAt = 0
    // Q4 rev-1：meta→resync 跨网络 chunk 竞态的 grace 窗口。sidecar replay 的
    // resync 帧与 meta 同批同步产出（缺口检测在连接建立时一次完成），
    // meta/resync 网络分隔仅出现在相邻 chunk——reader.read() 每个 chunk 独立
    // 送 parser，meta 先到时决策微任务可能在 resync 到达前运行
    //（hadResyncFrame=false）→ 同 epoch 分支误发 Q4 barrier，随后 resync 全量
    // 恢复将其作废/转存，形成「提前 barrier + full recovery + 补发 barrier」
    // 三连。协议无 replay-complete 信号，750ms 可取消 timer 是最优工程折中：
    // 窗口内 resync 到达即取消候选（恢复链接管，Q4 零调用）；到期无 resync
    // 才真正对账。极端容忍声明：resync 极端晚于 750ms 到达时，已发的 Q4
    // barrier 会被 resyncRecovery 的 bumpSeq 作废/转存——退化为一次可恢复的
    // 多余请求，非错误状态。
    const RECONNECT_RESYNC_GRACE_MS = 750
    let reconnectReconcileTimer: ReturnType<typeof setTimeout> | null = null
    // A2（Q4 rev-1 终审）：grace 最大延期上限。重复 meta（重连风暴）不断重置
    // 750ms timer 会让对账无限延宕——30s 节流是「最小间隔」而非「最大等待」。
    // 首个候选建立时锚定 deadline（首个 grace 窗的到期点），后续重置只能收窄
    // timer 不得推迟 deadline；deadline 一到，无论中间重置多少次都执行对账
    // 判定（30s 节流照常在执行点判定）。极端容忍声明：deadline 到点时若
    // resync 恰在其后毫秒级到达，Q4 barrier 已被发出但会被 resyncRecovery 的
    // bumpSeq 作废/转存——与 grace 窗自身的极端容忍声明同款（可恢复的多余
    // 请求，非错误状态）。
    let reconnectReconcileDeadline = 0

    /** 排队一次 epoch 恢复决策（微任务；重复排队合并为一）。 */
    function queueEpochDecision(): void {
      if (epochDecisionQueued) return
      epochDecisionQueued = true
      queueMicrotask(() => {
        epochDecisionQueued = false
        const hadResync = epochBatchHadResync
        epochBatchHadResync = false
        decideEpochRecovery(hadResync)
      })
    }

    /** 全量恢复链（v3 现状 / v4 epoch 变化 / meta 缺陷 fallback 共用）。 */
    function runFullSseRecovery(): void {
      dirs.onResync()
      recent.onResync()
      resetTurnEdges()
      if (selected.value !== null) msgView.value?.onResync()
    }

    /**
     * v4 epoch 恢复策略（微任务内执行，同批帧已到齐）：
     * - meta 缺失/畸形（epoch=null）→ 现状语义：全量恢复（fail-closed）；
     * - 首个 meta → 建基线，不 resync（重放流已补齐）；
     * - 同 epoch 重连 → 零全量（除非批内含 resync 帧——服务器显式要求）；
     * - epoch 变化 → epochBump()（旧 epoch 在途条件请求作废）+ 恰一次全量恢复。
     */
    function decideEpochRecovery(hadResyncFrame: boolean): void {
      const epoch = sse.value.epoch
      if (epoch === null) {
        cancelReconnectReconcile() // Q4 rev-1：全量恢复接管，挂起候选作废
        runFullSseRecovery()
        return
      }
      if (lastSeenEpoch === undefined) {
        lastSeenEpoch = epoch
        cancelReconnectReconcile() // 防御闭合（基线至多一次，正常无候选）
        // Q4：初次连接（建基线）即视为已对账——初次同步由 loadInitial/重放
        // 覆盖，无静默丢失窗口；其后同 epoch 决策（如重复 meta）由 30s
        // 时间戳窗吞掉。
        lastReconnectReconcileAt = Date.now()
        return
      }
      if (epoch !== lastSeenEpoch) {
        lastSeenEpoch = epoch
        cancelReconnectReconcile() // Q4 rev-1：epoch 恢复链接管，候选作废
        epochBump()
        clearSyncTokens() // epoch 变 = 服务端代次变，旧 since token 必 reset（省一次注定 400 的往返）
        runFullSseRecovery()
        return
      }
      if (hadResyncFrame) {
        cancelReconnectReconcile() // Q4 rev-1：窗口内 resync 到达——恢复链接管，Q4 零调用
        runFullSseRecovery()
        return
      }
      // Q4（question-sync）：同 epoch 重连（原空操作分支）→ 节流对账一次当前
      // 可见会话。尽力而为：replay 层已重放窗口内帧，对账兜「重放窗外的静默
      // 丢失」；无 hint → 单次读取不重试（Q1 语义）。时间戳节流 ≥30s，与 Q1
      // (sid,qid) Map 分维——reconnect 对账不与 question barrier 互相吞掉。
      // Q4 rev-1：不立即对账——先入 grace 候选窗（750ms 可取消），防 meta 与
      // resync 跨网络 chunk 分隔时的提前 barrier 竞态（见声明处注释）。
      scheduleReconnectReconcile()
    }

    /** Q4：同 epoch 重连 → 对账当前可见会话（30s 节流；初次/epoch 变化路径不达此）。 */
    function maybeReconnectReconcile(): void {
      const now = Date.now()
      if (now - lastReconnectReconcileAt < RECONNECT_RECONCILE_MIN_INTERVAL_MS) return
      lastReconnectReconcileAt = now
      if (selected.value !== null) msgView.value?.onReconnectSync()
    }

    /** Q4 rev-1：同 epoch 重连候选入 grace 窗——defer 到期才对账；重复 meta（新
     * 连接尝试/重连风暴）重置窗口，但不得推迟首个候选锚定的 deadline（A2）。
     * 30s 节流在到期时刻判定（maybeReconnectReconcile）。 */
    function scheduleReconnectReconcile(): void {
      const now = Date.now()
      // A2：deadline 随候选生命周期管理——无挂起候选（timer 空）即视为新候选
      // 起点，重新锚定；有挂起候选（重置场景）保持既有 deadline 不变。
      if (reconnectReconcileTimer === null) {
        reconnectReconcileDeadline = now + RECONNECT_RESYNC_GRACE_MS
      }
      const delay = Math.max(0, reconnectReconcileDeadline - now)
      if (reconnectReconcileTimer !== null) clearTimeout(reconnectReconcileTimer)
      reconnectReconcileTimer = setTimeout(() => {
        reconnectReconcileTimer = null
        reconnectReconcileDeadline = 0
        maybeReconnectReconcile()
      }, delay)
    }

    /** Q4 rev-1：取消挂起的重连对账候选——resync/epoch 变化/meta 缺陷接管、SSE
     * 断开、会话切换、组件卸载（candidate 生命周期绑定当前连接尝试）。 */
    function cancelReconnectReconcile(): void {
      if (reconnectReconcileTimer === null) return
      clearTimeout(reconnectReconcileTimer)
      reconnectReconcileTimer = null
      reconnectReconcileDeadline = 0 // A2：候选终结，deadline 随之作废
    }

    /** 无 sid 直推错误仅属于当时选中的会话，不能跨会话驻留。 */
    const providerError = ref<ProviderErrorShape | string | null>(null)
    const globalProviderErrorSessionKey = ref<string | null>(null)

    function clearGlobalProviderError(): void {
      providerError.value = null
      globalProviderErrorSessionKey.value = null
    }

    watch(
      () => selected.value === null ? null : sessionKey(selected.value.directory, selected.value.id),
      (current, previous) => {
        if (current !== previous) {
          clearGlobalProviderError()
          cancelReconnectReconcile() // Q4 rev-1：候选绑定挂起时的可见会话，切换作废
        }
      },
    )

    function isProviderErrorShape(value: unknown): value is ProviderErrorShape {
      return typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'string'
    }

    function handleSseFrame(frame: SseFrame): void {
      if (frame.event === SSE_EVENTS.digest) {
        try {
          const payload = JSON.parse(frame.data) as DigestPayload
          if (
            typeof payload.sessionID === 'string' &&
            typeof payload.directory === 'string' &&
            payload.directory !== ''
          ) {
            recordSidDirectory(payload.sessionID, payload.directory)
          }
          // F-016：list.onDigest 已随 useSessionList 退役（其 digest/watermark/
          // statuses 机制产物零消费；目录列表不因 digest 刷新，sid→directory
          // 缓存由上方 recordSidDirectory 与 recent 骨架精拉共同维护）。
          recent.onDigest(payload)
          onDigestTurnEdge(payload)
          const current = selected.value
          const isCurrentSession =
            current !== null &&
            payload.sessionID === current.id &&
            (payload.directory === undefined || payload.directory === current.directory)
          const digestHasError = payload.status === 'busy' && payload.lastError !== undefined && payload.lastError !== null
          if (
            isCurrentSession &&
            !digestHasError &&
            globalProviderErrorSessionKey.value === sessionKey(current.directory, current.id)
          ) {
            clearGlobalProviderError()
          }
          if (selected.value !== null) msgView.value?.onDigest(payload)
        } catch {
          // data 非法 JSON → 忽略该帧，等权威 status 刷新纠正。
        }
      } else if (frame.event === SSE_EVENTS.connected || frame.event === SSE_EVENTS.resync) {
        // T2（v4-adoption R1）：epoch 决策——延迟到微任务，让同批 meta
        // 帧先到齐再判断（connected+meta 同批不双恢复）。
        if (frame.event === SSE_EVENTS.resync) epochBatchHadResync = true
        queueEpochDecision()
      } else if (frame.event === SSE_EVENTS.meta) {
        // meta 帧也排队决策：connected 的微任务可能先于同批 meta 执行（读循环
        // await 边界），meta 到达后须有机会以新 epoch 重判——同一队列幂等合并。
        queueEpochDecision()
      } else if (frame.event === 'session.error') {
        try {
          const payload = JSON.parse(frame.data) as unknown
          const hasSessionId =
            typeof payload === 'object' &&
            payload !== null &&
            typeof (payload as { sessionID?: unknown }).sessionID === 'string'
          if (isProviderErrorShape(payload) && !hasSessionId) {
            providerError.value = payload
            globalProviderErrorSessionKey.value = selected.value === null
              ? null
              : sessionKey(selected.value.directory, selected.value.id)
          }
        } catch {
          // 无法验证结构化字段的直推帧不进入 UI，避免展示上游原始内容。
        }
      } else if (frame.event === 'message') {
        try {
          const qp = JSON.parse(frame.data) as QpControlFrame
          if (
            typeof qp?.type === 'string' &&
            (qp.type.startsWith('question.') || qp.type.startsWith('permission.'))
          ) {
            cards.onEvent(qp)
          }
          // Q1（question-sync，docs/archive/specs/QUESTION-SYNC-PLAN.md §2）：
          //  - question.asked → 当前会话（sessionID + directory 双判，对齐上方
          //    digest 帧判据）即时权威同步 barrier——消息层全量首页读，保证
          //    live generation 被 question 打断后的终稿行「此刻就能读到」；
          //  - 终态帧 question.replied / question.rejected → 通知消息层逐键删
          //    barrier 去重登记（与卡片移除同源事件；他会话的终态也放行——
          //    Map 键自带 sessionID 域）。
          const frameType = typeof qp?.type === 'string' ? qp.type : ''
          // 仅规范化明确合法的 v2 中缀形式（`question.v2.<event>`）；任意剥
          // v2 段会把 `question.v2.v2.asked` 误识别为 `question.asked`
          //（rev-1 建议 3 收紧）。
          const normalizedType = frameType.startsWith('question.v2.')
            ? `question.${frameType.slice('question.v2.'.length)}`
            : frameType
          const props =
            typeof qp?.properties === 'object' && qp.properties !== null && !Array.isArray(qp.properties)
              ? (qp.properties as Record<string, unknown>)
              : null
          const frameSessionID =
            props !== null && typeof props.sessionID === 'string' && props.sessionID !== ''
              ? props.sessionID
              : null
          if (normalizedType === 'question.asked') {
            const questionID =
              props !== null && typeof props.id === 'string' && props.id !== '' ? props.id : null
            const current = selected.value
            if (
              frameSessionID !== null &&
              questionID !== null &&
              current !== null &&
              frameSessionID === current.id &&
              qp.directory === current.directory
            ) {
              msgView.value?.onQuestionAsked(questionID)
            }
          } else if (
            normalizedType === 'question.replied' ||
            normalizedType === 'question.rejected'
          ) {
            const questionID =
              props !== null
                ? typeof props.requestID === 'string' && props.requestID !== ''
                  ? props.requestID
                  : typeof props.id === 'string' && props.id !== ''
                    ? props.id
                    : null
                : null
            if (frameSessionID !== null && questionID !== null) {
              msgView.value?.onQuestionSettled(frameSessionID, questionID)
            }
          }
        } catch {
          // 非法 JSON / 非对象 data → 忽略（未知事件类型由 onEvent 安全过滤）。
        }
      }
    }
    // SSE 连接恒 ?v=4（v4-only，零版本头）。
    const sse = useControlSse(undefined, handleSseFrame)

    // Q4 rev-1：SSE 断开 → 取消挂起的重连对账候选（candidate 生命周期绑定
    // 当前连接尝试；重连后的新 meta 决策重新入窗）。
    watch(
      () => sse.value.connected,
      (connected) => {
        if (!connected) cancelReconnectReconcile()
      },
    )

    // Q4 rev-1：组件卸载 → 清 grace timer（防泄漏/卸载后触发）。
    onUnmounted(() => cancelReconnectReconcile())

    /**
     * 控制面断开可见性：lastError 非空（至少失败过一次）且当前未连接 →
     * 中栏顶部细横幅「连接已断开，正在重连…」；重连成功即消失。
     */
    const sseDisconnected = computed(() => sse.value.lastError !== null && !sse.value.connected)

    function onSelectSession(s: SelectedSession, preserveProject = false): void {
      // rev-sgpt F2：directory 非空字符串才允许选中；缺失/空 → 保持当前视图不动。
      if (typeof s.directory !== 'string' || s.directory === '') {
        console.warn('[MainShell] 会话缺少非空 directory，不可选中：', s.id)
        return
      }
      selected.value = { id: s.id, directory: s.directory }
      if (!preserveProject) selectedProjectDirectory.value = null
      // 仅临时覆盖层会在选择后收起，不能改写宽屏常驻栏的可见偏好。
      if (layout.value === 'one') {
        closeDrawers() // 🟠2 抽屉关闭链（含焦点转移）
      } else if (panes.floatOpen.value) {
        // 🟠2（B6）：desktop 左浮窗内选会话 → 收浮窗（对齐 one 档抽屉链）。
        // 焦点转移延到 nextTick：选择后中栏从空态 topbar 切到 ChatView，
        // 聚焦目标（chat-topbar-left）在重渲染后才存在。
        panes.closeFloats()
        void nextTick(() => {
          refocusToggle('left')
          refocusToggle('right')
        })
      }
    }

    /** 项目本体只负责展开/收起；已有子会话由共享 recent 列表选择。 */
    function onProjectClick(directory: string): void {
      selectedProjectDirectory.value = directory
    }

    function toggleLeft(): void {
      // one 档保留既有抽屉互斥行为（MOBILE 状态机不适用）。
      if (layout.value === 'one') {
        const next = toggleDrawer(layout.value, 'left', {
          leftOpen: leftOpen.value,
          rightOpen: rightOpen.value,
        })
        leftOpen.value = next.leftOpen
        rightOpen.value = next.rightOpen
        return
      }
      // DESKTOP 状态机（usePaneState）：DOCKED→HIDDEN（轨道释放）；
      // HIDDEN→dockable?DOCKED:FLOATING（一次直达，修双击 bug）；
      // AUTO_HIDDEN→FLOATING（不动 want）；FLOATING→回 origin。
      panes.toggleLeft()
    }

    function toggleRight(): void {
      // one 档右栏为抽屉（MOBILE 状态机不适用）。
      if (layout.value === 'one') {
        const next = toggleDrawer(layout.value, 'right', {
          leftOpen: leftOpen.value,
          rightOpen: rightOpen.value,
        })
        leftOpen.value = next.leftOpen
        rightOpen.value = next.rightOpen
        return
      }
      // DESKTOP 统一求解（B2 合并）：右栏恒轨道/浮窗语义。
      panes.toggleRight()
    }

    async function requestSessionAction(payload: {
      session: SessionSkeleton
      returnFocusEl: HTMLElement | null
    }, action: 'archive' | 'delete'): Promise<void> {
      if (busySessionIds.has(payload.session.id)) return
      try {
        const snapshot = await subtree.collect(payload.session.id, payload.session.directory)
        confirmation.value = {
          action,
          session: payload.session,
          ids: snapshot.ids,
          returnFocusEl: payload.returnFocusEl,
        }
        if (snapshot.failedParentIds.length > 0) {
          showToast(`${snapshot.failedParentIds.length} 个分支无法读取，将处理已发现的会话`, 'warning')
        }
      } catch (error) {
        showToast(`读取子会话失败：${errorCopy(error)}`, 'error')
      }
    }

    /**
     * T8（ux-batch-d #8）：强制中止子树。collect → partial discovery 警告 →
     * 确认（取消=零网络调用）→ 逐调用同一 directory 的 abortSession →
     * 计数 toast（失败 K>0 用 warning）→ 显式 refresh。
     */
    async function requestForceAbort(payload: { rootId: string; directory: string }): Promise<void> {
      try {
        const snapshot = await subtree.collect(payload.rootId, payload.directory)
        if (snapshot.failedParentIds.length > 0) {
          showToast(`部分子会话未能发现（${snapshot.failedParentIds.length} 个），已跳过`, 'warning')
        }
        const total = snapshot.ids.length
        const confirmed = window.confirm('将中止该会话及全部子会话？')
        if (!confirmed) return
        const outcomes = await Promise.allSettled(
          snapshot.ids.map((id) => abortSession(id, payload.directory)),
        )
        const failed = outcomes.filter((o) => o.status === 'rejected').length
        const succeeded = total - failed
        if (failed > 0) {
          showToast(`已中止 ${succeeded}/${total}，失败 ${failed}`, 'warning')
        } else {
          showToast(`已中止 ${total} 个`, 'success')
        }
        await recent.refresh()
      } catch (error) {
        showToast(`读取子会话失败：${errorCopy(error)}`, 'error')
      }
    }

    function clearSelectedIfDeleted(ids: Set<string>): void {
      if (selected.value !== null && ids.has(selected.value.id)) selected.value = null
    }

    async function confirmSessionAction(): Promise<void> {
      const current = confirmation.value
      if (current === null || busySessionIds.has(current.session.id)) return
      busySessionIds.add(current.session.id)
      confirmation.value = null

      let success = 0
      let failed = 0
      const changed = new Set<string>()
      try {
        if (current.action === 'archive') {
          const archivedAt = Date.now()
          const outcomes = await Promise.allSettled(
            current.ids.map((id) => archiveSession(id, current.session.directory, archivedAt)),
          )
          outcomes.forEach((result, index) => {
            const id = current.ids[index]!
            if (result.status === 'fulfilled') {
              success += 1
              changed.add(id)
            } else failed += 1
          })
        } else {
          try {
            await deleteSession(current.session.id, current.session.directory)
            success = current.ids.length
            for (const id of current.ids) changed.add(id)
          } catch {
            failed = 1
            const remaining = current.ids.filter((id) => id !== current.session.id)
            const outcomes = await Promise.allSettled(
              remaining.map((id) => deleteSession(id, current.session.directory)),
            )
            outcomes.forEach((result, index) => {
              const id = remaining[index]!
              if (result.status === 'fulfilled') {
                success += 1
                changed.add(id)
              } else failed += 1
            })
          }
        }
        clearSelectedIfDeleted(changed)
        await recent.refresh()
        showToast(
          failed > 0
            ? `成功 ${success} / 失败 ${failed}`
            : current.action === 'archive'
              ? `已归档 ${success} 个会话`
              : `已删除 ${success} 个会话`,
          failed > 0 ? 'warning' : 'success',
        )
      } finally {
        busySessionIds.delete(current.session.id)
      }
    }

    /** 处理 LeftPane @rename：存目标并打开 RenameDialog。 */
    function handleRename(payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }): void {
      renameTarget.value = payload
    }

    /** 处理 RenameDialog @confirm：调用 API → 本地改名 → toast → 焦点归还。 */
    async function handleRenameConfirm(title: string): Promise<void> {
      const target = renameTarget.value
      if (!target) return
      renamePending.value = true
      const sid = target.session.id
      const directory = target.session.directory
      try {
        await renameSession(sid, title, { directory })
        recent.updateLocalTitle(sid, title)
        showToast('已重命名', 'success')
      } catch (error) {
        showToast(`重命名失败：${errorCopy(error)}`, 'error')
      } finally {
        renamePending.value = false
        renameTarget.value = null
        // 焦点归还（已脱离文档则跳过）
        try {
          target.returnFocusEl?.focus()
        } catch {
          // 元素已脱离文档
        }
      }
    }

    /** 处理 RenameDialog @cancel：关闭并归还焦点。 */
    function handleRenameCancel(): void {
      const el = renameTarget.value?.returnFocusEl ?? null
      renameTarget.value = null
      try {
        el?.focus()
      } catch {
        // 元素已脱离文档
      }
    }

    /** 处理 LeftPane @create-in-project：新建会话并选中。 */
    async function createInProject(directory: string): Promise<void> {
      if (createLoading.value) return
      createLoading.value = true
      try {
        const created = await createSession(directory)
        onSelectSession({ id: created.id, directory })
        void recent.refresh()
      } catch (error) {
        showToast(`新建会话失败：${errorCopy(error)}`, 'error')
      } finally {
        createLoading.value = false
      }
    }

    /** 轨道/抽屉/外壳宽度 CSS 变量——由 shellConstants.ts 单一来源驱动。
     *  B2 流体轨：--shell-left-w/--shell-right-w 由求解器逐帧分配（0 = 释放轨道），
     *  desktop 统一模板 `var(--shell-left-w,0px) minmax(0,1fr) var(--shell-right-w,0px)`；
     *  浮窗为临时 overlay，宽度取两侧上限（L_MAX/R_MAX，不占轨）。 */
    const shellStyle = computed(() => {
      const s = panes.space.value
      return {
        '--shell-left-w': `${layout.value === 'one' ? 0 : s.left.width}px`,
        '--shell-right-w': `${layout.value === 'one' ? 0 : s.right.width}px`,
        '--shell-left-float-w': `${L_MAX}px`,
        '--shell-right-float-w': `${R_MAX}px`,
        '--shell-max-width': `${SHELL_MAX_WIDTH}px`,
        '--drawer-left-width': `min(${DRAWER_LEFT}px, ${DRAWER_LEFT_VW * 100}vw)`,
        '--drawer-right-width': `min(${DRAWER_RIGHT}px, ${DRAWER_RIGHT_VW * 100}vw)`,
        // 🟡1（B6）聊天列唯一最大宽度单源收敛（B0 模式）：TS 常量 CHAT_MEASURE
        // 经 shell inline 注入；style.css 不再定义 token，消费侧（ChatView）
        // var(--chat-measure, 1080px) 兜底（fallback 与常量同步，测试锁不漂移）。
        '--chat-measure': `${CHAT_MEASURE}px`,
      } as Record<string, string>
    })

    return () => {
      // B1/B2 状态机读值：FLOATING 优先于 is-collapsed/aria-hidden（浮窗可见但
      // 不占轨）；HIDDEN/AUTO_HIDDEN/FLOATING 一律释放轨道（--shell-*-w 0px，
      // desktop 统一模板吃变量，中栏在剩余工作区内扩张居中）。
      const leftFloatingNow = leftFloating.value
      const rightFloatingNow = rightFloating.value
      const leftRailHidden = layout.value !== 'one' && panes.space.value.left.state !== 'DOCKED'
      const rightRailHidden = layout.value !== 'one' && panes.space.value.right.state !== 'DOCKED'
      const floatScrimVisible = leftFloatingNow || rightFloatingNow
      // B3a 退场编排：exit 在途时保留可见形态（浮窗类/不 display:none），scrim
      // 同步淡出（is-leaving），transitionend/rAF 提交后才卸载。
      const leftExit = railExit.value.left
      const rightExit = railExit.value.right
      const leftExiting = leftExit !== null
      const rightExiting = rightExit !== null
      const scrimLeaving = !floatScrimVisible && (leftExit === 'float' || rightExit === 'float')
      // desktop 右栏占轨（DOCKED），隐藏/卸载/浮窗态释放轨道；one 档为固定抽屉
      // （不占轨）。is-collapsed/aria-hidden 仅 desktop 轨道语义（抽屉开合由
      // is-open 表达）。
      const rightRailCollapsed =
        layout.value === 'desktop' && rightRailHidden && !rightFloatingNow && !rightExiting
      return h(
        'div',
        {
          style: shellStyle.value,
          class: ['shell', `shell--${layout.value}`, dragging.value !== null ? 'is-dragging' : null],
          'data-testid': 'shell',
          onTransitionend: onShellTransitionEnd,
        },
        [
        showOverlay.value
          ? h('div', {
              class: 'shell__overlay',
              onClick: closeDrawers, // 🟠2 统一关闭链（含焦点转移）
            })
          : null,
        // 浮窗遮罩：点击关闭双浮窗，各回 origin 态（z 低于浮窗面、高于轨道内容）。
        // B3a：浮窗关闭时 scrim 先淡出（is-leaving），提交后才卸载。
        floatScrimVisible || scrimLeaving
          ? h('div', {
              class: ['shell__float-scrim', scrimLeaving ? 'is-leaving' : null],
              'data-testid': 'shell-float-scrim',
              onClick: () => {
                panes.closeFloats()
              },
            })
          : null,
        // 左栏：desktop 档为 grid 列（空间压力下浮窗）；one 档为 fixed 左抽屉。
        h(
          'div',
          {
            id: 'shell-pane-left', // 🟠3 手柄 aria-controls 锚点
            ref: (el: unknown) => {
              paneEls.left = (el as HTMLElement | null) ?? null
            },
            class: [
              'shell__left',
              layout.value === 'one' ? 'shell__left--drawer' : null,
              leftRailHidden && !leftFloatingNow && !leftExiting ? 'is-collapsed' : null,
              layout.value === 'one' && leftOpen.value ? 'is-open' : null,
              leftFloatingNow || leftExit === 'float' ? 'shell__left--float' : null,
              leftExiting ? 'is-leaving' : null,
            ],
            // 🔴4（B6）one 档抽屉关闭即 inert+aria-hidden（inert 不阻断 transform
            // 退场动画）；desktop 档维持轨道语义（提交时机见 B3a railExit）。
            'aria-hidden':
              (layout.value === 'one' ? !leftOpen.value : leftRailHidden && !leftFloatingNow && !leftExiting)
                ? 'true'
                : undefined,
            inert:
              (layout.value === 'one' ? !leftOpen.value : leftRailHidden && !leftFloatingNow && !leftExiting)
                ? ''
                : undefined,
          },
          [
            h(LeftPane, {
              sse: sse.value,
              tokenDiagnostics: msgView.value?.diagnostics ?? null,
              drawerOpen: layout.value !== 'one' || leftOpen.value || leftFloatingNow,
              sessions: recent.sessions.value,
              // B2：项目展开数据源 = 完整已加载分组（不随全局 top-N 截断）；sessions（top-N）
              // 仍仅供 RecentSessionsSection 近期列表消费。
              projectGroups: recent.projectGroups.value,
              statuses: recent.statuses.value,
              degraded: recent.degraded.value,
              partial: recent.partial.value,
              hasMore: recent.hasMore.value,
              recentLoading: recent.loading.value,
              recentError: recent.error.value,
              pendingSids: pendingSids.value,
              favorites: favs.favorites.value,
              directories: directoriesForPane.value,
              selectedId: selected.value?.id ?? null,
              activityByKey: recent.activityByKey.value,
              selectedParentId: selectedParentId.value,
              childActivityOf: recent.childActivityOf,
               busySessionIds,
               folderPickerOpen: folderPickerOpen.value,
               compositeStatuses: recent.compositeStatuses.value,
               topologyIncomplete: topologyIncomplete.value,
               onSelect: (p: SelectedSession) => onSelectSession(p),
              onLoadMore: () => {
                void recent.loadMore()
              },
              onProjectClick,
              onSelectProjectSession: (p: SelectedSession) => onSelectSession(p, true),
              onUnlink: (d: string) => favs.toggleFavorite(d),
              onLinked: (d: string) => {
                selectedProjectDirectory.value = d
                showToast('项目已关联', 'success')
              },
              onArchive: (payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }) => {
                void requestSessionAction(payload, 'archive')
              },
              onDelete: (payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }) => {
                void requestSessionAction(payload, 'delete')
              },
              onToast: showToast,
              onBrowseDirectory: () => { folderPickerOpen.value = true },
              onCloseFolderPicker: () => { folderPickerOpen.value = false },
              onRename: (payload: { session: SessionSkeleton; returnFocusEl: HTMLElement | null }) => {
                handleRename(payload)
              },
              onCreateInProject: (directory: string) => {
                void createInProject(directory)
              },
              onForceAbort: (payload: { rootId: string; directory: string }) => {
                void requestForceAbort(payload)
              },
             }),
             // B4：左栏右缘拖拽手柄（desktop DOCKED 时渲染）。
             makeRailHandle('left'),
          ],
        ),
        // 中栏（§3）：SSE 重连横幅（§3.9，恢复 300ms 淡出见样式）+ ChatView / 空态。
        h('div', { class: 'shell__center' }, [
          sseDisconnected.value
            ? h(
                'div',
                { class: 'shell__thin-banner shell__reconnect', 'data-testid': 'reconnect-banner', role: 'status' },
                '连接已断开，正在重连…',
              )
            : null,
          cardsSyncIssue.value !== null
            ? h(
                'div',
                { class: 'shell__thin-banner shell__cards-sync', 'data-testid': 'cards-sync-banner', role: 'status' },
                cardsSyncIssue.value,
              )
            : null,
          // P6 auxiliary 降级提示（health.auxiliary.available===false；可关闭）。
          !auxBannerDismissed.value && auxiliaryDegraded.value
            ? h(
                'div',
                { class: 'shell__thin-banner shell__warn', 'data-testid': 'auxiliary-banner', role: 'status' },
                [
                  h(
                    'span',
                    { class: 'shell__warn-text' },
                    '辅助索引降级中：会话/消息可能暂时受限，稍后自动恢复',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'shell__warn-dismiss',
                      'aria-label': '关闭降级提示',
                      onClick: () => {
                        auxBannerDismissed.value = true
                      },
                    },
                    '×',
                  ),
                ],
              )
            : null,
          !warnBannerDismissed.value && probeWarnings.value.length > 0
            ? h(
                'div',
                { class: 'shell__thin-banner shell__warn', 'data-testid': 'startup-warn-banner', role: 'status' },
                [
                  h(
                    'span',
                    { class: 'shell__warn-text' },
                    `能力探测告警：${probeWarnings.value
                      .map((r) => `${r.path}（${r.detail ?? 'warn'}）`)
                      .join('；')}`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'shell__warn-dismiss',
                      'aria-label': '关闭告警',
                      onClick: () => {
                        warnBannerDismissed.value = true
                      },
                    },
                    '×',
                  ),
                ],
              )
            : null,
          selected.value !== null
            ? h(ChatView, {
                ref: msgView,
                sessionId: selected.value.id,
                directory: selected.value.directory,
                subagent: (selectedSkeleton.value?.parentID ?? null) !== null,
                serverMerge: props.serverMerge,
                sessionTitle: selectedTitle.value,
                parentTitle: parentTitle.value,
                sessionAgent: selectedSkeleton.value?.agent ?? null,
                sessionModel: narrowSessionModel(selectedSkeleton.value?.model),
                sessionStatus: selectedStatus.value,
                providerError: providerError.value,
                sessionComposite: selectedComposite.value ?? null,
                topologyIncomplete: topologyIncomplete.value,
                questions: cards.questions.value,
                permissions: cards.permissions.value,
                pendingKeys: pendingKeys.value,
                actionErrors: cardErrors.value,
                staleNotice: staleNotice.value ? '该卡片已被处理，列表已刷新' : null,
                showLeftToggle: true,
                showRightToggle: true,
                // T10（#13）：分支许可（root 会话才可 fork）+ 编排反馈与分支落点。
                canFork: (selectedSkeleton.value?.parentID ?? null) === null,
                onToast: showToast,
                onForkCreated: (session: { id: string; directory: string }) => {
                  onSelectSession(session)
                  void recent.refresh()
                  showToast('已从该消息创建分支', 'success')
                },
                onToggleLeft: toggleLeft,
                onToggleRight: toggleRight,
                onQuestionReply: (card: QuestionEntry, answers: string[][]) => {
                  void actQuestionReply(card, answers)
                },
                onQuestionReject: (card: QuestionEntry) => {
                  void actQuestionReject(card)
                },
                onPermissionReply: (
                  card: PermissionEntry,
                  value: PermissionReplyValue,
                  message?: string,
                ) => {
                  void actPermissionReply(card, value, message)
                },
                onDismissStaleNotice: () => {
                  staleNotice.value = false
                },
                // 需求 2：子 agent 派发卡导航——directory 用 ChatView 传入的
                // 当前会话资源目录（子会话与父同目录是常态），复用左栏选择链。
                onSelectSubagent: (sessionId: string, directory: string) => {
                  onSelectSession({ id: sessionId, directory })
                },
              })
            : [
                // 空态同样保留常显左栏开关与右栏入口。
                h('header', { class: 'shell__topbar' }, [
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'shell__topbtn',
                      'aria-label': '切换左栏',
                      onClick: toggleLeft,
                    },
                    [h(IconMenu, { size: 24 })],
                  ),
                  h('span', { class: 'shell__topbar-title' }, APP_DISPLAY_NAME),
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'shell__topbtn',
                      'aria-label': '打开右栏',
                      onClick: toggleRight,
                    },
                    [h(IconInfo, { size: 24 })],
                  ),
                ]),
                // 空态（Wave 3 F4：Material `forum` + 引导文案）。
                h('div', { class: 'shell__placeholder' }, [
                  h(IconForum, { size: 24 }),
                  '从左侧选择一个会话',
                ]),
              ],
        ]),
        // desktop 右栏占轨（DOCKED），隐藏/卸载/浮窗态释放轨道；one 档为固定
        // 抽屉（不占轨）。is-collapsed/aria-hidden 仅 desktop 轨道语义（抽屉开合
        // 由 is-open 表达）。B2：pin 控件透传（浮窗态「固定」/dock 态「取消固定」，
        // AUTO_HIDDEN/HIDDEN 无按钮）。
        h(
          'div',
          {
            id: 'shell-pane-right', // 🟠3 手柄 aria-controls 锚点
            ref: (el: unknown) => {
              paneEls.right = (el as HTMLElement | null) ?? null
            },
            class: [
              'shell__right',
              layout.value === 'one' ? 'shell__right--drawer' : null,
              rightRailCollapsed ? 'is-collapsed' : null,
              layout.value === 'one' && rightOpen.value ? 'is-open' : null,
              rightFloatingNow || rightExit === 'float' ? 'shell__right--float' : null,
              rightExiting ? 'is-leaving' : null,
            ],
            // 🔴4（B6）one 档抽屉关闭即 inert+aria-hidden；desktop 档维持轨道语义。
            'aria-hidden':
              (layout.value === 'one' ? !rightOpen.value : rightRailCollapsed) ? 'true' : undefined,
            inert: (layout.value === 'one' ? !rightOpen.value : rightRailCollapsed) ? '' : undefined,
          },
          [
            h(RightPane, {
              sessionId: selected.value?.id ?? null,
              directory: selected.value?.directory ?? null,
              session: selectedSkeleton.value,
              sessionPageDegraded: recent.pageDegraded.value,
              messages: msgView.value?.sessionMessageSkeletons ?? [],
              contextMessages: msgView.value?.sessionMessages ?? [],
              providers: msgView.value?.modelProviders ?? [],
              contextUsage: msgView.value?.contextUsage ?? null,
              lastRequestTokens: msgView.value?.lastRequestTokens ?? null,
              todos: todos.value,
              pin: rightFloatingNow
                ? 'float'
                : layout.value === 'desktop' && panes.space.value.right.state === 'DOCKED'
                  ? 'dock'
                  : null,
              pinned: panes.pinnedRight.value,
              onTogglePin: () => {
                panes.togglePin()
              },
              onToast: showToast,
            }),
            // B4：右栏左缘拖拽手柄（desktop DOCKED 时渲染）。
            makeRailHandle('right'),
          ],
        ),
        toast.value !== null
          ? h('div', {
              class: ['shell__toast', `shell__toast--${toast.value.variant}`],
              role: 'status',
              'data-variant': toast.value.variant,
            }, toast.value.message)
          : null,
        h(SessionConfirmDialog, {
          open: confirmation.value !== null,
          action: confirmation.value?.action ?? 'archive',
          sessionName: confirmation.value?.session.title
            ?? confirmation.value?.session.id.slice(0, 8)
            ?? '',
          childCount: Math.max(0, (confirmation.value?.ids.length ?? 1) - 1),
          returnFocus: confirmation.value?.returnFocusEl ?? null,
          onClose: () => { confirmation.value = null },
          onConfirm: () => { void confirmSessionAction() },
        }),
        h(RenameDialog, {
          open: renameTarget.value !== null,
          initialTitle: renameTarget.value?.session.title ?? '',
          pending: renamePending.value,
          onConfirm: (title: string) => { void handleRenameConfirm(title) },
          onCancel: handleRenameCancel,
        }),
      ])
    }
  },
})

const phase = ref<Phase>('checking')
/** true while the startup chain is in flight (guards re-entry, disables button). */
const running = ref(false)
const health = ref<HealthResponse | null>(null)
const healthError = ref<string | null>(null)
const versionGate = ref<VersionGateResult | null>(null)
const probe = ref<ProbeOutcome | null>(null)
/** serverMerge 能力探测结果（health.features.serverMerge === true）。
 *  启动链重跑先复位；health 成功落地后按 features 判定，经 prop 下传 MessageView
 *  （useMessages opts.serverMerge 的数据源；缺省 false 等价现状）。 */
const serverMerge = ref(false)

/** P4：探测含 warn 时在 ready 态仍给出可关闭的告警条（HealthPanel 删除后
 *  的告警可见性承接——warn 不阻塞启动，但降级端点必须对用户可见）。 */
const warnBannerDismissed = ref(false)
const probeWarnings = computed(() =>
  (probe.value?.results ?? []).filter((r) => r.status === 'warn'),
)

/** P6（批次⑥ B）：health auxiliary 块（slimapi 4.11.0）投影——available=false
 *  即 DB 投影源降级（sessions/messages 系可能间歇 503 auxiliary_unavailable +
 *  Retry-After；useMessages 已按 Retry-After 自动退避）。缺省（旧响应无该块）
 *  视为可用，不展示。 */
const auxBannerDismissed = ref(false)
const auxiliaryDegraded = computed(() => health.value?.auxiliary?.available === false)

const isBusy = computed(() => running.value)

async function runStartup(): Promise<void> {
  if (running.value) return
  running.value = true
  phase.value = 'checking'
  health.value = null
  healthError.value = null
  versionGate.value = null
  probe.value = null
  warnBannerDismissed.value = false
  auxBannerDismissed.value = false
  serverMerge.value = false
  let modeDetected = false
  try {
    // 步骤 0：版本协商（v4-only；成功被 API 层缓存；失败不缓存，recheck 可重探）。
    await detectApiMode()
    modeDetected = true
    // 步骤 1：health + 版本门闩（wire=4）。
    health.value = await getHealth('')
    serverMerge.value = health.value.features.serverMerge === true
    const gate = checkVersionGate(health.value)
    versionGate.value = gate
    if (gate.status !== 'pass') {
      phase.value = 'gate-failed'
      return
    }
    // 步骤 2：能力探测（恒 ?v=4）。
    phase.value = 'probing'
    probe.value = await probeEndpoints('')
    phase.value = probe.value.ok ? 'ready' : 'probe-failed'
  } catch (error) {
    // 网络 / HTTP 错误一律 fail-closed：模式未定 → mode-failed；其后 → gate-failed。
    health.value = null
    const message =
      error instanceof ApiError && error.httpStatus > 0
        ? `${errorCopy(error)}（HTTP ${error.httpStatus}）`
        : errorCopy(error)
    if (!modeDetected) {
      healthError.value = `无法判定服务模式：${message}`
      phase.value = 'mode-failed'
      return
    }
    healthError.value = message
    if (error instanceof ApiError) {
      versionGate.value = versionGateFromApiError(error) ?? null
    }
    phase.value = 'gate-failed'
  } finally {
    running.value = false
  }
}

onMounted(() => {
  void runStartup()
})
</script>

<template>
  <main class="main-shell">
    <!-- SSE + 会话列表仅在 ready 挂载：门闩/探测 fail-closed 期间零连接零请求 -->
    <ReadyShell
      v-if="phase === 'ready'"
      :server-merge="serverMerge"
    />
    <!-- 非 ready：启动 loading / 失败页（自检诊断 + 重试；HealthPanel 已删，内联实现）。 -->
    <div v-else class="startup">
      <h1 class="startup__wordmark">oc-webui</h1>
      <p class="startup__phase" :data-phase="phase">{{ PHASE_LABELS[phase] }}</p>

      <div class="startup__header">
        <h2 class="startup__title">启动自检</h2>
        <button
          type="button"
          class="startup__recheck"
          :disabled="isBusy"
          @click="runStartup"
        >
          {{ isBusy ? '检测中…' : '重新检测' }}
        </button>
      </div>

      <p v-if="healthError" class="startup__error banner-error" role="alert">
        无法连接 sidecar：{{ healthError }}。请确认网络与 serve mount 配置后重试。
      </p>

      <h3 class="startup__subtitle">版本门闩</h3>
      <p
        v-if="versionGate"
        class="startup__gate"
        :class="versionGate.status === 'pass' ? 'startup__gate--pass' : 'startup__gate--fail'"
      >
        <strong>{{ versionGate.status === 'pass' ? 'PASS' : 'FAIL' }}</strong>
        <span>
          客户端 wire 版本 {{ versionGate.clientVersion }}<template
            v-if="versionGate.accepted && versionGate.accepted.length >= 2"
          >
            / sidecar 接受 {{ versionGate.accepted[0] }}–{{ versionGate.accepted[1] }}</template
          >
        </span>
        <span v-if="versionGate.reason" class="startup__gate-reason">{{ versionGate.reason }}</span>
      </p>
      <p v-else class="startup__muted">未获得版本信息</p>

      <h3 class="startup__subtitle">能力门闩（5 个加性端点）</h3>
      <p
        v-if="probe"
        class="startup__probe-summary"
        :class="probe.ok ? 'startup__probe-summary--ok' : 'startup__probe-summary--fail'"
      >
        {{ probe.ok ? 'PASS：全部 5 个加性端点可用' : 'FAIL：存在 404 thin_route_not_found（sidecar 版本过旧）' }}
      </p>
      <p v-else class="startup__muted">（尚未检测）</p>
      <ul v-if="probe" class="startup__probe-list">
        <li v-for="item in probe.results" :key="item.path" class="startup__probe-item">
          <span
            class="startup__badge"
            :class="`startup__badge--${item.status}`"
          >{{ item.status }}</span>
          <code class="startup__probe-path">{{ item.path }}</code>
          <span class="startup__muted">
            HTTP {{ item.httpStatus ?? '-' }}<template v-if="item.errorCode"> · {{ item.errorCode }}</template><template v-if="item.detail"> · {{ item.detail }}</template>
          </span>
        </li>
      </ul>
    </div>
  </main>
</template>

<style scoped>
.main-shell {
  height: 100dvh;
  background: var(--bg);
  color: var(--on-surface);
}

/* 启动 loading / 失败页（非 ready）。 */
.startup {
  max-width: 72rem;
  margin: 0 auto;
  padding: var(--sp-6);
}

.startup__wordmark {
  font-size: var(--fs-body);
  margin: 0 0 var(--sp-2);
}

.startup__phase {
  margin: 0 0 var(--sp-4);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

/* 启动自检诊断（内联自 HealthPanel，token 化）。 */
.startup__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
}

.startup__title {
  margin: 0;
  font-size: var(--fs-body);
}

.startup__recheck {
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--primary);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface);
}

.startup__recheck:disabled {
  opacity: var(--opacity-disabled);
}

/* 容器视觉由全局 .banner-error 提供（R6.1）。 */

.startup__subtitle {
  margin: var(--sp-4) 0 var(--sp-1);
  font-size: var(--fs-small);
  color: var(--on-surface);
}

.startup__muted {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

.startup__gate strong,
.startup__badge {
  display: inline-block;
  min-width: 3rem;
  padding: var(--sp-0) var(--sp-2);
  border-radius: var(--r-sm);
  font-size: var(--fs-caption);
  font-weight: var(--fw-semibold);
  color: var(--on-primary);
  text-align: center;
}

.startup__gate--pass strong,
.startup__badge--ok {
  color: var(--on-surface);
  background: var(--surface-container-high);
  border: 1px solid var(--outline-variant);
}

.startup__gate--fail strong,
.startup__badge--fail {
  background: var(--error);
}

.startup__badge--warn {
  color: var(--on-surface);
  background: var(--surface-container-high);
  border: 1px solid var(--outline-variant);
}

.startup__gate-reason {
  display: block;
  margin-top: var(--sp-1);
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}

.startup__probe-summary {
  margin: var(--sp-1) 0;
  font-size: var(--fs-small);
  font-weight: var(--fw-semibold);
}

.startup__probe-summary--ok {
  color: var(--state-success-fg);
}

.startup__probe-summary--fail {
  color: var(--error);
}

.startup__probe-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}

.startup__probe-item {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  font-size: var(--fs-small);
}

.startup__probe-path {
  font-size: var(--fs-caption);
}

/* ReadyShell 经 h() 渲染（无本 SFC scopeId），样式经 :deep() 穿透。 */

/* ---- 三栏外壳（§1.3） ---- */
:deep(.shell) {
  /* 轨道宽/抽屉宽/外壳最大宽度由 shellConstants.ts 单一来源驱动，
     通过 inline style 注入（见 ReadyShell SHELL_STYLE）。此处不硬编码。 */
  display: grid;
  height: 100dvh;
  background: var(--bg);
  /* 整体最大宽度由 --shell-max-width 驱动（shellConstants.SHELL_MAX_WIDTH）。 */
  width: min(100%, var(--shell-max-width));
  margin-inline: auto;
  /* 浮窗侧栏与浮窗遮罩（shell__left--float 等）以 shell 为定位锚。 */
  position: relative;
}

/* B2 统一 DESKTOP 模板：变量驱动流体轨。--shell-left-w/--shell-right-w 由
   求解器逐帧 inline 注入（0px = 该轨释放，中栏在剩余工作区内扩张居中）。
   B3a：@property 注册（style.css）后轨道变量可过渡——dock/undock 时轨宽
   200ms ease-out 动画；不支持 @property 的引擎此声明失效 = 瞬时切换（可
   接受降级，无 JS 检测；提交时机由栏内容 transitionend/rAF 兜底保证）。 */
:deep(.shell--desktop) {
  grid-template-columns: var(--shell-left-w, 0px) minmax(0, 1fr) var(--shell-right-w, 0px);
  transition:
    --shell-left-w var(--dur-base) var(--ease-out),
    --shell-right-w var(--dur-base) var(--ease-out);
}

/* B4 拖拽中抑制轨道过渡（跟手），pointerup 后恢复（回落到目标值动画收尾）。 */
:deep(.shell--desktop.is-dragging) {
  transition: none;
}

/* B4 拖拽手柄：贴边 6px 热区（左栏右缘 / 右栏左缘），hover/focus 可视 2px 线。
   手柄为栏内最后一个子元素，绝对定位不占内容流。 */
:deep(.shell__resize) {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 1;
  outline: none;
  touch-action: none;
}

:deep(.shell__left .shell__resize) {
  right: -3px; /* 跨栏缘居中，热区一半落在中栏侧便于命中 */
}

:deep(.shell__right .shell__resize) {
  left: -3px;
}

:deep(.shell__resize::after) {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: transparent;
  transition: background var(--dur-quick) var(--ease-out);
}

:deep(.shell__resize:hover::after),
:deep(.shell__resize:focus-visible::after),
:deep(.shell__resize:active::after) {
  background: var(--outline);
}

:deep(.shell--one) {
  grid-template-columns: minmax(0, 1fr);
}

:deep(.shell__left) {
  position: relative; /* B4：拖拽手柄绝对定位基准 */
  justify-self: stretch;
  min-height: 0;
  box-sizing: border-box;
  border-inline-end: 1px solid var(--outline-variant);
  background: var(--surface);
}

:deep(.shell__right) {
  position: relative; /* B4：拖拽手柄绝对定位基准 */
  justify-self: stretch;
  min-height: 0;
  box-sizing: border-box;
  border-inline-start: 1px solid var(--outline-variant);
  background: var(--surface);
}

/* Pane 显式固定列位：即使左/右栏 display:none 移出网格流，
   自动放置也不会把中栏挤进侧栏轨道——中栏永远占第 2 轨、水平居中。
   栏宽随轨道拉伸（stretch），流体轨宽由 grid 模板变量决定。 */
:deep(.shell--desktop .shell__left) {
  grid-column: 1;
}

:deep(.shell--desktop .shell__right) {
  grid-column: 3;
}

:deep(.shell--desktop .shell__center) {
  grid-column: 2;
}

/* 宽屏栏收起直接隐藏（不滑出视口，避免产生页面级滚动条）；轨道同时释放
   （--shell-*-w 0px，模板变量口径）。B3a：display:none/inert 由 JS 在
   transitionend 提交（见 railExit），退场期间栏以 is-leaving 淡出。 */
:deep(.shell--desktop .shell__left.is-collapsed),
:deep(.shell--desktop .shell__right.is-collapsed) {
  display: none;
}

/* B3a 栏内容编排：dock 进场 = display:none ↔ 轨道恢复时 keyframes 触发
   （轨道先展开 200ms，内容延迟 60ms 淡入 160ms）；undock 出场 = is-leaving
   即时淡出（无延迟）。进场选择器排除退场/浮窗形态，避免互相截断。 */
:deep(.shell--desktop .shell__left:not(.is-collapsed):not(.is-leaving):not(.shell__left--float)),
:deep(.shell--desktop .shell__right:not(.is-collapsed):not(.is-leaving):not(.shell__right--float)) {
  animation: shell-rail-in var(--dur-quick) var(--ease-out) var(--delay-rail-in);
}

@keyframes shell-rail-in {
  from {
    opacity: 0;
  }
}

:deep(.shell--desktop .shell__left.is-leaving),
:deep(.shell--desktop .shell__right.is-leaving) {
  transition: opacity var(--dur-quick) var(--ease-out);
  opacity: 0;
}

/* 浮窗遮罩：浮窗面（--z-modal）之下、轨道内容之上。B3a：160ms 淡入/淡出
   （关闭时 is-leaving，提交后卸载）。 */
:deep(.shell__float-scrim) {
  position: absolute;
  inset: 0;
  z-index: var(--z-popover);
  background: var(--scrim);
  animation: shell-scrim-in var(--dur-quick) var(--ease-out);
  transition: opacity var(--dur-quick) var(--ease-out);
}

@keyframes shell-scrim-in {
  from {
    opacity: 0;
  }
}

:deep(.shell__float-scrim.is-leaving) {
  opacity: 0;
}

/* 空间不足被 auto 折叠的侧栏：点击开关 → 向内临时浮窗（浮窗态不加 is-collapsed）。
   浮窗是 overlay（不占轨），宽度取两侧上限常量（--shell-*-float-w）。
   B3a：进场 translateX(±16px)→0 + opacity 200ms ease-out；关闭反向退场
   （is-leaving 保持浮窗形态到 transitionend 提交）。 */
:deep(.shell__left--float) {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: var(--z-modal);
  width: var(--shell-left-float-w);
  max-width: 92%;
  background: var(--surface-c-low);
  box-shadow: var(--elev-2);
  animation: shell-float-in-left var(--dur-base) var(--ease-out);
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out);
}

:deep(.shell__right--float) {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  z-index: var(--z-modal);
  width: var(--shell-right-float-w);
  max-width: 92%;
  background: var(--surface-c-low);
  box-shadow: var(--elev-2);
  animation: shell-float-in-right var(--dur-base) var(--ease-out);
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out);
}

@keyframes shell-float-in-left {
  from {
    opacity: 0;
    transform: translateX(-16px);
  }
}

@keyframes shell-float-in-right {
  from {
    opacity: 0;
    transform: translateX(16px);
  }
}

:deep(.shell__left--float.is-leaving) {
  opacity: 0;
  transform: translateX(-16px);
}

:deep(.shell__right--float.is-leaving) {
  opacity: 0;
  transform: translateX(16px);
}

:deep(.shell__center) {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

/* 抽屉（one 档双侧）：200ms ease-out，遮罩 var(--scrim)。 */
:deep(.shell__left--drawer),
:deep(.shell__right--drawer) {
  position: fixed;
  top: 0;
  bottom: 0;
  z-index: var(--z-drawer);
  background: var(--surface-c-low);
  box-shadow: var(--elev-2);
  transition: transform var(--dur-base) ease-out;
}

:deep(.shell__left--drawer) {
  left: 0;
  /* 宽度由 --drawer-left-width 驱动（shellConstants DRAWER_LEFT/DRAWER_LEFT_VW）。 */
  width: var(--drawer-left-width);
  transform: translateX(-100%);
}

:deep(.shell__right--drawer) {
  right: 0;
  /* 宽度由 --drawer-right-width 驱动（shellConstants DRAWER_RIGHT/DRAWER_RIGHT_VW）。 */
  width: var(--drawer-right-width);
  transform: translateX(100%);
}

:deep(.shell__left--drawer.is-open),
:deep(.shell__right--drawer.is-open) {
  transform: translateX(0);
}

:deep(.shell__overlay) {
  position: fixed;
  inset: 0;
  z-index: var(--z-pane);
  background: var(--scrim);
}

/* one 档顶栏：抽屉按钮移顶栏两侧（空态 topbar 兜底入口）。 */
:deep(.shell__topbar) {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: 48px;
  padding: 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
}

:deep(.shell__topbar-title) {
  flex: 1;
  text-align: center;
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
}

:deep(.shell__topbtn) {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--r-pill);
  font-size: var(--icon-sm);
  color: var(--on-surface-variant);
}

:deep(.shell__topbtn:hover) {
  background: var(--surface-c);
}

/* 中栏细横幅共享基类（R6.5 三胞胎合并）：reconnect / cards-sync / warn 三处复用。
 * 虚线 = 断连/同步恢复态；warn 另覆写为实线。 */
:deep(.shell__thin-banner) {
  flex: none;
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
  border-bottom: 1px dashed var(--state-warning-fg);
  background: var(--surface-c-low);
}

/* 启动告警横幅：基类上叠 flex 布局 + 实线下边框。 */
:deep(.shell__warn) {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  border-bottom-style: solid;
}

:deep(.shell__warn-text) {
  flex: 1;
  min-width: 0;
}

:deep(.shell__warn-dismiss) {
  flex: none;
  border: none;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: var(--fs-body);
  line-height: var(--lh-none);
  padding: 0 var(--sp-1);
}

:deep(.shell__placeholder) {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  color: var(--on-surface-variant);
  font-size: var(--fs-body);
}

/* 右栏（P3 起由 RightPane 自带背景/边框填充，MainShell 只提供容器高度）。 */
:deep(.right-pane) {
  height: 100%;
}

/* 轻量 toast（#12：顶部居中，避让顶部工具栏）。 */
:deep(.shell__toast) {
  position: fixed;
  top:56px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--z-toast);
  padding: var(--sp-2) var(--sp-4);
  border-radius: var(--r-pill);
  background: var(--toast-bg);
  color: var(--toast-fg);
  font-size: var(--fs-small);
  text-align: center;
  max-width: min(92vw, 480px);
  box-shadow: var(--elev-1);
  /* B3：toast 入场 slide-up + fade（保持 -50% 水平居中） */
  animation: toast-in var(--dur-base) var(--ease-out);
}

@keyframes toast-in {
  from {
    opacity: 0;
    transform: translate(-50%, 8px);
  }
}

:deep(.shell__toast--success) {
  background: var(--toast-success-container);
  color: var(--state-success-fg);
}

:deep(.shell__toast--warning) {
  background: var(--toast-warning-container);
  color: var(--state-warning-fg);
}

:deep(.shell__toast--error) {
  background: var(--toast-error-container);
  color: var(--error);
}
</style>

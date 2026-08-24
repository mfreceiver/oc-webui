// useRightPane（redesign §4）：右栏跨组件联动状态——模块级单例。
//
// 职责：
//  1) tab 状态（files / diff / context），RightPane tab 条与 openFile 联动共享；
//  2) openFile({directory,path})：中栏 markdown 文件链接点击或任意组件请求
//     → 切到 files tab 并投递打开请求（FilesTab watch / onMounted 消费）；
//  3) 右栏 tab 路由家族判定（缺陷1）：tab 桥（useWorkspaceRightPaneRoute）在
//     tab 切换 / openFile 时 replace 到同会话的 session-* 子路由，这类「会话内
//     导航」由本模块集中识别，供 WorkspaceView 的 route watch 排除——避免点击
//     右栏 tab 反而把浮窗右栏收掉。
import { ref, type Ref } from 'vue'
export type RightPaneTab = 'files' | 'diff' | 'context'
export type TokenStreamStatus = 'idle' | 'connecting' | 'connected' | 'error'

/** token 流诊断快照（ChatView defineExpose；批次 4 左栏连接浮窗的数据源）。 */
export interface TokenStreamDiagnostics {
  status: TokenStreamStatus
  heartbeatCount: number
  lastEventAt: number | null
}

export interface FileOpenRequest {
  directory: string
  path: string
}

/**
 * 右栏 tab 对应的路由 name 家族（router/index.ts 的 session-* 子路由）。
 * 与 useWorkspaceRightPaneRoute 的 ROUTE_BY_TAB 镜像——改路由名须同步两处。
 */
export const RIGHT_PANE_TAB_ROUTE_NAMES: ReadonlySet<string> = new Set([
  'session-chat',
  'session-context',
  'session-files',
  'session-diff',
])

/** 路由导航快照（name + sessionId 足以判定「会话内右栏 tab 导航」）。 */
export interface RouteNavSnapshot {
  name?: unknown
  sessionId?: unknown
}

/**
 * 判断路由变更是否为「右栏 tab 桥自发的会话内导航」：前后路由 name 均属于
 * 右栏 tab 家族且 sessionId 未变（tab 切换只改 name；openFile 只改 query.path）。
 * 此类导航不应触发浮窗收回（缺陷1）；其余（换会话/进出工作区）视为真实导航。
 */
export function isRightPaneTabNavigation(prev: RouteNavSnapshot, next: RouteNavSnapshot): boolean {
  const prevName = typeof prev.name === 'string' ? prev.name : ''
  const nextName = typeof next.name === 'string' ? next.name : ''
  return (
    RIGHT_PANE_TAB_ROUTE_NAMES.has(prevName) &&
    RIGHT_PANE_TAB_ROUTE_NAMES.has(nextName) &&
    prev.sessionId === next.sessionId
  )
}

const tab: Ref<RightPaneTab> = ref('context')
const fileRequest: Ref<FileOpenRequest | null> = ref(null)

export function useRightPane(): {
  tab: Ref<RightPaneTab>
  fileRequest: Ref<FileOpenRequest | null>
  setTab: (next: RightPaneTab) => void
  openFile: (target: FileOpenRequest) => void
} {
  function setTab(next: RightPaneTab): void {
    tab.value = next
  }

  /** §4.1：联动右栏打开文件——切 files tab + 投递请求（新对象引用保证重复点击同文件也触发）。 */
  function openFile(target: FileOpenRequest): void {
    fileRequest.value = { directory: target.directory, path: target.path }
    tab.value = 'files'
  }

  return { tab, fileRequest, setTab, openFile }
}

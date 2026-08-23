// useRightPane（redesign §4）：右栏跨组件联动状态——模块级单例。
//
// 职责：
//  1) tab 状态（files / diff / context），RightPane tab 条与 openFile 联动共享；
//  2) openFile({directory,path})：中栏 markdown 文件链接点击或任意组件请求
//     → 切到 files tab 并投递打开请求（FilesTab watch / onMounted 消费）。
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

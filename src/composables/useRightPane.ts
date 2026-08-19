// useRightPane（redesign §4）：右栏跨组件联动状态——模块级单例。
//
// 职责：
//  1) tab 状态（files / diff / context），RightPane tab 条与 openFile 联动共享；
//  2) openFile({directory,path})：中栏 markdown 文件链接点击（§4.1，flag 开启时）
//     或任意组件请求 → 切到 files tab 并投递打开请求（FilesTab watch 消费）；
//  3) diffFilePaths：DiffTab 展开 info_summary_diffs 后把文件路径共享给
//     useSessionFiles（§4.1 聚合来源 ④「diff 展开结果路径，与 DiffTab 共享」）。
import { ref, type Ref } from 'vue'
import type { TokenStreamStatus } from './useTokenStream'

export type RightPaneTab = 'files' | 'diff' | 'context'

/** token 流诊断快照（ChatView defineExpose → MainShell → ContextTab，§4.3 连接状态卡）。 */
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
const diffFilePaths: Ref<string[]> = ref([])

export function useRightPane(): {
  tab: Ref<RightPaneTab>
  fileRequest: Ref<FileOpenRequest | null>
  diffFilePaths: Ref<string[]>
  setTab: (next: RightPaneTab) => void
  openFile: (target: FileOpenRequest) => void
  setDiffPaths: (paths: string[]) => void
} {
  function setTab(next: RightPaneTab): void {
    tab.value = next
  }

  /** §4.1：联动右栏打开文件——切 files tab + 投递请求（新对象引用保证重复点击同文件也触发）。 */
  function openFile(target: FileOpenRequest): void {
    fileRequest.value = { directory: target.directory, path: target.path }
    tab.value = 'files'
  }

  function setDiffPaths(paths: string[]): void {
    diffFilePaths.value = paths
  }

  return { tab, fileRequest, diffFilePaths, setTab, openFile, setDiffPaths }
}

/**
 * 目录列表 composable（F-016：自 useSessionList 剥离的目录最小面）。
 *
 * 持有：/directories 权威列表 + pending/loaded/failed 显式状态
 * （rev-sgpt B5b 终审 F4：directories 数组本身无法区分「初始 []」「失败后的
 * []」与「成功空列表」——收藏组精确空组判定必须以显式状态为准）。
 *
 * SSE 驱动（由上层接线，MainShell）：
 *  - onResync()：server.connected（SSE 建连/重连）与 resync 帧 → 节流全量
 *    恢复（仅目录端点；会话/状态恢复由 useRecentSessions 与消息视图各自
 *    负责——useSessionList 时代的全局会话列表/水位/digest 机制产物零消费，
 *    已随 F-016 退役）。
 *  - digest 帧不设入口：useSessionList.onDigest 从不触发目录端点刷新（其
 *    scheduleRecovery('status') 只刷新 /status 表）；sid→directory 缓存由
 *    useRecentSessions 的骨架精拉（recordSidDirectory）独立回填，帧携带
 *    directory 时该路径优先取帧值，本 composable 无需介入。
 *
 * 竞态防护：loadDirectories 自增 seq（F7 同款），快速连续刷新时旧响应丢弃。
 */
import { onScopeDispose, ref, type Ref } from 'vue'
import { getDirectories } from '../api/endpoints'
import type { DirectoryEntry } from '../api/protocol'

/** resync/server.connected 恢复节流窗口（沿用 useSessionList 5s trailing 同款）。 */
const RECOVERY_THROTTLE_MS = 5_000

export interface UseDirectoriesReturn {
  directories: Ref<DirectoryEntry[]>
  /**
   * /directories 权威状态（rev-sgpt B5b 终审 F4）：pending/loaded/failed——
   * 收藏组精确空组判定的显式依据（pending/failed → 统一 unknown）。
   */
  directoriesState: Ref<'pending' | 'loaded' | 'failed'>
  /** 手动重拉目录（刷新重试）；seq 守卫内联。 */
  loadDirectories(): Promise<void>
  /** SSE server.connected / resync 帧入口：节流恢复（重拉目录）。 */
  onResync(): void
}

export function useDirectories(): UseDirectoriesReturn {
  const directories = ref<DirectoryEntry[]>([])
  const directoriesState = ref<'pending' | 'loaded' | 'failed'>('pending')
  /** F7：独立 seq——快速连续刷新时旧响应不得覆盖新结果。 */
  let dirsSeq = 0
  /** 节流窗口挂起句柄；null = 无待执行动作。 */
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null

  async function loadDirectories(): Promise<void> {
    const seq = ++dirsSeq
    try {
      const dirs = await getDirectories()
      if (seq !== dirsSeq) return
      directories.value = dirs
      directoriesState.value = 'loaded'
    } catch {
      // 目录数据失败不阻塞其余视图；切换器呈现空态，重试可再拉。
      // F4：失败显式落状态（directories 保持旧值，但权威性已失——空组判定
      // 须回退 unknown，不得把旧数据当作精确依据）。
      if (seq === dirsSeq) directoriesState.value = 'failed'
    }
  }

  /**
   * 节流恢复调度（trailing 合并——窗口内多次 onResync 只执行一次重拉）。
   * 与 useRecentSessions 的恢复窗口各自独立（原 useSessionList 的
   * 'full'>'status' 共用窗口随会话列表机制一并退役）。
   */
  function onResync(): void {
    if (recoveryTimer !== null) return // 已在窗口内 → 合并
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null
      void loadDirectories()
    }, RECOVERY_THROTTLE_MS)
  }

  onScopeDispose(() => {
    if (recoveryTimer !== null) clearTimeout(recoveryTimer)
  })

  // 创建即冷启动拉取（本 composable 只在 ready 门控内创建，见 MainShell）。
  void loadDirectories()

  return {
    directories,
    directoriesState,
    loadDirectories,
    onResync,
  }
}

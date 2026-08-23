/**
 * skeletonFetchCache（changed-refinement 任务 1）：单会话 skeleton 精拉的
 * 共享去重层——现役唯一消费者为 MainShell 的单查兜底（会话详情精拉，
 * MainShell.vue:445）。useRecentSessions 的 digest changed 定向刷新已改走
 * §18 批量端点 postSessionDetails（useSessionList 消费方此前已随 F-016 退役）。
 *
 * 动机（changed-refinement-plan 已清理，见 git history §3，历史背景）：wire=4 下 digest 帧
 * 恒带 changed（契约 §7.2），两个 store 对同一帧的重复单查必须合并为一次
 * 网络请求；digest 风暴下同 sid 连续帧在短 TTL 窗口内不重复打网。
 *
 * 语义：
 * - **in-flight 合并**：同 sid 并发调用共享同一 Promise（只发一次网络；
 *   directory 以首调用者为准——两 store 的 directory 均源自 digest 帧 /
 *   sidDirectoryCache，一致性风险可接受，方案 §3 任务 1 明确豁免）。
 * - **成功短 TTL ≈1s**：resolve 后 1s 内的后续调用直接命中缓存结果。
 * - **失败不缓存**：reject 即清在途条目，下次调用重新打网（不把瞬时失败
 *   粘住；调用方各自的 404/隔离/兜底语义不受影响）。
 *
 * 模块级单例（会话内跨组件共享，sidDirectoryCache 同款模式）；上限截断防
 * 无界增长（FIFO 淘汰足够——1s TTL 下条目天然短命）。
 */

import { getSessionSkeleton } from '../api/endpoints'
import type { SessionSkeleton } from '../api/protocol'

/** 成功结果缓存窗口：同帧双查合并 + digest 风暴去重的最小充分窗口。 */
const SKELETON_TTL_MS = 1_000
/** settled 条目数硬上限（FIFO；正常流量远达不到，防御性截断）。 */
const MAX_ENTRIES = 500

/** 在途 Promise（同 sid 并发合并；结算即清——成功转 settled，失败直接蒸发）。 */
const inflight = new Map<string, Promise<SessionSkeleton>>()
/** 成功结果短 TTL 缓存（失败永不进入）。 */
const settled = new Map<string, { skeleton: SessionSkeleton; expiresAt: number }>()

/**
 * 经共享层的单会话 skeleton 精拉。并发同 sid 合并、成功短 TTL、失败不缓存；
 * reject 原样透传（调用方按各自 404→移除 / 隔离失败 / 全量兜底语义处理）。
 */
export function fetchSessionSkeletonCached(sid: string, directory: string): Promise<SessionSkeleton> {
  const hit = settled.get(sid)
  if (hit !== undefined) {
    if (hit.expiresAt > Date.now()) return Promise.resolve(hit.skeleton) // TTL 命中
    settled.delete(sid) // 过期 → 重新打网
  }
  const existing = inflight.get(sid)
  if (existing !== undefined) return existing // 在途合并（首调用者的 directory）
  const promise: Promise<SessionSkeleton> = getSessionSkeleton(sid, { directory }).then(
    (skeleton) => {
      inflight.delete(sid)
      settled.set(sid, { skeleton, expiresAt: Date.now() + SKELETON_TTL_MS })
      if (settled.size > MAX_ENTRIES) {
        const oldest = settled.keys().next().value
        if (oldest !== undefined) settled.delete(oldest)
      }
      return skeleton
    },
    (err: unknown) => {
      inflight.delete(sid) // 失败不缓存
      throw err
    },
  )
  inflight.set(sid, promise)
  return promise
}

/** 测试隔离用：清空缓存（含在途合并条目）。 */
export function clearSkeletonFetchCache(): void {
  inflight.clear()
  settled.clear()
}

import type { MessageSkeleton } from '../api/protocol'

/**
 * OBS-1（liveClosure coalescer 提取）：
 * 从 useMessages 抽出的极窄 coalescer —— 仅负责 liveClosure `/full` 读的
 * same-key trailing 合并与 cross-key 即时取代语义。不带 UI/会话状态。
 * 时刻契约（与提取前原实现一致）：**epoch 在触发时捕获**——作为合并键
 * （epoch+messageID 双键）与结算闸（结算时 epoch 漂移整包作废）；
 * **session/directory 在真正发起读时读取**（触发时不快照）。调用方
 * （useMessages）保留 adoptLiveClosureFull 等落地语义与生命周期边界。
 */

interface LiveClosureKey {
  /** 发起时的会话代次；结算时与 currentEpoch() 不一致则整包作废（null）。 */
  epoch: number
  messageID: string
}

interface LiveClosureTrailing extends LiveClosureKey {
  resolve: (value: MessageSkeleton | null) => void
}

export interface UseLiveClosureOptions {
  /** 当前会话代次（reset/切换会自增）；触发时捕获为合并键与结算闸。 */
  currentEpoch: () => number
  /** 真正发读时读取当前 sessionID（触发时不快照）。 */
  currentSessionID: () => string
  /** 真正发读时读取当前目录解析结果（触发时不快照）。 */
  resolveDirectory: () => string
  /** /full 读原语（注入 getMessageFull，便于单测）。 */
  readFull: (sessionID: string, messageID: string, directory?: string) => Promise<MessageSkeleton>
}

export interface UseLiveClosureReturn {
  fetchFullForLiveClosure: (messageID: string) => Promise<MessageSkeleton | null>
  cancelLiveClosure: () => void
}

export function useLiveClosure(options: UseLiveClosureOptions): UseLiveClosureReturn {
  const { currentEpoch, currentSessionID, resolveDirectory, readFull } = options

  let flight: LiveClosureKey | null = null
  let trailing: LiveClosureTrailing | null = null

  function runRead(mine: LiveClosureKey): Promise<MessageSkeleton | null> {
    flight = mine
    return readFull(currentSessionID(), mine.messageID, resolveDirectory())
      .then((full) => (mine.epoch === currentEpoch() ? full : null))
      .catch(() => null)
      .finally(() => {
        // identity 检查：cross-key 取代/取消后，旧 owner 的 finally 绝不清新 owner。
        if (flight !== mine) return
        flight = null
        const pending = trailing
        if (pending === null) return
        trailing = null
        // 只补发一次 latest trailing；epoch 已漂移的尾随直接 null（不重发旧会话读）。
        if (pending.epoch !== currentEpoch()) {
          pending.resolve(null)
          return
        }
        void runRead(pending).then(
          (value) => pending.resolve(value),
          () => pending.resolve(null),
        )
      }) as Promise<MessageSkeleton | null>
  }

  function fetchFullForLiveClosure(messageID: string): Promise<MessageSkeleton | null> {
    const mine: LiveClosureKey = { epoch: currentEpoch(), messageID }
    const current = flight
    if (current !== null && current.epoch === mine.epoch && current.messageID === mine.messageID) {
      // same key（epoch+messageID 双键）：owner 在途 → 本次调用成为 trailing；
      // 旧 trailing 立即 null。epoch 已漂移的旧 owner 不构成 same key。
      const previous = trailing
      const promise = new Promise<MessageSkeleton | null>((resolve) => {
        trailing = { ...mine, resolve }
      })
      previous?.resolve(null)
      return promise
    }
    // cross key（或 owner 空闲）：立即发新读；旧 trailing（若有）立即 null。
    trailing?.resolve(null)
    trailing = null
    return runRead(mine)
  }

  function cancelLiveClosure(): void {
    trailing?.resolve(null)
    trailing = null
    flight = null
  }

  return { fetchFullForLiveClosure, cancelLiveClosure }
}

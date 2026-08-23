/**
 * turn 边沿状态机（v3-traffic-plan 已清理，见 git history T4）。
 *
 * 模块单例。从 digest 帧提取 turnIncarnation/turn/messageID，构造 open→idle 耗时。
 *
 * openTurn[sid] watermark 单调（仅 (incarnation,turn) 前进时开新边沿；
 * 同 (inc,turn) 重复 busy 不重置 startedAt；迟到旧 busy 丢弃）。
 * idle 帧必须匹配当前 open turn；关闭结果存 closedTurns（key = `${sid}\0${messageID}`；
 * digest 无 messageID → 不入表）。
 * 非有限时间戳、负耗时 → 丢弃。
 * reset() 清 open 留 closed；dispose() 全清。
 */

import type { DigestPayload } from '../api/protocol'

interface OpenTurn {
  incarnation: number
  turn: number
  startedAt: number
  messageID?: string
}

interface ClosedTurn {
  startedAt: number
  endedAt: number
  durationMs: number
  incarnation?: number
  turn?: number
}

const openTurns: Record<string, OpenTurn> = {}
const closedTurns: Record<string, ClosedTurn> = {}
const watermarks: Record<string, string> = {} // sid → `${incarnation}\0${turn}`

/**
 * 解析 payload.turnIncarnation 与 payload.turn 为有限数值。
 * 任一非有限 → null。
 */
function parseTurn(payload: DigestPayload): { incarnation: number; turn: number } | null {
  const inc = payload.turnIncarnation
  const t = payload.turn
  if (typeof inc !== 'number' || !Number.isFinite(inc)) return null
  if (typeof t !== 'number' || !Number.isFinite(t)) return null
  return { incarnation: inc, turn: t }
}

/**
 * 解析 payload.updatedAt 为有限数值（毫秒级时间戳）。
 * 非有限 → null。
 */
function parseTime(updatedAt: unknown): number | null {
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null
  return updatedAt
}

/**
 * 格式化耗时：<1min → Xs；<1h → XmYs；否则 → XhYmZs。
 */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return `${minutes}m${seconds}s`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  return `${hours}h${remMinutes}m${seconds}s`
}

/**
 * 处理 digest 帧中的 turn 边沿。
 * busy → 开/维持 openTurn；idle → 关 openTurn → 入 closedTurns。
 */
export function onDigestTurnEdge(payload: DigestPayload): void {
  const sid = payload.sessionID
  if (typeof sid !== 'string' || sid === '') return

  const turn = parseTurn(payload)
  if (turn === null) return

  const watermark = watermarks[sid]
  const candidateKey = `${turn.incarnation}\0${turn.turn}`
  const isNewer = watermark === undefined || candidateKey > watermark

  if (payload.status === 'busy') {
    if (!isNewer) {
      // 迟到/重复 busy → 丢弃（不重置 startedAt）
      return
    }
    // 新边沿或前进
    openTurns[sid] = {
      incarnation: turn.incarnation,
      turn: turn.turn,
      startedAt: parseTime(payload.updatedAt) ?? Date.now(),
      messageID: typeof payload.messageID === 'string' && payload.messageID !== '' ? payload.messageID : undefined,
    }
    watermarks[sid] = candidateKey
    return
  }

  if (payload.status === 'idle') {
    // idle 帧必须匹配当前 open turn
    const open = openTurns[sid]
    if (open === undefined) return // 无 open turn → 忽略（idle 重放）
    if (open.incarnation !== turn.incarnation || open.turn !== turn.turn) return // 不匹配 → 忽略

    const messageID = typeof payload.messageID === 'string' && payload.messageID !== '' ? payload.messageID : undefined
    if (messageID === undefined) return // digest 无 messageID → 不入表

    const endedAt = parseTime(payload.updatedAt)
    if (endedAt === null) return // 非有限时间戳 → 丢弃

    const durationMs = endedAt - open.startedAt
    if (durationMs <= 0 || !Number.isFinite(durationMs)) return // 负/非有限耗时 → 丢弃

    const key = `${sid}\0${messageID}`
    closedTurns[key] = {
      startedAt: open.startedAt,
      endedAt,
      durationMs,
      incarnation: turn.incarnation,
      turn: turn.turn,
    }
    delete openTurns[sid]
    return
  }

  // 其他 status（非 busy/idle）→ 不处理
}

/**
 * 查 closedTurns 表。精确匹配 (sid, messageID)。
 * 无匹配 → null。
 */
export function getClosedTurn(sid: string, messageID: string): ClosedTurn | null {
  const key = `${sid}\0${messageID}`
  return closedTurns[key] ?? null
}

/**
 * 重置：清 openTurns（closedTurns 保留）。可选 sid 前缀。
 */
export function resetTurnEdges(sidPrefix?: string): void {
  if (sidPrefix === undefined) {
    for (const sid of Object.keys(openTurns)) {
      delete openTurns[sid]
    }
    return
  }
  for (const sid of Object.keys(openTurns)) {
    if (sid.startsWith(sidPrefix)) {
      delete openTurns[sid]
      delete watermarks[sid]
    }
  }
}

/**
 * 完全销毁：清 openTurns + closedTurns + watermarks。
 */
export function disposeTurnEdges(): void {
  for (const sid of Object.keys(openTurns)) {
    delete openTurns[sid]
  }
  for (const key of Object.keys(closedTurns)) {
    delete closedTurns[key]
  }
  for (const sid of Object.keys(watermarks)) {
    delete watermarks[sid]
  }
}

/** 仅供测试：清空所有状态。 */
export function clearTurnEdgesForTest(): void {
  disposeTurnEdges()
}

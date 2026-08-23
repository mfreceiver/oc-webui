/**
 * useTurnEdges 测试（v3-traffic-plan 已清理，见 git history T4）。
 *
 * T4-C1：状态机单测——重复 busy 不重置 start；迟到旧 busy 丢弃；idle 匹配当前 turn 才关；
 * idle 重放（无 open turn）忽略；非有限/负耗时丢弃；跨 sid 隔离；reset 清 open 留 closed。
 */

import { describe, expect, it, beforeEach } from 'vitest'
import {
  onDigestTurnEdge,
  getClosedTurn,
  resetTurnEdges,
  disposeTurnEdges,
  clearTurnEdgesForTest,
  formatDuration,
} from './useTurnEdges'

function digest(overrides: Record<string, unknown> = {}) {
  return {
    sessionID: 's1',
    directory: '/p/alpha',
    updatedAt: 1000,
    turnIncarnation: 1,
    turn: 1,
    status: 'busy',
    messageID: 'm1',
    ...overrides,
  } as any
}

describe('useTurnEdges', () => {
  beforeEach(() => {
    clearTurnEdgesForTest()
  })

  describe('T4-C1 状态机', () => {
    it('busy → 开 openTurn；idle（匹配 + messageID）→ 关入 closedTurns', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle' }))

      const closed = getClosedTurn('s1', 'm1')
      expect(closed).not.toBeNull()
      expect(closed!.durationMs).toBe(4000)
      expect(closed!.startedAt).toBe(1000)
      expect(closed!.endedAt).toBe(5000)
      expect(closed!.incarnation).toBe(1)
      expect(closed!.turn).toBe(1)
    })

    it('重复 busy（同 incarnation,turn）不重置 startedAt', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 2000, status: 'busy' })) // 同 (1,1)，不重置
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle' }))

      const closed = getClosedTurn('s1', 'm1')
      expect(closed).not.toBeNull()
      // startedAt 仍是 1000（非 2000）
      expect(closed!.durationMs).toBe(4000)
    })

    it('迟到旧 busy（watermark 更低）→ 丢弃', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' })) // (1,1) → 开
      onDigestTurnEdge(digest({ updatedAt: 2000, turnIncarnation: 1, turn: 2, status: 'busy' })) // (1,2) → 前进
      // 迟到旧 (1,1)
      onDigestTurnEdge(digest({ updatedAt: 3000, status: 'busy' }))

      // idle 匹配 (1,2)
      onDigestTurnEdge(digest({ updatedAt: 5000, turnIncarnation: 1, turn: 2, status: 'idle', messageID: 'm2' }))

      // m1 应无记录（旧 (1,1) 被丢弃后 idle 也不匹配）
      expect(getClosedTurn('s1', 'm1')).toBeNull()
      // m2 有记录
      expect(getClosedTurn('s1', 'm2')).not.toBeNull()
    })

    it('idle 不匹配当前 openTurn → 忽略', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' })) // open (1,1)
      // idle (1,2) — 不匹配 open (1,1)
      onDigestTurnEdge(digest({ updatedAt: 5000, turnIncarnation: 1, turn: 2, status: 'idle', messageID: 'm1' }))

      expect(getClosedTurn('s1', 'm1')).toBeNull()
    })

    it('idle 重放（无 open turn）→ 忽略', () => {
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle', messageID: 'm1' }))
      expect(getClosedTurn('s1', 'm1')).toBeNull()
    })

    it('digest 无 messageID → idle 不入 closedTurns', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle', messageID: undefined }))

      expect(getClosedTurn('s1', '')).toBeNull()
    })

    it('非有限时间戳 → idle 丢弃', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: Infinity, status: 'idle', messageID: 'm1' }))

      expect(getClosedTurn('s1', 'm1')).toBeNull()
    })

    it('负耗时 → idle 丢弃', () => {
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'busy' })) // startedAt=5000
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'idle', messageID: 'm1' })) // endedAt=1000 → 负耗时

      expect(getClosedTurn('s1', 'm1')).toBeNull()
    })

    it('跨 sid 隔离', () => {
      onDigestTurnEdge(digest({ sessionID: 's1', updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ sessionID: 's2', updatedAt: 2000, status: 'busy' }))

      onDigestTurnEdge(digest({ sessionID: 's1', updatedAt: 5000, status: 'idle', messageID: 'm1' }))

      expect(getClosedTurn('s1', 'm1')).not.toBeNull()
      expect(getClosedTurn('s2', 'm1')).toBeNull()

      onDigestTurnEdge(digest({ sessionID: 's2', updatedAt: 6000, status: 'idle', messageID: 'm2' }))
      expect(getClosedTurn('s2', 'm2')).not.toBeNull()
    })

    it('reset 清 open 留 closed', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle', messageID: 'm1' }))

      expect(getClosedTurn('s1', 'm1')).not.toBeNull()

      resetTurnEdges()

      // closed 仍在
      expect(getClosedTurn('s1', 'm1')).not.toBeNull()

      // 新 busy 应能重新开
      onDigestTurnEdge(digest({ updatedAt: 6000, turnIncarnation: 1, turn: 2, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 8000, turnIncarnation: 1, turn: 2, status: 'idle', messageID: 'm2' }))
      expect(getClosedTurn('s1', 'm2')).not.toBeNull()
    })

    it('dispose 全清', () => {
      onDigestTurnEdge(digest({ updatedAt: 1000, status: 'busy' }))
      onDigestTurnEdge(digest({ updatedAt: 5000, status: 'idle', messageID: 'm1' }))

      disposeTurnEdges()

      expect(getClosedTurn('s1', 'm1')).toBeNull()
    })
  })

  describe('formatDuration', () => {
    it('<1min → Xs', () => {
      expect(formatDuration(30_000)).toBe('30s')
      expect(formatDuration(0)).toBe('0s')
      expect(formatDuration(59_999)).toBe('59s')
    })

    it('<1h → XmYs', () => {
      expect(formatDuration(60_000)).toBe('1m0s')
      expect(formatDuration(65_000)).toBe('1m5s')
      expect(formatDuration(3_590_000)).toBe('59m50s')
    })

    it('≥1h → XhYmZs', () => {
      expect(formatDuration(3_600_000)).toBe('1h0m0s')
      expect(formatDuration(3_665_000)).toBe('1h1m5s')
      expect(formatDuration(7_200_000)).toBe('2h0m0s')
      expect(formatDuration(7_261_000)).toBe('2h1m1s')
    })
  })
})

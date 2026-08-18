/**
 * B5b-2 v4 SSE 重放去重（工单 §2.2 B5b-2；design-v4-sse-replay.md 终裁基线）。
 *
 * **v4-only**（F7 冻结）：v3 流绝不输出 `id:`、Last-Event-ID 无服务端语义——
 * 本模块仅在 selectedWireVersion===4 时被 connect.ts / useTokenStream.ts 接线，
 * v3/v2 路径零行为变化（调用方 gate，非本模块自判）。
 *
 * 去重键 = `(streamScope, epoch, seq)` 三元组（评审 B1）：
 *  - `streamScope`：`'global'`（/slimapi/events 全实例单序列）vs `'token'`
 *    （/slimapi/sessions/{sid}/stream per-sid 序列）——两流各自独立的
 *    composable 闭包持有各自的 dedup 实例（connect.ts / useTokenStream.ts），
 *    状态天然互不污染（同 (epoch,seq) 双流各占自己计数器，REPLAY-011）。
 *  - `epoch`：sidecar 进程代（16 hex 随机 boot nonce，无序不比较大小）。
 *    epoch 变化（进程重启）= 新序号世界 → 重置该流去重状态（seq 归零不误抑制）。
 *  - `seq`：同 (scope, epoch) 内严格单调——仅 seq > lastApplied 才投放
 *    （等值 = 重放已见帧 → 跳过；回退 → 跳过，REPLAY-010）。
 *
 * ID 语法（§2.3/§3.2 冻结，镜像 sidecar `replay_wire.parse_last_event_id`）：
 *  - `id: g:<epoch>:<seq>`（全局流，恰好 3 段）
 *  - `id: t:<sid>:<epoch>:<seq>`（token 流，≥4 段；sid = 标签与其后 epoch/seq
 *    对之间的全部内容——rsplit 语义，sid 可含冒号）
 *  - epoch = 恰 16 位小写 hex；seq = 十进制数字（前导零容忍——值域是整数）。
 *  - **解析失败 / 域不匹配（scope 或 token sid）→ 不参与去重**（按普通帧投放，
 *    fail-safe：语义校验留给业务层，去重层只对可机械判定的自域 ID 生效）。
 *
 * meta 帧消费（§2.2）：v4 `slimapi.meta` additive 扩展 `epoch`（序号世界切换
 * 依据——meta.epoch 与当前世界不同即重置）+ `seqBase`（重连基线，仅诊断可选，
 * 不做强制校验：首连后首帧 seq = seqBase+1，但客户端不依赖该不变量）+
 * `capabilities.sseReplay`（能力可探测；缺省容忍——探测不到不改变去重行为）。
 * meta 本身无 id:，恒投放。
 *
 * 状态生命周期：**per-stream 跨连接持久**（与 connect.ts 的 lastEventId 同级
 * 存活于 composable 闭包）——断线重连后 sidecar 按 Last-Event-ID 回放窗口帧，
 * 已见帧（seq ≤ lastApplied）被自然抑制、仅缺口帧投放（恢复成本 O(缺口)，
 * §5.2 验收）。token 流在会话切换/关闭时 reset（连接按 sid 键控）。
 */

import { SSE_EVENTS } from '../api/protocol'
import type { SseFrame } from './parse'

export type SseStreamScope = 'global' | 'token'

/** 解析后的 v4 重放 ID（解析失败 = null → 帧不参与去重）。 */
export interface SseReplayId {
  scope: SseStreamScope
  /** token 域键（仅 scope==='token'；sid 可含冒号）。 */
  sid?: string
  /** 16 hex 进程 epoch。 */
  epoch: string
  seq: number
}

/** §7.1 语法：epoch 恰 16 位小写 hex；seq 十进制数字（前导零容忍）。 */
const EPOCH_RE = /^[0-9a-f]{16}$/
const SEQ_RE = /^[0-9]+$/

/** 最大安全整数护栏：u64 序号超 Number 精度域时放弃去重（fail-safe 投放）。 */
const MAX_SAFE_SEQ = Number.MAX_SAFE_INTEGER

/**
 * 解析 v4 重放 ID。任何语法偏离（未知域标签 / 段数不对 / epoch 非 16hex /
 * seq 非十进制 / 超 Number 精度）→ null。
 */
export function parseSseReplayId(id: string): SseReplayId | null {
  if (id.startsWith('g:')) {
    // ① 全局域：恰好 g:<epoch>:<seq> 三段——多余段 = 非法（sidecar 同规）。
    const parts = id.split(':')
    if (parts.length !== 3) return null
    const epoch = parts[1]!
    const seqText = parts[2]!
    if (EPOCH_RE.test(epoch) && SEQ_RE.test(seqText)) {
      const seq = Number(seqText)
      if (seq <= MAX_SAFE_SEQ) return { scope: 'global', epoch, seq }
    }
    return null
  }
  if (id.startsWith('t:')) {
    // ① token 域：t:<sid>:<epoch>:<seq>，sid = 尾部 epoch/seq 对之前的全部
    // （rsplit 语义，sid 可含冒号）；sid 不得为空。
    const parts = id.split(':')
    if (parts.length < 4) return null
    const sid = parts.slice(1, -2).join(':')
    const epoch = parts[parts.length - 2]!
    const seqText = parts[parts.length - 1]!
    if (sid !== '' && EPOCH_RE.test(epoch) && SEQ_RE.test(seqText)) {
      const seq = Number(seqText)
      if (seq <= MAX_SAFE_SEQ) return { scope: 'token', sid, epoch, seq }
    }
    return null
  }
  return null
}

export interface SseReplayDedupOptions {
  /** token 流的期望 sid（域键校验；返回 null = 当前无会话，跳过校验）。 */
  expectedSid?: () => string | null
}

export interface SseReplayDedup {
  /**
   * 帧投放判定（同时观察 meta epoch）：
   *  - 返回 true → 投放（新帧 / 无 id 控制帧 / 解析失败 / 域不匹配 fail-safe）；
   *  - 返回 false → 抑制（重放已见帧：同 (scope,epoch) 下 seq ≤ lastApplied）。
   */
  admit(frame: SseFrame): boolean
  /** 重置去重状态（token 流会话切换/关闭；全局流随 composable 生命周期）。 */
  reset(): void
  /** 最近一次观察到的 meta epoch（诊断/测试锚点；null = 未见 meta）。 */
  readonly epoch: string | null
  /** 当前序号世界内最后投放的 seq（null = 该世界尚无投放）。 */
  readonly lastAppliedSeq: number | null
}

/** meta epoch 观察（§2.2）：有效 epoch 且与当前世界不同 → 切换序号世界。 */
function observeMetaEpoch(
  state: { epoch: string | null; lastAppliedSeq: number | null },
  frame: SseFrame,
): void {
  if (frame.event !== SSE_EVENTS.meta) return
  try {
    const parsed: unknown = JSON.parse(frame.data)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
    const epoch = (parsed as Record<string, unknown>)['epoch']
    // v3 meta（subscriberId/tokens）无 epoch → 不观察（缺省容忍）。
    if (typeof epoch !== 'string' || !EPOCH_RE.test(epoch)) return
    if (epoch !== state.epoch) {
      // 新序号世界（进程重启 / 首见）：seq 归零不误抑制。
      state.epoch = epoch
      state.lastAppliedSeq = null
    }
  } catch {
    // meta data 非 JSON → 忽略（连接协商帧畸形不影响业务帧去重）。
  }
}

/**
 * 创建去重实例。每个流（连接 composable）一个实例——跨该流的断线重连持久
 * （重放帧与断线前已投帧经 (scope,epoch,seq) 自然去重），不同流（global/token、
 * 不同 sid 会话）各自实例互不污染。
 */
export function createSseReplayDedup(
  scope: SseStreamScope,
  opts: SseReplayDedupOptions = {},
): SseReplayDedup {
  const state = { epoch: null as string | null, lastAppliedSeq: null as number | null }

  const dedup: SseReplayDedup = {
    admit(frame: SseFrame): boolean {
      observeMetaEpoch(state, frame)
      if (frame.id === undefined) return true // meta/resync/heartbeat（无 id）+ v3 全部帧
      const parsed = parseSseReplayId(frame.id)
      if (parsed === null) return true // 解析失败 → 不参与去重（fail-safe）
      if (parsed.scope !== scope) return true // 跨端点域 → 不参与去重（fail-safe）
      if (scope === 'token' && opts.expectedSid !== undefined) {
        const expected = opts.expectedSid()
        if (expected !== null && parsed.sid !== expected) return true // 跨 sid 域 → fail-safe
      }
      if (parsed.epoch !== state.epoch) {
        // ID 内 epoch 变更（meta 未及观察的防御路径）：切换序号世界（seq 归零
        // 不误抑制——lastAppliedSeq 清空）后投放本帧。
        state.epoch = parsed.epoch
        state.lastAppliedSeq = parsed.seq
        return true
      }
      // 同 (scope, epoch)：严格单调——等值（重放已见）/回退（乱序）一律抑制。
      if (state.lastAppliedSeq !== null && parsed.seq <= state.lastAppliedSeq) return false
      state.lastAppliedSeq = parsed.seq
      return true
    },

    reset(): void {
      state.epoch = null
      state.lastAppliedSeq = null
    },

    get epoch(): string | null {
      return state.epoch
    },

    get lastAppliedSeq(): number | null {
      return state.lastAppliedSeq
    },
  }
  return dedup
}

/**
 * session_idle → 权威覆盖交接门（F-025 自 ChatView.vue 提取的纯谓词，逻辑零改动）。
 *
 * F2/F10/F11/F12/F13：交接必须**同时**满足 generation 终态（liveDone）与 I1
 * 原始 fresh page 证据（authorityFreshRead——session_idle 之后发起的
 * refreshImmediate 原始结果，merge 后列表含 ID、旧 full、早于 idle 的
 * recovery 响应均不够）。liveInList 参与呈现（live 区块仍可见时不得宣告交接），
 * 但不参与证据判定（见 ChatView 内注释）。
 */

/**
 * CQ-003：closure 逃逸阈值（ms）——post-idle 后 /full 对账迟迟无法全收口
 * （终稿缺 time.end、/full 挂起/失败循环）时，同一 (MID, closure generation)
 * 从**首次真正发起 closure /full** 起算的兜底放行时限。到点由 ChatView 侧
 * timer 校验后置 closureEscaped=true（谓词放行），而非在谓词内计时。
 */
export const LIVE_CLOSURE_ESCAPE_MS = 5_000

/** session_idle 后一次成功原始 fresh read 的证据记录。 */
export interface HandoverEvidence {
  messageID: string
  freshIds: Set<string>
}

/** 交接门输入：均为 ChatView 内同名响应式状态的当前值快照。 */
export interface HandoverState {
  liveMessageID: string | null
  liveInList: boolean
  liveDone: boolean
  idleNeedsFreshRead: boolean
  evidence: HandoverEvidence | null
  /**
   * CQ-003：live 消息仍有未收口的 streamOwned part（token.unfinishedStreamParts
   * 镜像）——skeleton 无 part time，最终判据仅 /full time.end；未全收口时
   * 交接必须等待（静态行可能仍是薄 skeleton，终稿丢失不可逆）。
   */
  unfinishedStreamParts: boolean
  /**
   * CQ-003：closure 逃逸已触发（超 LIVE_CLOSURE_ESCAPE_MS 仍无法全收口，
   * 由 ChatView 侧 deadline timer 校验置位）——放行交接，避免 session 永久
   * 挂死在等不来的 /full 终稿上。
   */
  closureEscaped: boolean
}

/**
 * 交接是否成立：live 追踪在场 + 列表可见 + generation 终态 + 无待服务 idle 读
 * + 证据指向当前 live 消息且原始 freshIds 含它 + **全部 streamOwned part 已
 * 收口（或超时逃逸放行）**。CQ-003：unfinished 由调用侧如实传入，禁止在调用
 * 侧伪装为 false 来强行放行。
 */
export function isLiveHandoverSettled(state: HandoverState): boolean {
  const mid = state.liveMessageID
  const evidence = state.evidence
  return (
    mid !== null &&
    state.liveInList &&
    state.liveDone &&
    !state.idleNeedsFreshRead &&
    evidence !== null &&
    evidence.messageID === mid &&
    evidence.freshIds.has(mid) &&
    (!state.unfinishedStreamParts || state.closureEscaped)
  )
}

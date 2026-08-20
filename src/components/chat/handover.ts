/**
 * session_idle → 权威覆盖交接门（F-025 自 ChatView.vue 提取的纯谓词，逻辑零改动）。
 *
 * F2/F10/F11/F12/F13：交接必须**同时**满足 generation 终态（liveDone）与 I1
 * 原始 fresh page 证据（authorityFreshRead——session_idle 之后发起的
 * refreshImmediate 原始结果，merge 后列表含 ID、旧 full、早于 idle 的
 * recovery 响应均不够）。liveInList 参与呈现（live 区块仍可见时不得宣告交接），
 * 但不参与证据判定（见 ChatView 内注释）。
 */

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
}

/**
 * 交接是否成立：live 追踪在场 + 列表可见 + generation 终态 + 无待服务 idle 读
 * + 证据指向当前 live 消息且原始 freshIds 含它。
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
    evidence.freshIds.has(mid)
  )
}

/** Frozen readiness feature ID universe U (§3.3, revision five). */
export type ReadinessFeatureID =
  | 'selector.v4'
  | 'session.list.global.v4'
  | 'session.single.projection.v4'
  | 'messages.expand.v4'
  | 'providers.redacted.v4'
  | 'events.global.replay.v4'
  | 'events.token.replay.v4'
  | 'representation.vary.v4'
  | 'method.boundary.v4'
  | 'session.post-actions.v4'
  | 'sessions.details.v4'

/** Discovery readiness gate (§3.3). */
export interface ReadinessGate {
  ready: boolean
  required: ReadinessFeatureID[]
  satisfied: ReadinessFeatureID[]
}

/** Expand capability advertised only when messages.expand.v4 is satisfied (§3.3/§14). */
export interface ExpandCapability {
  categories: ExpandCategory[]
  fragmentMaxBytes: number
}

/** Current twelve expand categories in contract order (§14). */
export type ExpandCategory =
  | 'info_summary_diffs'
  | 'part_text'
  | 'part_reasoning'
  | 'part_state_output'
  | 'part_state_error'
  | 'part_state_input_full'
  | 'part_state_metadata_full'
  | 'part_state_attachments'
  | 'part_url'
  | 'part_source'
  | 'part_snapshot'
  | 'compaction_full'

/** Current wire-v4 capability map (§3.1/§3.3). Unknown additive keys are ignored. */
export interface V4Capabilities {
  globalSessions: true
  auxiliaryFilters: true
  sseReplay: true
  qpImmediateFull: true
  messagesSince: true
  fileRaw: true
  tokenFrameSeq: true
  readiness: ReadinessGate
  expand: ExpandCapability
}

/** `GET /slimapi/versions` current-v4 response (§3.1). */
export interface VersionsV4 {
  current: 4
  available: [4]
  capabilities: { '4': V4Capabilities }
}

/** Result of the one-shot v4 bootstrap assertion (§3.1–§3.3). */
export interface V4Service {
  wireVersion: 4
  capabilities: V4Capabilities
}

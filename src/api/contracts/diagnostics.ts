/** Sidecar auxiliary data-source state (§3.2). */
export interface AuxiliaryHealth {
  available: boolean
  mode: 'db' | 'http'
}

/** Compact sidecar health view consumed by diagnostics UI (§3.2). */
export interface SidecarDiagnostics {
  sidecar: { ok: boolean; version: string }
  server: { api_version: 4 }
  schema: { version: 4; degraded: boolean }
  auxiliary: AuxiliaryHealth
}

/** Upstream global health read-only view (§10.1 global health). */
export interface GlobalHealth {
  healthy: boolean
  version: string
}

/** Small combined diagnostics query for ConnectionPopover (§3.2/§10.1). */
export interface DiagnosticsSnapshot {
  sidecar: SidecarDiagnostics
  global: GlobalHealth
}

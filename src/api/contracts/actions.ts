/** Global action catalog item (§10.1 actions). */
export interface ActionInfo {
  name: string
  kind: 'exec' | 'query'
  description: string
  requireConfirm: boolean
}

/** Global action catalog envelope (§10.1 actions). */
export interface ActionCatalog {
  enabled: boolean
  actions: ActionInfo[]
}

/** Exec action success projection (§10.1 actions). */
export interface ExecActionResult {
  kind: 'exec'
  ok: boolean
  exit_code: number | null
  duration_ms: number
  message: string | null
}

/** Query action success projection (§10.1 actions). */
export interface QueryActionResult {
  kind: 'query'
  ok: boolean
  markdown: string | null
  exit_code: number | null
  duration_ms: number
  truncated: boolean
  message: string | null
}

/** Current action result discrimination (§10.1 actions). */
export type ActionResult = ExecActionResult | QueryActionResult

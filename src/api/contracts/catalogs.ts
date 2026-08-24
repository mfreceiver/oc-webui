/** Agent catalog skeleton (§10.1 thin agent). */
export interface AgentEntry {
  name: string
  description?: string
  mode?: string
  hidden?: boolean | null
  native?: boolean | null
}

/** Command catalog skeleton (§10.1 thin command). */
export interface CommandEntry {
  name: string
  description?: string
  agent?: string
  hints?: string[]
}

/** Provider projection model limit (§12.1 revision three). */
export interface ModelLimit {
  context?: number
  input?: number
  output?: number
}

/** Current ModelEntry projection, including optional limit (§12.1 v4.4.0). */
export interface ModelEntry {
  id: string
  name: string
  providerID: string
  status?: string
  variants?: string[]
  limit?: ModelLimit
}

/** Current provider projection (§12.1). */
export interface ProviderEntry {
  id: string
  name: string
  source?: string
  models: ModelEntry[]
}

/** Current providers envelope (§12.1). */
export interface ProvidersResult {
  providers: ProviderEntry[]
  default: Record<string, string>
}

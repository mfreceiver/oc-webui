export interface SessionLastError {
  name: string
  message: string
  at: number
  code: string
  provider?: string
  model?: string
  retryAfter?: number
  quotaResetAt?: number | string
}

export interface SessionDigestProperties {
  sessionID: string
  directory: string
  deleted?: boolean
  lastError?: SessionLastError | null
}

export interface GlobalErrorProperties extends SessionLastError {
  directory?: string
}

export interface MessageTokenUsage {
  total: number
  input?: number
  output?: number
  reasoning?: number
  cache?: {
    read?: number
    write?: number
  }
}

export interface TodoSnapshot {
  items: Array<{
    content: string
    status: string
  }>
  completed: number
}

export interface LastRequestTokensSample {
  tokens: MessageTokenUsage
  model: string | null
  providerID: string | null
  agent?: string | null
}

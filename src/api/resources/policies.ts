import type { RetryPolicy } from '../transport'

export const READ_RETRY: RetryPolicy = {
  kind: 'retry',
  maxAttempts: 2,
  retryNetwork: true,
  statuses: [502, 503, 504],
}

export const WRITE_RETRY: RetryPolicy = { kind: 'never' }

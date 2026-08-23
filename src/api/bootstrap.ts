import type { DiagnosticsSnapshot, V4Service } from './contracts'
import { decodeGlobalHealth, decodeSidecarDiagnostics, decodeVersionsV4 } from './codecs'
import { request } from './transport'

const BOOTSTRAP_RETRY = {
  kind: 'retry',
  maxAttempts: 2,
  retryNetwork: true,
  statuses: [502, 503, 504],
} as const

/** One-shot v4 service assertion replacing versions/health/probe stacking (§3.1–§3.3). */
export async function assertV4Service(signal?: AbortSignal): Promise<V4Service> {
  const versions = await request({
    path: '/slimapi/versions',
    method: 'GET',
    retry: BOOTSTRAP_RETRY,
    cache: 'none',
    response: { kind: 'json', decode: decodeVersionsV4 },
    ...(signal === undefined ? {} : { signal }),
  })
  return { wireVersion: 4, capabilities: versions.capabilities['4'] }
}

/** Compact diagnostics query for ConnectionPopover (§3.2/§10.1 global health). */
export async function getDiagnostics(signal?: AbortSignal): Promise<DiagnosticsSnapshot> {
  const signalOption = signal === undefined ? {} : { signal }
  const [sidecar, global] = await Promise.all([
    request({
      path: '/slimapi/health',
      method: 'GET',
      retry: BOOTSTRAP_RETRY,
      cache: 'none',
      response: { kind: 'json', decode: decodeSidecarDiagnostics },
      ...signalOption,
    }),
    request({
      path: '/slimapi/global/health',
      method: 'GET',
      retry: BOOTSTRAP_RETRY,
      cache: 'none',
      response: { kind: 'json', decode: decodeGlobalHealth },
      ...signalOption,
    }),
  ])
  return { sidecar, global }
}

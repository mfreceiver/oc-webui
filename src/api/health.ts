/**
 * Startup self-check: health probe + version gate + capability gate.
 *
 * Health wire shape verified against oc-slimapi
 * src/oc_slimapi/routes/health.py (GET /slimapi/health):
 *
 * ```json
 * {
 *   "slimapi_contract": 4,
 *   "sidecar": {"ok": true, "version": "4.4.0"},
 *   "server": {"api_version": 4, "accepted_client_versions": [3, 4]},
 *   "schema": {"degraded": false, "version": 4, "clientMin": 3, "clientMax": 4},
 *   "features": {"tokenCoalesce": true, "permissionEvents": true,
 *                "serverMerge": true, "transformAbsorb": true,
 *                "tokenStream": true, "thresholdedSkeleton": true,
 *                "skeletonInlineOutputMaxBytes": 4096,
 *                "allowlist": {"enabled": false, "droppedEvents": 0}},
 *   "auxiliary": {"available": true, "mode": "db"}
 * }
 * ```
 *
 * NOTE (source truth vs task brief): `api_version` / `accepted_client_versions`
 * are INTEGER wire-protocol versions (config.py: `tuple[int, int]`), compared
 * against the selected request wire version — NOT the semver client app
 * version. v4-only：请求恒 `?v=4`（WIRE_VERSION），门闩默认比较 4。
 * `X-Client-Version: a.b.c` is attribution-only. compareVersions handles both
 * ints and dotted strings.
 */

import { WIRE_VERSION, wireVersionParam } from './protocol'
import {
  apiErrorFromResponse,
  ApiError,
  ERROR_CODE_SEMANTICS,
  isRecord,
  NETWORK_ERROR_CODE,
} from './client'
import { clientIdentityHeaders } from './clientIdentity'

export { ERROR_CODE_SEMANTICS } from './client'
export type { ErrorCodeSemantics } from './client'

export interface HealthFeatures {
  tokenCoalesce?: boolean
  permissionEvents?: boolean
  serverMerge?: boolean
  transformAbsorb?: boolean
  tokenStream?: boolean
  thresholdedSkeleton?: boolean
  skeletonInlineOutputMaxBytes?: number
  readonly [key: string]: boolean | number | undefined
}

export interface HealthResponse {
  /** Slim-API contract revision (breaking changes only). */
  slimapi_contract: number
  sidecar: { ok: boolean; version: string }
  server: {
    /** Integer wire-protocol version the running sidecar speaks.
     *  v4 单视图（live-probe 补-1，sidecar 4.4.0 实测）：api_version=4 /
     *  accepted_client_versions=[3,4]——rev4 并行期的 v2/v3 双视图已废止。
     *  字段名蛇形不变。 */
    api_version: number
    /** Inclusive [min, max] of accepted wire versions（v2: X-Slimapi-Version 整数）。 */
    accepted_client_versions: number[]
    /** Optional deployment revision (omitted when unknown). */
    deploymentRevision?: string
  }
  schema: {
    degraded: boolean
    version: number
    clientMin: number
    clientMax: number
  }
  features: HealthFeatures
  /** P6（slimapi 4.11.0，文档性）：DB 投影源状态。可选加性块——旧响应缺省视为
   *  available（不降级）；degraded（available=false）时 sessions/messages 系
   *  可能 503 auxiliary_unavailable + Retry-After: 30（按 503 语义退避）。 */
  auxiliary?: {
    available: boolean
    mode?: string
  }
}

export const HEALTH_PATH = '/slimapi/health'

/**
 * GET /slimapi/health（v4-only）。
 * - `/slimapi/health?v=4`，仅 X-Client-* 归因头（零版本头）；响应为 v4 视图，
 *   字段蛇形不变。
 */
export async function getHealth(baseUrl = ''): Promise<HealthResponse> {
  return wireGet<HealthResponse>(
    `${baseUrl}${HEALTH_PATH}?${new URLSearchParams([wireVersionParam(WIRE_VERSION)]).toString()}`,
  )
}

/** GET /slimapi/global/health — 上游 opencode 实例健康与版本（sidecar verbatim 透传）。 */
export interface GlobalHealthResponse {
  healthy: boolean
  /** opencode 语义版本（如 "1.18.18"）。 */
  version: string
}

export const GLOBAL_HEALTH_PATH = '/slimapi/global/health'

/** GET /slimapi/global/health（v4 wire；诊断性端点——失败由调用方降级，不影响主链路）。 */
export async function getGlobalHealth(baseUrl = ''): Promise<GlobalHealthResponse> {
  return wireGet<GlobalHealthResponse>(
    `${baseUrl}${GLOBAL_HEALTH_PATH}?${new URLSearchParams([wireVersionParam(WIRE_VERSION)]).toString()}`,
  )
}

/** wire GET：?v=4 + 仅 X-Client-* 头（零版本头）。 */
async function wireGet<T>(url: string): Promise<T> {
  const response = await wireFetch(url)
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as T
}

/** 裸 fetch（X-Client-* only）；网络错误映射 ApiError network_error（同 client.ts）。 */
async function wireFetch(url: string): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'GET',
      headers: { ...clientIdentityHeaders() },
    })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause
    }
    const detail = cause instanceof Error ? `：${cause.message}` : ''
    throw new ApiError({
      code: NETWORK_ERROR_CODE,
      message: `网络请求失败 ${url}${detail}`,
      httpStatus: 0,
    })
  }
}

// ---------------------------------------------------------------------------
// Version gate (fail-closed)
// ---------------------------------------------------------------------------

export type VersionGateStatus = 'pass' | 'fail'

export interface VersionGateResult {
  status: VersionGateStatus
  /** Set (always) on fail — human-readable cause. */
  reason?: string
  /** The wire version this client negotiates (?v=4). */
  clientVersion: number | string
  apiVersion?: number | string
  accepted?: (number | string)[]
}

/** Numeric major.minor.patch comparison; plain ints compare as major. */
export function compareVersions(a: number | string, b: number | string): number {
  const parts = (v: number | string): number[] =>
    String(v)
      .trim()
      .split('.')
      .map((seg) => {
        const n = Number.parseInt(seg, 10)
        return Number.isNaN(n) ? 0 : n
      })
  const pa = parts(a)
  const pb = parts(b)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** A usable version value: finite number or non-empty (dotted) string. */
function isVersionValue(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.trim() !== ''
  return false
}

/** Runtime check: finite integer (string digits like "2" are REJECTED —
 *  the sidecar wire contract sends integers). */
function isFiniteInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)
}

/**
 * Fail-closed version gate (rev-gpt F1): the declared `HealthResponse` type
 * is NOT trusted — every load-bearing path is runtime-validated, and PASS
 * requires ALL of:
 *
 * 1. `health` is a JSON object;
 * 2. `server.api_version` exists (finite number or non-empty dotted string);
 * 3. `server.accepted_client_versions` is an array, length ≥ 2, whose first
 *    two elements are finite INTEGERS;
 * 4. `min <= max`;
 * 5. `sidecar.ok === true` (self-reported unhealthy ⇒ contract
 *    unverifiable ⇒ fail).
 *
 * `clientVersion`：调用方传本次请求协商出的 wire 版本（v4-only 恒 WIRE_VERSION=4）；
 *  未传时默认 4。语义不变（整数字典序区间比较）。
 *
 * `slimapi_contract` / `schema` / `features` deep structure is deliberately
 * NOT validated — feature flags are consumed from M1 on, by which point each
 * consumer defends itself. Any violation returns `fail` with a concrete
 * reason; only then is the client version compared against [min, max].
 */
export function checkVersionGate(
  health: HealthResponse,
  clientVersion: number | string = WIRE_VERSION,
): VersionGateResult {
  const fail = (reason: string): VersionGateResult => ({ status: 'fail', reason, clientVersion })

  if (!isRecord(health) || Array.isArray(health)) {
    return fail('health 响应不是 JSON 对象，无法验证版本门闩')
  }
  const server: unknown = health['server']
  if (!isRecord(server) || Array.isArray(server)) {
    return fail('health.server 缺失或不是对象')
  }

  const apiVersion: unknown = server['api_version']
  if (!isVersionValue(apiVersion)) {
    return fail('server.api_version 缺失或无效（需有限数值或非空点分串）')
  }

  const acceptedRaw: unknown = server['accepted_client_versions']
  if (!Array.isArray(acceptedRaw)) {
    return fail('server.accepted_client_versions 不是数组')
  }
  if (acceptedRaw.length < 2) {
    return fail(`server.accepted_client_versions 长度不足（${acceptedRaw.length} < 2）`)
  }
  const bounds: unknown[] = acceptedRaw.slice(0, 2)
  for (const bound of bounds) {
    if (!isFiniteInteger(bound)) {
      return fail(
        `server.accepted_client_versions 含非有限整数元素（${String(bound)}）——wire 契约为整数`,
      )
    }
  }
  const [min, max] = bounds as [number, number]
  if (min > max) {
    return fail(`server.accepted_client_versions 区间无效（min ${min} > max ${max}）`)
  }

  const sidecar: unknown = health['sidecar']
  if (!isRecord(sidecar) || Array.isArray(sidecar)) {
    return fail('health.sidecar 缺失或不是对象')
  }
  if (sidecar['ok'] !== true) {
    return fail(`sidecar 自报不健康（sidecar.ok = ${String(sidecar['ok'])}），契约状态无法确认`)
  }

  const base: VersionGateResult = {
    status: 'pass',
    clientVersion,
    apiVersion,
    accepted: [min, max],
  }
  if (compareVersions(clientVersion, min) < 0) {
    return {
      ...base,
      status: 'fail',
      reason: `客户端 wire 版本 ${String(clientVersion)} 低于 sidecar 接受下限 ${String(min)}`,
    }
  }
  if (compareVersions(clientVersion, max) > 0) {
    return {
      ...base,
      status: 'fail',
      reason: `客户端 wire 版本 ${String(clientVersion)} 高于 sidecar 接受上限 ${String(max)}`,
    }
  }
  return base
}

/**
 * Map a sidecar-rejected request (`version_required` / `version_incompatible`)
 * to a fail-closed gate result. Returns null for every other error code.
 */
export function versionGateFromApiError(error: ApiError): VersionGateResult | null {
  if (ERROR_CODE_SEMANTICS[error.code] !== 'fail-closed') return null
  const accepted = error.fields['accepted']
  return {
    status: 'fail',
    reason: `sidecar 拒绝版本协商（${error.code}）：${error.message}`,
    clientVersion: WIRE_VERSION,
    accepted: Array.isArray(accepted) ? [...accepted] : undefined,
  }
}

// ---------------------------------------------------------------------------
// Capability gate: probe the 5 flag-less additive endpoints
// ---------------------------------------------------------------------------

export const PROBE_ENDPOINT_PATHS = [
  '/slimapi/directories',
  '/slimapi/questions',
  '/slimapi/permissions',
  '/slimapi/command',
  '/slimapi/agent',
] as const

export type ProbeStatus = 'ok' | 'warn' | 'fail'

export interface EndpointProbeResult {
  /** Full URL as requested (baseUrl + path). */
  path: string
  status: ProbeStatus
  httpStatus?: number
  errorCode?: string
  detail?: string
}

export interface ProbeOutcome {
  /** Overall capability gate: false ⇔ ≥1 endpoint failed → fail-closed. */
  ok: boolean
  results: EndpointProbeResult[]
}

/**
 * Probe the 5 additive flag-less endpoints sequentially (gentle on the
 * sidecar's transform admission pool). Rules (M0):
 * - 200–299 / 304 → ok
 * - 404 + `thin_route_not_found` → fail (sidecar too old → fail-closed)
 * - any other 4xx/5xx, or network unreachable → warn (normal in M0)
 * Never rejects; each endpoint's failure is isolated into its result row.
 *
 * 每路径恒加 `?v=4`（仅 X-Client-* 头，零版本头）；
 * `path` 字段记录完整请求 URL（含 wire query）。
 */
export async function probeEndpoints(baseUrl = ''): Promise<ProbeOutcome> {
  const results: EndpointProbeResult[] = []
  for (const path of PROBE_ENDPOINT_PATHS) {
    const url = `${baseUrl}${path}?${new URLSearchParams([wireVersionParam(WIRE_VERSION)]).toString()}`
    results.push(await probeEndpoint(url))
  }
  return { ok: results.every((r) => r.status !== 'fail'), results }
}

async function probeEndpoint(url: string): Promise<EndpointProbeResult> {
  try {
    const response = await wireFetch(url)
    if (response.ok || response.status === 304) {
      return { path: url, status: 'ok', httpStatus: response.status }
    }
    const errorCode = await readErrorCode(response)
    if (response.status === 404 && errorCode === 'thin_route_not_found') {
      return {
        path: url,
        status: 'fail',
        httpStatus: 404,
        errorCode,
        detail: 'sidecar 版本过旧：该 thin 路由不存在（404 thin_route_not_found）',
      }
    }
    return {
      path: url,
      status: 'warn',
      httpStatus: response.status,
      errorCode,
      detail: `HTTP ${response.status}${errorCode ? `（${errorCode}）` : ''}，不构成门闩失败`,
    }
  } catch (error) {
    if (error instanceof ApiError) {
      return { path: url, status: 'warn', detail: `网络不通（${error.message}）` }
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { path: url, status: 'warn', detail }
  }
}

async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json()
    if (isRecord(body) && typeof body['code'] === 'string') return body['code']
  } catch {
    // empty / non-JSON body — nothing to read
  }
  return undefined
}

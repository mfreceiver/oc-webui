/**
 * Startup self-check: health probe + version gate + capability gate.
 *
 * Health wire shape verified against oc-slimapi
 * src/oc_slimapi/routes/health.py (GET /slimapi/health):
 *
 * ```json
 * {
 *   "slimapi_contract": 2,
 *   "sidecar": {"ok": true, "version": "a.b.c"},
 *   "server": {"api_version": 2, "accepted_client_versions": [2, 2]},
 *   "schema": {"degraded": false, "version": 2, "clientMin": 2, "clientMax": 2},
 *   "features": {"tokenCoalesce": true, "permissionEvents": true,
 *                "serverMerge": true, "transformAbsorb": true,
 *                "tokenStream": true, "thresholdedSkeleton": true,
 *                "skeletonInlineOutputMaxBytes": 4096}
 * }
 * ```
 *
 * NOTE (source truth vs task brief): `api_version` / `accepted_client_versions`
 * are INTEGER wire-protocol versions (config.py: `tuple[int, int]`), compared
 * against the selected request wire version — NOT the semver client app
 * version. The gate below defaults to legacy v2 wire 2; callers pass
 * selectedWireVersion for negotiated v3/v4 requests. `X-Client-Version: 0.1.0` is
 * attribution-only. compareVersions handles both ints and dotted strings.
 */

import type { ApiMode } from './protocol'
import { V3_WIRE_VERSION, wireVersionParam } from './protocol'
import {
  apiGet,
  apiErrorFromResponse,
  apiRequest,
  ApiError,
  CLIENT_NAME,
  CLIENT_VERSION,
  ERROR_CODE_SEMANTICS,
  isRecord,
  NETWORK_ERROR_CODE,
  SLIMAPI_PROTOCOL_VERSION,
} from './client'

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
     *  rev4 health/ready 双视图：v2 视图 api_version=2 / accepted=[2,2]；
     *  v3 视图（`?v=<selectedWireVersion>` 请求）api_version=3 / accepted_client_versions=[2,3]
     *  （并行期）。字段名蛇形不变，本类型两视图共用。 */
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
}

export const HEALTH_PATH = '/slimapi/health'

/**
 * GET /slimapi/health（rev-sgpt F2 模式参数化）。
 * - v2（缺省）：现状——apiGet 注入 X-Slimapi-Version: 2 + X-Client-*。
 * - v3：`/slimapi/health?v=<selectedWireVersion>`，**零版本头**（X-Client-* 照发）；响应为 v3 视图
 *   （api_version=3 / accepted_client_versions=[2,3]），字段蛇形不变。
 */
export async function getHealth(
  mode: ApiMode = 'v2',
  baseUrl = '',
  wireVersion: number = V3_WIRE_VERSION,
): Promise<HealthResponse> {
  if (mode === 'v2') {
    return apiGet<HealthResponse>(`${baseUrl}${HEALTH_PATH}`)
  }
  return v3Get<HealthResponse>(
    `${baseUrl}${HEALTH_PATH}?${new URLSearchParams([wireVersionParam(wireVersion)]).toString()}`,
  )
}

/** v3 形态 GET：?v=<selectedWireVersion> + 仅 X-Client-* 头（零版本头）。 */
async function v3Get<T>(url: string): Promise<T> {
  const response = await v3Fetch(url)
  if (!response.ok) {
    throw await apiErrorFromResponse(response)
  }
  return (await response.json()) as T
}

/** 裸 fetch（X-Client-* only）；网络错误映射 ApiError network_error（同 client.ts）。 */
async function v3Fetch(url: string): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'GET',
      headers: { 'X-Client-Name': CLIENT_NAME, 'X-Client-Version': CLIENT_VERSION },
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
  /** The wire version this client negotiates (X-Slimapi-Version). */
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
 * `clientVersion`：调用方传本次请求协商出的 selectedWireVersion；未传时
 * 保留 legacy v2 wire=2 默认值。语义不变（整数字典序区间比较）。
 *
 * `slimapi_contract` / `schema` / `features` deep structure is deliberately
 * NOT validated — feature flags are consumed from M1 on, by which point each
 * consumer defends itself. Any violation returns `fail` with a concrete
 * reason; only then is the client version compared against [min, max].
 */
export function checkVersionGate(
  health: HealthResponse,
  clientVersion: number | string = SLIMAPI_PROTOCOL_VERSION,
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
    clientVersion: SLIMAPI_PROTOCOL_VERSION,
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
 * 模式参数化：v3（缺省 'v2' 保持既有行为）时每路径加
 * `?v=<selectedWireVersion>`
 * 且**零版本头**（X-Client-* 照发）；v2 现状（X-Slimapi-Version 头）。
 * `path` 字段记录完整请求 URL（v3 含 selected wire query）。
 */
export async function probeEndpoints(
  mode: ApiMode = 'v2',
  baseUrl = '',
  wireVersion: number = V3_WIRE_VERSION,
): Promise<ProbeOutcome> {
  const results: EndpointProbeResult[] = []
  for (const path of PROBE_ENDPOINT_PATHS) {
    const url =
      mode === 'v3'
        ? `${baseUrl}${path}?${new URLSearchParams([wireVersionParam(wireVersion)]).toString()}`
        : `${baseUrl}${path}`
    results.push(await probeEndpoint(url, mode))
  }
  return { ok: results.every((r) => r.status !== 'fail'), results }
}

async function probeEndpoint(url: string, mode: ApiMode): Promise<EndpointProbeResult> {
  try {
    const response = mode === 'v3' ? await v3Fetch(url) : await apiRequest(url)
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

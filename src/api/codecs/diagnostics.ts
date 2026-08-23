import type { GlobalHealth, SidecarDiagnostics } from '../contracts'
import type { Decoder } from './core'
import { boolean, decodeFailure, nonEmptyString, record } from './core'

export const decodeSidecarDiagnostics: Decoder<SidecarDiagnostics> = (value, endpoint) => {
  const root = record(value, endpoint, 'health 响应须为对象')
  const sidecar = record(root['sidecar'], endpoint, 'health.sidecar 须为对象')
  const server = record(root['server'], endpoint, 'health.server 须为对象')
  const schema = record(root['schema'], endpoint, 'health.schema 须为对象')
  const auxiliary = record(root['auxiliary'], endpoint, 'health.auxiliary 须为对象')
  if (server['api_version'] !== 4) throw decodeFailure(endpoint, 'health.server.api_version 必须为 4')
  if (schema['version'] !== 4) throw decodeFailure(endpoint, 'health.schema.version 必须为 4')
  const mode = auxiliary['mode']
  if (mode !== 'db' && mode !== 'http') throw decodeFailure(endpoint, 'health.auxiliary.mode 须为 db|http')
  return {
    sidecar: {
      ok: boolean(sidecar['ok'], endpoint, 'health.sidecar.ok 须为布尔'),
      version: nonEmptyString(sidecar['version'], endpoint, 'health.sidecar.version 须为非空字符串'),
    },
    server: { api_version: 4 },
    schema: {
      version: 4,
      degraded: boolean(schema['degraded'], endpoint, 'health.schema.degraded 须为布尔'),
    },
    auxiliary: {
      available: boolean(auxiliary['available'], endpoint, 'health.auxiliary.available 须为布尔'),
      mode,
    },
  }
}

export const decodeGlobalHealth: Decoder<GlobalHealth> = (value, endpoint) => {
  const root = record(value, endpoint, 'global health 响应须为对象')
  return {
    healthy: boolean(root['healthy'], endpoint, 'global health.healthy 须为布尔'),
    version: nonEmptyString(root['version'], endpoint, 'global health.version 须为非空字符串'),
  }
}

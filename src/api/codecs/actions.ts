import type { ActionCatalog, ActionInfo, ActionResult } from '../contracts'
import type { Decoder } from './core'
import { array, boolean, decodeFailure, integer, nonEmptyString, nullable, record, string } from './core'

export const decodeActionCatalog: Decoder<ActionCatalog> = (value, endpoint) => {
  const root = record(value, endpoint, 'actions catalog 须为对象')
  return {
    enabled: boolean(root['enabled'], endpoint, 'actions.enabled 须为布尔'),
    actions: array(root['actions'], endpoint, 'actions.actions 须为数组').map((raw): ActionInfo => {
      const item = record(raw, endpoint, 'actions 条目须为对象')
      const kind = item['kind']
      if (kind !== 'exec' && kind !== 'query') throw decodeFailure(endpoint, 'action.kind 须为 exec|query')
      return {
        name: nonEmptyString(item['name'], endpoint, 'action.name 须为非空字符串'),
        kind,
        description: string(item['description'], endpoint, 'action.description 须为字符串'),
        requireConfirm: boolean(item['requireConfirm'], endpoint, 'action.requireConfirm 须为布尔'),
      }
    }),
  }
}

export const decodeActionResult: Decoder<ActionResult> = (value, endpoint) => {
  const root = record(value, endpoint, 'action result 须为对象')
  if (root['kind'] === 'exec') {
    const duration = integer(root['duration_ms'], endpoint, 'duration_ms 须为整数')
    if (duration < 0) throw decodeFailure(endpoint, 'duration_ms 须为非负数')
    return {
      kind: 'exec',
      ok: boolean(root['ok'], endpoint, 'action exec.ok 须为布尔'),
      exit_code: nullable(root['exit_code'], (item) => integer(item, endpoint, 'exit_code 须为整数或 null')),
      duration_ms: duration,
      message: nullable(root['message'], (item) => string(item, endpoint, 'message 须为字符串或 null')),
    }
  }
  if (root['kind'] === 'query') {
    const duration = integer(root['duration_ms'], endpoint, 'duration_ms 须为整数')
    if (duration < 0) throw decodeFailure(endpoint, 'duration_ms 须为非负数')
    return {
      kind: 'query',
      ok: boolean(root['ok'], endpoint, 'action query.ok 须为布尔'),
      markdown: nullable(root['markdown'], (item) => string(item, endpoint, 'markdown 须为字符串或 null')),
      exit_code: nullable(root['exit_code'], (item) => integer(item, endpoint, 'exit_code 须为整数或 null')),
      duration_ms: duration,
      truncated: boolean(root['truncated'], endpoint, 'truncated 须为布尔'),
      message: nullable(root['message'], (item) => string(item, endpoint, 'message 须为字符串或 null')),
    }
  }
  throw decodeFailure(endpoint, 'action result.kind 须为 exec|query')
}

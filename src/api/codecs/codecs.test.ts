import { describe, expect, it } from 'vitest'
import {
  decodeActionCatalog,
  decodeActionResult,
  decodeAgents,
  decodeCommands,
  decodeDirectories,
  decodeFileEntries,
  decodeGlobalErrorProperties,
  decodeGlobalHealth,
  decodePermissions,
  decodeProviders,
  decodeSessionSkeletonV4,
  decodeSessionDigestProperties,
  decodeSidecarDiagnostics,
  decodeVersionsV4,
  EXPAND_CATEGORIES,
  messagesDecoder,
  READINESS_FEATURE_IDS,
} from './index'
import { ApiError, type EndpointContext } from '../transport'
import { jsonObject } from './core'

const endpoint: EndpointContext = {
  method: 'GET',
  path: '/slimapi/golden',
  url: '/slimapi/golden?v=4',
}

function expectDecodeFailure(run: () => unknown): void {
  expect(run).toThrowError(ApiError)
  try {
    run()
  } catch (error) {
    expect(error).toMatchObject({ kind: 'decode', endpoint })
  }
}

function versionsGolden(): Record<string, unknown> {
  return {
    current: 4,
    available: [4],
    capabilities: {
      '4': {
        globalSessions: true,
        auxiliaryFilters: true,
        sseReplay: true,
        qpImmediateFull: true,
        messagesSince: true,
        fileRaw: true,
        tokenFrameSeq: true,
        readiness: { ready: true, required: [...READINESS_FEATURE_IDS], satisfied: [...READINESS_FEATURE_IDS] },
        expand: { categories: [...EXPAND_CATEGORIES], fragmentMaxBytes: 8388608 },
      },
    },
  }
}

function sessionGolden(): Record<string, unknown> {
  return {
    id: 'ses_1',
    directory: '/repo',
    parentID: null,
    projectID: 'prj_1',
    project: { id: 'prj_1', name: 'repo', worktree: '/repo' },
    title: 'Golden session',
    agent: 'build',
    model: { id: 'gpt-5', providerID: 'openai', variant: 'high' },
    time: { created: 1, updated: 2, archived: null },
    summary: { additions: 3, deletions: 1, files: 2 },
    tokens_input: 10,
    tokens_output: 20,
    tokens_reasoning: 5,
    tokens_cache_read: 4,
    tokens_cache_write: 3,
    revert: { messageID: 'msg_0', partID: 'prt_0' },
    partial: false,
    degraded: false,
  }
}

function messageGolden(): Record<string, unknown> {
  return {
    info: { id: 'msg_1', sessionID: 'ses_1', role: 'assistant', time: { created: 10, completed: 11 } },
    parts: [{
      id: 'prt_1',
      sessionID: 'ses_1',
      messageID: 'msg_1',
      type: 'patch',
      files: [{ path: 'src/a.ts', additions: 2, deletions: 1, status: 'modified' }],
      filesTotal: 1,
      state: { status: 'completed', nested: { ok: true } },
    }],
    contentFingerprint: 'fp_1',
  }
}

describe('current-v4 golden codecs', () => {
  it('preserves a JSON __proto__ key as own data without changing the decoded prototype', () => {
    const source = JSON.parse('{"__proto__":{"tool":"bash"},"nested":{"__proto__":{"ok":true}}}') as unknown

    const decoded = jsonObject(source, endpoint, 'expected JSON object')

    expect(Object.prototype.hasOwnProperty.call(decoded, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype)
    expect(Object.prototype.hasOwnProperty.call(decoded.nested, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(decoded.nested)).toBe(Object.prototype)
    expect(JSON.stringify(decoded)).toBe('{"__proto__":{"tool":"bash"},"nested":{"__proto__":{"ok":true}}}')
  })

  it('decodes discovery and rejects a malformed readiness payload', () => {
    expect(decodeVersionsV4(versionsGolden(), endpoint).current).toBe(4)
    const malformed = versionsGolden()
    const capabilities = malformed['capabilities'] as Record<string, Record<string, unknown>>
    capabilities['4']!['readiness'] = { ready: true, required: [], satisfied: [] }
    expectDecodeFailure(() => decodeVersionsV4(malformed, endpoint))
  })

  it('decodes canonical sessions and rejects historical string time fields', () => {
    expect(decodeSessionSkeletonV4(sessionGolden(), endpoint)).toMatchObject({ id: 'ses_1', tokens_cache_write: 3 })
    expectDecodeFailure(() => decodeSessionSkeletonV4({ ...sessionGolden(), time: { created: '1', updated: 2, archived: null } }, endpoint))
    expectDecodeFailure(() => decodeSessionSkeletonV4({ ...sessionGolden(), time: { created: -1, updated: 2, archived: null } }, endpoint))
  })

  it('decodes full and delta messages and rejects historical string[] patch files', () => {
    expect(messagesDecoder({ query: {} })({ items: [messageGolden()], nextCursor: null, nextSince: 's2' }, endpoint))
      .toMatchObject({ kind: 'full', nextSince: 's2' })
    expect(messagesDecoder({ query: { since: 's1' } })({ items: [], nextCursor: null, removed: ['msg_0'], nextSince: 's2' }, endpoint))
      .toEqual({ kind: 'delta', items: [], removed: ['msg_0'], nextSince: 's2' })
    const malformed = messageGolden()
    malformed['parts'] = [{ id: 'prt_1', sessionID: 'ses_1', messageID: 'msg_1', type: 'patch', files: ['src/a.ts'] }]
    expectDecodeFailure(() => messagesDecoder({ query: {} })({ items: [malformed], nextCursor: null }, endpoint))
  })

  it('inherits the outer session for a thin placeholder part without sessionID', () => {
    const placeholderID = 'thin_placeholder_msg_real_1'
    const payload = {
      info: { id: 'msg_real_1', sessionID: 'ses_fd0cb39ccffelt4XZZnRYK2vQK', role: 'assistant', time: { created: 10 } },
      parts: [
        {
          type: 'text',
          id: placeholderID,
          messageID: 'msg_real_1',
          text: 'older content omitted',
          hasFull: true,
          omitted: ['reasoning'],
        },
        {
          type: 'text',
          id: 'prt_normal_1',
          sessionID: 'ses_fd0cb39ccffelt4XZZnRYK2vQK',
          messageID: 'msg_real_1',
          text: 'visible content',
        },
      ],
    }

    const result = messagesDecoder({ query: {} })({ items: [payload], nextCursor: null }, endpoint)

    expect(result.items[0]?.parts).toMatchObject([
      {
        id: placeholderID,
        sessionID: 'ses_fd0cb39ccffelt4XZZnRYK2vQK',
        messageID: 'msg_real_1',
        type: 'text',
      },
      {
        id: 'prt_normal_1',
        sessionID: 'ses_fd0cb39ccffelt4XZZnRYK2vQK',
      },
    ])
  })

  it('preserves the top-level tool name from a wire tool part', () => {
    const payload = {
      info: { id: 'msg_tool_1', sessionID: 'ses_1', role: 'assistant', time: { created: 10 } },
      parts: [{
        id: 'prt_tool_1',
        sessionID: 'ses_1',
        messageID: 'msg_tool_1',
        type: 'tool',
        tool: 'read',
        state: { status: 'completed' },
      }],
    }

    const result = messagesDecoder({ query: {} })({ items: [payload], nextCursor: null }, endpoint)

    expect(result.items[0]?.parts[0]).toMatchObject({ type: 'tool', tool: 'read' })
  })

  it('decodes file and directory golden envelopes and rejects unknown file types', () => {
    expect(decodeFileEntries([{ name: 'src', path: 'src', absolute: '/repo/src', type: 'directory', ignored: false }], endpoint)[0]?.type)
      .toBe('directory')
    expect(decodeDirectories({ items: [{ directory: '/repo', title: 'repo', rootSessionCount: 2 }], discoveryComplete: true }, endpoint))
      .toMatchObject({ discoveryComplete: true, items: [{ directory: '/repo' }] })
    expectDecodeFailure(() => decodeFileEntries([{ name: 'x', path: 'x', absolute: '/x', type: 'link', ignored: false }], endpoint))
  })

  it('decodes catalog golden samples including v4.4 model fields and rejects bad cross references', () => {
    expect(decodeAgents([{ name: 'build', description: 'Build agent', mode: 'primary', hidden: null, native: false }], endpoint)[0])
      .toMatchObject({ hidden: null, native: false })
    const golden = {
      providers: [{
        id: 'openai',
        name: 'OpenAI',
        source: 'env',
        models: [{ id: 'gpt-5', name: 'GPT-5', providerID: 'openai', status: 'active', variants: ['high'], limit: { context: 200000, output: 32000 } }],
      }],
      default: { openai: 'gpt-5' },
    }
    expect(decodeProviders(golden, endpoint).providers[0]?.models[0]).toMatchObject({ providerID: 'openai', status: 'active' })
    expectDecodeFailure(() => decodeProviders({ ...golden, default: { openai: 'missing' } }, endpoint))
    expectDecodeFailure(() => decodeProviders({
      providers: [
        { id: 'zeta', name: 'Zeta', models: [] },
        { id: 'alpha', name: 'Alpha', models: [] },
      ],
      default: {},
    }, endpoint))
  })

  it('decodes pending permission envelopes and rejects contradictory authoritative metadata', () => {
    const permission = {
      id: 'perm_1', sessionID: 'ses_1', directory: '/repo', permission: 'bash', patterns: ['git *'],
      metadata: { command: 'git status', nested: { safe: true } }, always: [],
    }
    expect(decodePermissions({ items: [permission], errors: [], authoritativeDirectories: null, discoveryComplete: true }, endpoint).items[0]?.sessionID)
      .toBe('ses_1')
    expectDecodeFailure(() => decodePermissions({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true, truncated: true }, endpoint))
  })

  it('decodes commands with null-tolerant field handling', () => {
    const commands = decodeCommands([
      { name: 'help', description: 'Show help', agent: null, hints: ['$ARGUMENTS'] },
      { name: 'status', description: null, hints: null },
      { name: 'ping', description: 'Ping server' },
    ], endpoint)
    expect(commands).toHaveLength(3)
    expect(commands[0]).toEqual({ name: 'help', description: 'Show help', hints: ['$ARGUMENTS'] })
    expect(commands[1]).toEqual({ name: 'status' })
    expect(commands[2]).toEqual({ name: 'ping', description: 'Ping server' })
    expect(commands[0]).not.toHaveProperty('agent')
    expect(commands[1]).not.toHaveProperty('description')
    expect(commands[1]).not.toHaveProperty('hints')
  })

  it('rejects commands with non-null illegal types', () => {
    expectDecodeFailure(() => decodeCommands([{ name: 'bad', description: 'ok', agent: 123 }], endpoint))
    expectDecodeFailure(() => decodeCommands([{ name: 'bad', description: 'ok', hints: [42] }], endpoint))
  })

  it('decodes agents with null-tolerant description/mode', () => {
    const agents = decodeAgents([
      { name: 'build', description: 'Build agent', mode: 'primary' },
      { name: 'helper', description: null, mode: null },
    ], endpoint)
    expect(agents).toHaveLength(2)
    expect(agents[0]).toMatchObject({ name: 'build', description: 'Build agent', mode: 'primary' })
    expect(agents[1]).toEqual({ name: 'helper' })
    expect(agents[1]).not.toHaveProperty('description')
    expect(agents[1]).not.toHaveProperty('mode')
  })

  it('still rejects agents with empty description/mode', () => {
    expectDecodeFailure(() => decodeAgents([{ name: 'bad', description: '', mode: 'primary' }], endpoint))
    expectDecodeFailure(() => decodeAgents([{ name: 'bad', description: 'ok', mode: '' }], endpoint))
  })

  it('decodes action catalogs and rejects unknown action kinds', () => {
    expect(decodeActionCatalog({ enabled: true, actions: [{ name: 'doctor', kind: 'query', description: 'Health', requireConfirm: false }] }, endpoint))
      .toMatchObject({ enabled: true, actions: [{ kind: 'query' }] })
    expect(decodeActionResult({ kind: 'query', ok: true, markdown: '# Healthy', exit_code: 0, duration_ms: 12, truncated: false, message: null }, endpoint))
      .toMatchObject({ kind: 'query', ok: true, exit_code: 0, duration_ms: 12 })
    expectDecodeFailure(() => decodeActionCatalog({ enabled: true, actions: [{ name: 'x', kind: 'write', description: '', requireConfirm: false }] }, endpoint))
    expectDecodeFailure(() => decodeActionResult({ kind: 'exec', ok: true, exit_code: null, duration_ms: -1, message: null }, endpoint))
  })

  it('decodes sidecar/global diagnostics and rejects a non-v4 schema', () => {
    const sidecar = {
      sidecar: { ok: true, version: '4.12.2' },
      server: { api_version: 4 },
      schema: { version: 4, degraded: false },
      auxiliary: { available: true, mode: 'db' },
    }
    expect(decodeSidecarDiagnostics(sidecar, endpoint).server.api_version).toBe(4)
    expect(decodeGlobalHealth({ healthy: true, version: '1.2.3' }, endpoint)).toEqual({ healthy: true, version: '1.2.3' })
    expectDecodeFailure(() => decodeSidecarDiagnostics({ ...sidecar, schema: { version: 3, degraded: false } }, endpoint))
  })

  it('decodes the two scoped v4 error payloads without inventing session ownership', () => {
    const lastError = {
      name: 'ProviderError', message: 'busy', at: 123, code: 'provider_overloaded',
      provider: 'openai', model: 'gpt-5', retryAfter: 5, quotaResetAt: '2026-08-24T09:00:00Z',
    }
    expect(decodeSessionDigestProperties({
      sessionID: 'ses_1', directory: '/repo', deleted: true, lastError,
    }, endpoint)).toEqual({ sessionID: 'ses_1', directory: '/repo', deleted: true, lastError })
    expect(decodeSessionDigestProperties({
      sessionID: 'ses_1', directory: '/repo', lastError: null,
    }, endpoint)).toMatchObject({ lastError: null })

    expect(decodeGlobalErrorProperties({
      directory: '/repo', name: 'SkillError', message: 'parse failed', at: 124, code: 'skill_parse_failed',
    }, endpoint)).toMatchObject({ directory: '/repo', code: 'skill_parse_failed' })
    expect(decodeGlobalErrorProperties({
      name: 'PluginError', message: 'load failed', at: 125, code: 'plugin_load_failed',
    }, endpoint)).not.toHaveProperty('directory')
  })
})

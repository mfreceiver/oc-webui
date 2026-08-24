import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clear } from '../cache'
import {
  abortSession,
  archiveSession,
  createSession,
  deleteSession,
  executeCommand,
  forkSession,
  getActions,
  getChildren,
  getDiff,
  getExpand,
  getFileRaw,
  getGlobalHealth,
  getMessageFull,
  getPermissions,
  getProviders,
  getQuestions,
  getSession,
  getSessionDetails,
  getSessionStatus,
  getSidecarHealth,
  getTodos,
  invokeAction,
  listAgents,
  listCommands,
  listDirectories,
  listFiles,
  listMessages,
  listSessions,
  rejectQuestion,
  replyPermission,
  replyQuestion,
  revertSession,
  sendPrompt,
  updateSession,
} from './index'

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
}

function sessionGolden(): Record<string, unknown> {
  return {
    id: 's', directory: '/repo', parentID: null, projectID: null, title: 's', agent: null, model: null,
    time: { created: 1, updated: 1, archived: null }, summary: null,
    tokens_input: null, tokens_output: null, tokens_reasoning: null, tokens_cache_read: null, tokens_cache_write: null,
    revert: null, partial: false, degraded: false,
  }
}

function messageGolden(): Record<string, unknown> {
  return {
    info: { id: 'm', sessionID: 's', role: 'assistant', time: { created: 1 } },
    parts: [{ id: 'p', sessionID: 's', messageID: 'm', type: 'text', text: 'hello' }],
  }
}

function responseFor(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://test')
  const method = init?.method ?? 'GET'
  const path = url.pathname
  if (path === '/slimapi/sessions' && method === 'GET') return Promise.resolve(json({ items: [], nextCursor: null, complete: true, degraded: false }))
  if (path === '/slimapi/sessions/status') return Promise.resolve(json({}))
  if (path === '/slimapi/sessions/details') return Promise.resolve(json({ sessions: [], missing: [] }))
  if (path === '/slimapi/session' && method === 'POST') return Promise.resolve(json({ id: 's' }))
  if (path === '/slimapi/session/s' && method === 'GET') return Promise.resolve(json(sessionGolden()))
  if (path === '/slimapi/session/s/fork') return Promise.resolve(json({ id: 'forked' }))
  if (path === '/slimapi/session/s' && method === 'POST') return Promise.resolve(json(sessionGolden()))
  if (path === '/slimapi/sessions/s/todo') return Promise.resolve(json([]))
  if (path === '/slimapi/sessions/s/diff') return Promise.resolve(json([]))
  if (path === '/slimapi/messages/s' && method === 'GET') return Promise.resolve(json({ items: [], nextCursor: null, nextSince: 'next' }))
  if (path === '/slimapi/messages/s/full/m') return Promise.resolve(json(messageGolden()))
  if (path === '/slimapi/messages/s/expand/part_text/m/p') return Promise.resolve(json({ category: 'part_text', messageID: 'm', partID: 'p', data: {} }))
  if (path === '/slimapi/file') return Promise.resolve(json([]))
  if (path === '/slimapi/file/raw') return Promise.resolve(new Response('raw-data'))
  if (path === '/slimapi/directories') return Promise.resolve(json({ items: [], discoveryComplete: true }))
  if (path === '/slimapi/agent' || path === '/slimapi/command') return Promise.resolve(json([]))
  if (path === '/slimapi/config/providers') return Promise.resolve(json({ providers: [], default: {} }))
  if (path === '/slimapi/questions' || path === '/slimapi/permissions') {
    return Promise.resolve(json({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
  }
  if (path === '/slimapi/actions' && method === 'GET') return Promise.resolve(json({ enabled: true, actions: [] }))
  if (path === '/slimapi/actions/doctor') return Promise.resolve(json({
    kind: 'query', ok: true, markdown: 'ok', exit_code: 0, duration_ms: 1, truncated: false, message: null,
  }))
  if (path === '/slimapi/health') return Promise.resolve(json({
    sidecar: { ok: true, version: '4.12.2' }, server: { api_version: 4 },
    schema: { version: 4, degraded: false }, auxiliary: { available: true, mode: 'db' },
  }))
  if (path === '/slimapi/global/health') return Promise.resolve(json({ healthy: true, version: '1' }))
  if (method === 'POST') return Promise.resolve(new Response(null, { status: 204 }))
  return Promise.resolve(new Response('unhandled', { status: 500 }))
}

describe('thin v4 resources', () => {
  beforeEach(() => clear())
  afterEach(() => {
    clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('uses the contract route, method, and query shape for every exported endpoint', async () => {
    const fetchMock = vi.fn<typeof fetch>(responseFor)
    vi.stubGlobal('fetch', fetchMock)
    const directory = { directory: '/repo' }

    await listSessions({ archived: 'all', parent: 'none', search: 'term', cursor: 'c', limit: 25 })
    await getSession('s', directory)
    await getSessionStatus(directory)
    await getSessionDetails(['s'])
    await createSession({ title: 'new' }, directory)
    await updateSession('s', { title: 'renamed' }, directory)
    await archiveSession('s', directory)
    await deleteSession('s', directory)
    await abortSession('s', directory)
    await executeCommand('s', { command: 'test', arguments: '--run' }, directory)
    await getTodos('s', directory)
    await getChildren('s', directory)
    await getDiff('s', 'm', directory)
    await expect(forkSession('s', { messageID: 'm' }, directory)).resolves.toEqual({ id: 'forked' })
    await revertSession('s', { messageID: 'm', partID: 'p' }, directory)
    await listMessages('s', { since: 'old', limit: 10 }, directory)
    await getMessageFull('s', 'm', directory)
    await getExpand('s', 'part_text', 'm', 'p', directory)
    await sendPrompt('s', { parts: [{ type: 'text', text: 'hello' }] }, directory)
    await listFiles('src', directory)
    await listDirectories()
    await expect((await getFileRaw('src/a.ts', directory)).text()).resolves.toBe('raw-data')
    await listAgents()
    await listCommands()
    await getProviders()
    await getQuestions()
    await getPermissions()
    await replyQuestion('q', [['yes']], directory)
    await rejectQuestion('q', directory)
    await replyPermission('s', 'perm', 'once', directory)
    await getActions()
    await invokeAction('doctor', { verbose: true })
    await getSidecarHealth()
    await getGlobalHealth()

    const calls = fetchMock.mock.calls.map(([input, init]) => {
      const url = new URL(String(input), 'http://test')
      return { method: init?.method ?? 'GET', path: url.pathname, query: url.searchParams, init }
    })
    const signatures = calls.map(({ method, path }) => `${method} ${path}`)
    expect(signatures).toEqual([
      'GET /slimapi/sessions', 'GET /slimapi/session/s', 'GET /slimapi/sessions/status',
      'POST /slimapi/sessions/details', 'POST /slimapi/session', 'POST /slimapi/session/s',
      'POST /slimapi/session/s/archive', 'POST /slimapi/session/s/delete', 'POST /slimapi/session/s/abort',
      'POST /slimapi/session/s/command', 'GET /slimapi/sessions/s/todo', 'GET /slimapi/sessions',
      'GET /slimapi/sessions/s/diff', 'POST /slimapi/session/s/fork', 'POST /slimapi/session/s/revert',
      'GET /slimapi/messages/s', 'GET /slimapi/messages/s/full/m', 'GET /slimapi/messages/s/expand/part_text/m/p',
      'POST /slimapi/session/s/prompt_async', 'GET /slimapi/file', 'GET /slimapi/directories',
      'GET /slimapi/file/raw', 'GET /slimapi/agent', 'GET /slimapi/command', 'GET /slimapi/config/providers',
      'GET /slimapi/questions', 'GET /slimapi/permissions', 'POST /slimapi/question/q/reply',
      'POST /slimapi/question/q/reject', 'POST /slimapi/session/s/permissions/perm', 'GET /slimapi/actions',
      'POST /slimapi/actions/doctor', 'GET /slimapi/health', 'GET /slimapi/global/health',
    ])
    expect(calls.every(({ query }) => query.get('v') === '4')).toBe(true)
    expect(calls[0]?.query.get('directory')).toBeNull()
    expect(calls[0]?.query.get('archived')).toBe('all')
    expect(calls[0]?.query.get('limit')).toBe('25')
    expect(calls[1]?.query.get('directory')).toBe('/repo')
    expect(calls[11]?.query.get('parent')).toBe('s')
    expect(calls[11]?.query.get('limit')).toBe('500')
    expect(calls[11]?.query.get('directory')).toBeNull()
    expect(calls[12]?.query.get('messageID')).toBe('m')
    expect(calls[15]?.query.get('since')).toBe('old')
    expect(calls[19]?.query.get('path')).toBe('src')
    expect(calls[21]?.query.get('path')).toBe('src/a.ts')
    expect(calls[20]?.query.get('directory')).toBeNull()
    expect(calls[25]?.query.get('directory')).toBeNull()
    expect(calls[27]?.init?.body).toBe('{"answers":[["yes"]]}')
    expect(calls[29]?.init?.body).toBe('{"response":"once"}')
  })
})

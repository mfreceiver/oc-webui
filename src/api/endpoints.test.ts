/**
 * endpoints.test.ts —— M1 只读端点层全矩阵（mvp-plan §6.2 双模）。
 *
 * 模式判定缓存在模块级，故每个用例 vi.resetModules() + 动态 import 取新实例；
 * fetch 用 vi.stubGlobal 全局替换（requests 记录 url+headers 供形状断言）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_VERSION } from '../version'

type Endpoints = typeof import('./endpoints')

async function loadEndpoints(): Promise<Endpoints> {
  vi.resetModules()
  return await import('./endpoints')
}

/* ----------------------------- fetch mock 基座 ----------------------------- */

interface RecordedRequest {
  url: string
  headers: Record<string, string>
  method?: string
  body?: string
}

let calls: RecordedRequest[] = []
let fetchMock: ReturnType<typeof vi.fn>

function installFetch(respond: (url: string) => Response | Promise<Response>): void {
  calls = []
  fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push({
      url,
      headers: (init?.headers as Record<string, string> | undefined) ?? {},
      method: init?.method,
      body: typeof init?.body === 'string' ? init.body : undefined,
    })
    return await respond(url)
  })
  vi.stubGlobal('fetch', fetchMock)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs() // B5b-1：§5.3 开关 stubEnv 复位
})

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: init.headers,
  })
}

/** 按 path（去 query）分发；versions 响应用工厂（Response body 只能读一次）。 */
function route(versions: () => Response, rest: (url: string) => Response): (url: string) => Response {
  return (url: string) => (pathOf(url) === '/slimapi/versions' ? versions() : rest(url))
}

function pathOf(url: string): string {
  return url.split('?')[0]
}

function queryOf(url: string): URLSearchParams {
  const i = url.indexOf('?')
  return new URLSearchParams(i === -1 ? '' : url.slice(i + 1))
}

function headerGet(headers: Record<string, string>, lowerName: string): string | undefined {
  const hit = Object.keys(headers).find((k) => k.toLowerCase() === lowerName)
  return hit === undefined ? undefined : headers[hit]
}

const VERSIONS_V3 = {
  current: 3,
  available: [2, 3],
  capabilities: { '3': { envelope: ['messages', 'sessions'], directoryQuery: true } },
  sidecarVersion: '1.7.0',
}
const versionsV3 = () => jsonResponse(VERSIONS_V3)
const versions404Thin = () => jsonResponse({ code: 'thin_route_not_found' }, { status: 404 })
const versions404Fastapi = () => jsonResponse({ detail: 'Not Found' }, { status: 404 })
const versions400Required = () =>
  jsonResponse({ code: 'version_required', accepted: [2, 2] }, { status: 400 })

describe('wire version helpers', () => {
  it.each([
    { client: [3], available: [3], selected: 3 },
    { client: [3], available: [3, 4], selected: 3 },
    { client: [3], available: [4], selected: null },
    { client: [3, 4], available: [3], selected: 3 },
    { client: [3, 4], available: [3, 4], selected: 4 },
    { client: [3, 4], available: [4], selected: 4 },
  ])(
    'selectWireVersion($client, $available) => $selected',
    async ({ client, available, selected }) => {
      const { selectWireVersion } = await loadEndpoints()
      expect(selectWireVersion(client, available)).toBe(selected)
    },
  )

  it('v4FeatureEnabled：只在 selectedWireVersion=4 时逐键检查 capabilities["4"]', async () => {
    const { v4FeatureEnabled } = await loadEndpoints()
    const capabilities = { '4': { globalSessions: true, sseReplay: false } }
    expect(v4FeatureEnabled(3, capabilities, 'globalSessions')).toBe(false)
    expect(v4FeatureEnabled(4, capabilities, 'globalSessions')).toBe(true)
    expect(v4FeatureEnabled(4, capabilities, 'sseReplay')).toBe(false)
    expect(v4FeatureEnabled(4, capabilities, 'qpImmediateFull')).toBe(false)
  })

  it('isGlobalSessionsMode：未协商（cachedMode=null）→ false（legacy 语义）', async () => {
    const { isGlobalSessionsMode } = await loadEndpoints()
    expect(isGlobalSessionsMode()).toBe(false)
  })

  it('isGlobalSessionsMode 双保险：selectedWireVersion=4 且 capabilities["4"].globalSessions===true 才 true', async () => {
    // 门闩满足 → true
    installFetch(route(versionsV4, () => jsonResponse({})))
    {
      const { detectApiMode, isGlobalSessionsMode } = await loadEndpoints()
      await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
      expect(isGlobalSessionsMode()).toBe(true)
    }
    // selectedWireVersion=4 但 globalSessions 缺失 → 协商层已降回 3 → false
    installFetch(
      route(
        () =>
          jsonResponse({
            ...VERSIONS_V4,
            capabilities: { '4': { auxiliaryFilters: true, sseReplay: true, qpImmediateFull: true } },
          }),
        () => jsonResponse({}),
      ),
    )
    {
      const { detectApiMode, isGlobalSessionsMode } = await loadEndpoints()
      await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 3 })
      expect(isGlobalSessionsMode()).toBe(false)
    }
  })
})

/* ------------------------------ detectApiMode ------------------------------ */

describe('detectApiMode', () => {
  it('v3：200 + available 含 3 → mode=v3 且携带 versions 体；探测请求不带任何头', async () => {
    installFetch(route(versionsV3, () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    const info = await detectApiMode()
    expect(info.mode).toBe('v3')
    expect(info.selectedWireVersion).toBe(3)
    expect(info.versions).toEqual(VERSIONS_V3)
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('/slimapi/versions')
    expect(Object.keys(calls[0].headers).length).toBe(0)
  })

  it('fail-closed：available 含字符串 "3" → reject（元素须为 number 整数，禁止宽容转换）', async () => {
    installFetch(route(() => jsonResponse({ current: 3, available: ['3'] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：available 重复 [3,3] → reject（唯一升序）', async () => {
    installFetch(route(() => jsonResponse({ current: 3, available: [3, 3] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：available 乱序 [3,2] → reject（唯一升序）', async () => {
    installFetch(route(() => jsonResponse({ current: 3, available: [3, 2] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：available 含非整数 2.5 → reject', async () => {
    installFetch(route(() => jsonResponse({ current: 3, available: [2.5, 3] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：available 含 null 元素 → reject', async () => {
    installFetch(route(() => jsonResponse({ current: 2, available: [2, null] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：current 非整数（字符串 "3"）→ reject', async () => {
    installFetch(route(() => jsonResponse({ current: '3', available: [2, 3] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：current 缺失 → reject', async () => {
    installFetch(route(() => jsonResponse({ available: [2, 3] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：current ∉ available（{current:2,available:[3]}）→ reject，不得判 v3', async () => {
    installFetch(route(() => jsonResponse({ current: 2, available: [3] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：available 空数组 → reject（current ∈ available 不变量不可满足）', async () => {
    installFetch(route(() => jsonResponse({ current: 3, available: [] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('v2：404 thin_route_not_found → v2（versions 未上线）', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([])))
    const { detectApiMode } = await loadEndpoints()
    const info = await detectApiMode()
    expect(info.mode).toBe('v2')
    expect(info.selectedWireVersion).toBe(2)
    expect(info.versions).toBeUndefined()
  })

  it('v2：404 FastAPI 默认体 → v2', async () => {
    installFetch(route(versions404Fastapi, () => jsonResponse([])))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v2' })
  })

  it('v2：400 version_required → v2（v1.6.0 门禁中间件先于路由拒裸请求）', async () => {
    installFetch(route(versions400Required, () => jsonResponse([])))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v2' })
  })

  it('v2：200 + available 仅 [2] → v2（v3-aware sidecar 明示未公告 v3）', async () => {
    installFetch(
      route(() => jsonResponse({ current: 2, available: [2] }), () => jsonResponse([])),
    )
    const { detectApiMode } = await loadEndpoints()
    const info = await detectApiMode()
    expect(info.mode).toBe('v2')
    expect(info.selectedWireVersion).toBe(2)
    expect(info.versions).toBeUndefined()
  })

  it('V3-only：available 仅 [4] 时 fail-closed', async () => {
    installFetch(route(() => jsonResponse({ current: 4, available: [4] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  it('V3-only：available [3,4] 无 capabilities → 门闩不满足仍选 3', async () => {
    installFetch(route(() => jsonResponse({ current: 4, available: [3, 4] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v3', selectedWireVersion: 3 })
  })

  /*
   * T1 协商门闩矩阵（v4-adoption-plan Task 1）：
   *   404→v2（上文 versions404 例）｜400 version_required→v2（上文例）｜[3]→3（上文 [2,3] 例）
   *   [3,4]+cap→4｜[4]+cap→4（下方）｜[3,4]无cap→3（上方例）｜[4]无cap→fail-closed（上方例）
   *   无交集→错误｜畸形→错误（下方/上文 malformed 例）
   */
  it('T1 门闩：[3,4] + capabilities["4"].globalSessions=true → selectedWireVersion=4', async () => {
    installFetch(route(versionsV4, () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({
      mode: 'v3',
      selectedWireVersion: 4,
      versions: { current: 4, available: [3, 4] },
    })
  })

  it('T1 门闩：仅 [4] + capabilities["4"].globalSessions=true → selectedWireVersion=4', async () => {
    installFetch(
      route(
        () => jsonResponse({ ...VERSIONS_V4, available: [4] }),
        () => jsonResponse({}),
      ),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v3', selectedWireVersion: 4 })
  })

  it('T1 门闩：[4] 但 globalSessions=false → fail-closed（无 3 可降级）', async () => {
    installFetch(
      route(
        () =>
          jsonResponse({
            current: 4,
            available: [4],
            capabilities: { '4': { globalSessions: false, sseReplay: true } },
          }),
        () => jsonResponse({}),
      ),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  it('T1 门闩：无交集（available 仅 [5]）→ fail-closed unsupported_version', async () => {
    installFetch(
      route(() => jsonResponse({ current: 5, available: [5] }), () => jsonResponse({})),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  it('available [2,3]（无 4）→ selectedWireVersion=3（clientSupported 含 4 但服务端未公告）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v3', selectedWireVersion: 3 })
  })

  it('fail-closed：500 → reject ApiError', async () => {
    installFetch(route(() => new Response('oops', { status: 500 }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({
      name: 'ApiError',
      code: 'http_500',
      httpStatus: 500,
    })
  })

  it('fail-closed：400 非 version_required → reject', async () => {
    installFetch(
      route(() => jsonResponse({ code: 'directory_conflict' }, { status: 400 }), () =>
        jsonResponse({}),
      ),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({
      code: 'directory_conflict',
      httpStatus: 400,
    })
  })

  it('fail-closed：200 畸形体（缺 available）→ reject malformed_response', async () => {
    installFetch(route(() => jsonResponse({ current: 3 }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：200 畸形体（available 非数组）→ reject', async () => {
    installFetch(
      route(() => jsonResponse({ current: 3, available: '3' }), () => jsonResponse({})),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：200 非 JSON → reject malformed_response', async () => {
    installFetch(route(() => new Response('not json'), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：200 数组体 → reject（响应必须为对象）', async () => {
    installFetch(route(() => jsonResponse([3]), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fail-closed：网络错误 → reject network_error', async () => {
    installFetch(() => Promise.reject(new TypeError('fetch failed')))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({
      code: 'network_error',
      httpStatus: 0,
    })
  })

  it('缓存：顺序 + 并发重复调用只发一次探测，结果同源', async () => {
    let versionsFetches = 0
    installFetch(
      route(
        () => {
          versionsFetches += 1
          return versionsV3()
        },
        () => jsonResponse({}),
      ),
    )
    const { detectApiMode } = await loadEndpoints()
    const first = await detectApiMode()
    const second = await detectApiMode()
    const [third, fourth] = await Promise.all([detectApiMode(), detectApiMode()])
    expect(versionsFetches).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(fourth.mode).toBe('v3')
  })

  it('失败不缓存：reject 后下次调用重新探测', async () => {
    installFetch(() => Promise.reject(new TypeError('down')))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'network_error' })
    installFetch(route(versionsV3, () => jsonResponse({})))
    const info = await detectApiMode()
    expect(info.mode).toBe('v3')
  })
})

/* ------------------------------ v3 模式请求 ------------------------------ */

describe('v3 模式', () => {
  it('getSessions：URL 带 v=3&directory= 与业务参数；头仅 X-Client-*；envelope {items,complete} 归一', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ id: 's1', directory: '/w' }], complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({
      directory: '/work dir',
      search: 'hello world',
      roots: true,
      limit: 50,
      start: 1750000000000,
    })
    expect(page).toEqual({
      items: [{ id: 's1', directory: '/w' }],
      nextCursor: null,
      complete: true,
    })
    expect(pathOf(calls[1].url)).toBe('/slimapi/sessions')
    const q = queryOf(calls[1].url)
    expect(q.get('v')).toBe('3')
    expect(q.get('directory')).toBe('/work dir')
    expect(q.get('search')).toBe('hello world')
    expect(q.get('roots')).toBe('true')
    expect(q.get('limit')).toBe('50')
    expect(q.get('start')).toBe('1750000000000')
    const h = calls[1].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
  })

  it('getSessions：complete=false 透传；roots 显式 true 缺省不发', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [], complete: false })))
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.complete).toBe(false)
    expect(queryOf(calls[1].url).get('roots')).toBeNull()
  })

  it('getMessages：envelope {items,nextCursor:null} → complete=true', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1', { before: 'cur_9', limit: 30, directory: '/d' })
    expect(page).toEqual({
      items: [{ info: {}, parts: [] }],
      nextCursor: null,
      complete: true,
    })
    expect(pathOf(calls[1].url)).toBe('/slimapi/messages/ses_1')
    const q = queryOf(calls[1].url)
    expect(q.get('before')).toBe('cur_9')
    expect(q.get('limit')).toBe('30')
    expect(q.get('v')).toBe('3')
    expect(q.get('directory')).toBe('/d')
  })

  it('getMessages：nextCursor 非空 → complete=false', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: 'cur_1' })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.nextCursor).toBe('cur_1')
    expect(page.complete).toBe(false)
  })

  it('getMessages：sid 编码进路径', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [], nextCursor: null })))
    const { getMessages } = await loadEndpoints()
    await getMessages('ses/needs encoding')
    expect(pathOf(calls[1].url)).toBe('/slimapi/messages/ses%2Fneeds%20encoding')
  })

  it('getMessageFull：路径 /full/{mid} + v=3&directory=；返回裸 MessageSkeleton', async () => {
    const full = { info: { id: 'msg_1', role: 'user' }, parts: [{ id: 'p1' }] }
    installFetch(route(versionsV3, () => jsonResponse(full)))
    const { getMessageFull } = await loadEndpoints()
    const body = await getMessageFull('ses_1', 'msg_1', '/w')
    expect(body).toEqual(full)
    expect(pathOf(calls[1].url)).toBe('/slimapi/messages/ses_1/full/msg_1')
    const q = queryOf(calls[1].url)
    expect(q.get('v')).toBe('3')
    expect(q.get('directory')).toBe('/w')
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it('getSessionStatus：rev3 裸 Record 直通且不消费 directory', async () => {
    const record = { ses_1: { type: 'busy', turn: 2 }, ses_2: { type: 'idle' } }
    installFetch(route(versionsV3, () => jsonResponse(record)))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual(record)
    expect(pathOf(calls[1].url)).toBe('/slimapi/sessions/status')
    expect(queryOf(calls[1].url).get('v')).toBe('3')
    expect(queryOf(calls[1].url).get('directory')).toBeNull()
  })

  it('getSessionStatus：旧草案 envelope items=Record 归一', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: { ses_1: { type: 'idle' } } })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual({ ses_1: { type: 'idle' } })
  })

  it('getSessionStatus：旧草案 envelope items=[{sid,…}] 折叠为 Record（剥 id 键）', async () => {
    installFetch(
      route(versionsV3, () =>
        jsonResponse({ items: [{ sid: 'ses_1', type: 'busy', turnIncarnation: 3 }] }),
      ),
    )
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual({
      ses_1: { type: 'busy', turnIncarnation: 3 },
    })
  })

  it('getSessionStatus：旧草案 envelope items=[{sessionID,…}] 折叠', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ sessionID: 'ses_2', type: 'retry', turn: 5 }] })),
    )
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual({ ses_2: { type: 'retry', turn: 5 } })
  })

  it('getDirectories：两模式同形 envelope，返回 items', async () => {
    const items = [{ directory: '/w', title: 'w' }]
    installFetch(
      route(versionsV3, () => jsonResponse({ items, discoveryComplete: true })),
    )
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).resolves.toEqual(items)
    expect(queryOf(calls[1].url).get('v')).toBe('3')
  })
})

/* --------------------------- slimapi 3.1.0 expand --------------------------- */

describe('getExpand', () => {
  it('text fragment：返回 message/part envelope，并使用 v3 query + directory', async () => {
    const fragment = {
      category: 'part_text',
      messageID: 'msg_1',
      partID: 'part_1',
      data: { text: 'expanded text' },
    }
    installFetch(route(versionsV3, () => jsonResponse(fragment)))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1', { directory: '/work' }))
      .resolves.toEqual(fragment)
    expect(pathOf(calls[1].url)).toBe('/slimapi/messages/ses_1/expand/part_text/msg_1/part_1')
    expect(queryOf(calls[1].url).get('v')).toBe('3')
    expect(queryOf(calls[1].url).get('directory')).toBe('/work')
  })

  it('v3 注入 wireVersion=4：expand URL 跟随 selectedWireVersion', async () => {
    const fragment = {
      category: 'part_text',
      messageID: 'msg_1',
      partID: 'part_1',
      data: { text: 'expanded text' },
    }
    installFetch(route(versionsV3, () => jsonResponse(fragment)))
    const { getExpand } = await loadEndpoints()
    await expect(
      getExpand('ses_1', 'part_text', 'msg_1', 'part_1', {
        directory: '/work',
        mode: 'v3',
        wireVersion: 4,
      }),
    ).resolves.toEqual(fragment)
    expect(pathOf(calls[0].url)).toBe('/slimapi/messages/ses_1/expand/part_text/msg_1/part_1')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
  })

  it('state input fragment：保留 object|null data 形态', async () => {
    const fragment = {
      category: 'part_state_input_full',
      messageID: 'msg_1',
      partID: 'tool_1',
      data: { input: { command: 'pwd' } },
    }
    installFetch(route(versionsV3, () => jsonResponse(fragment)))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_state_input_full', 'msg_1', 'tool_1')).resolves.toEqual(fragment)
  })

  it.each([
    [404, 'expand_target_not_found'],
    [400, 'expand_category_mismatch'],
    [413, 'expand_fragment_too_large'],
    [502, 'upstream_invalid_shape'],
  ])('maps %s expand error without changing its code', async (status, code) => {
    installFetch(route(versionsV3, () => jsonResponse({ code }, { status })))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1')).rejects.toMatchObject({
      code,
      httpStatus: status,
    })
  })

  it('fail-closed：fragment envelope/data 形态非法 → malformed_response', async () => {
    installFetch(
      route(versionsV3, () =>
        jsonResponse({ category: 'part_text', messageID: 'msg_1', partID: 'part_1', data: { text: 42 } }),
      ),
    )
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

  it('v2 显式调用拒绝，不发起请求', async () => {
    installFetch(() => jsonResponse({}))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1', { mode: 'v2' })).rejects.toMatchObject({
      code: 'unsupported_version',
      httpStatus: 400,
    })
    expect(calls).toHaveLength(0)
  })
})

/* ------------------------------ v2 模式请求 ------------------------------ */

describe('v2 模式', () => {
  it('getSessions：版本头+目录头注入，URL 无 v/directory；X-Complete=true', async () => {
    installFetch(
      route(
        versions404Thin,
        () => jsonResponse([{ id: 's1', directory: '/d' }], { headers: { 'X-Complete': 'true' } }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ directory: '/d', roots: true })
    expect(page).toEqual({ items: [{ id: 's1', directory: '/d' }], nextCursor: null, complete: true })
    expect(pathOf(calls[1].url)).toBe('/slimapi/sessions')
    expect(queryOf(calls[1].url).get('v')).toBeNull()
    expect(queryOf(calls[1].url).get('directory')).toBeNull()
    expect(queryOf(calls[1].url).get('roots')).toBe('true')
    const h = calls[1].headers
    expect(headerGet(h, 'x-slimapi-version')).toBe('2')
    expect(headerGet(h, 'x-opencode-directory')).toBe('/d')
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
  })

  it('getSessions：X-Complete=false → complete=false', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse([], { headers: { 'X-Complete': 'false' } })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.complete).toBe(false)
  })

  it('getSessions：X-Complete 头缺失 → 保守缺省 complete=false', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([])))
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.complete).toBe(false)
  })

  it('getSessions：业务参数 search/limit/start 透传（start=epoch-ms 水位）', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([], { headers: { 'X-Complete': 'true' } })))
    const { getSessions } = await loadEndpoints()
    await getSessions({ search: 'refactor', limit: 25, start: 1750000000123 })
    const q = queryOf(calls[1].url)
    expect(q.get('search')).toBe('refactor')
    expect(q.get('limit')).toBe('25')
    expect(q.get('start')).toBe('1750000000123')
  })

  it('getMessages：X-Next-Cursor 有值 → nextCursor 透传 + complete=false', async () => {
    installFetch(
      route(versions404Thin, () =>
        jsonResponse([{ info: {}, parts: [] }], { headers: { 'X-Next-Cursor': 'cur_7' } }),
      ),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1', { limit: 100 })
    expect(page).toEqual({ items: [{ info: {}, parts: [] }], nextCursor: 'cur_7', complete: false })
    const h = calls[1].headers
    expect(headerGet(h, 'x-slimapi-version')).toBe('2')
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
  })

  it('getMessages：X-Next-Cursor 无头 → nextCursor=null + complete=true', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([{ info: {}, parts: [] }])))
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.nextCursor).toBeNull()
    expect(page.complete).toBe(true)
  })

  it('getMessages：before 游标透传', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([])))
    const { getMessages } = await loadEndpoints()
    await getMessages('ses_1', { before: 'cur_7' })
    expect(queryOf(calls[1].url).get('before')).toBe('cur_7')
  })

  it('getSessionStatus：裸 Record 直通（v2 形态）且无目录头', async () => {
    const record = { ses_1: { type: 'retry', turn: 1 } }
    installFetch(route(versions404Thin, () => jsonResponse(record)))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual(record)
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBeUndefined()
  })

  it('getMessageFull：directory 走头；返回裸对象', async () => {
    const full = { info: { id: 'm1' }, parts: [] }
    installFetch(route(versions404Thin, () => jsonResponse(full)))
    const { getMessageFull } = await loadEndpoints()
    await expect(getMessageFull('ses_1', 'm1', '/w')).resolves.toEqual(full)
    expect(pathOf(calls[1].url)).toBe('/slimapi/messages/ses_1/full/m1')
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBe('/w')
  })

  it('getDirectories：v2 同形 envelope {items,discoveryComplete}', async () => {
    const items = [{ directory: '/a' }, { directory: '/b' }]
    installFetch(route(versions404Thin, () => jsonResponse({ items, discoveryComplete: false })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).resolves.toEqual(items)
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBe('2')
  })
})

/* --------------------------- v3 envelope 严格校验（F2） --------------------------- */

describe('v3 envelope 严格校验', () => {
  it('messages：nextCursor=123 → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [], nextCursor: 123 })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：缺 nextCursor → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [] })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：nextCursor 空串 → reject（退化游标 fail-closed，防 before= 空翻页死循环）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [], nextCursor: '' })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：complete 非布尔 → reject', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [], nextCursor: null, complete: 'yes' })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：complete=true 与 nextCursor 非 null 矛盾 → 推导为准 complete=false，不报错', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [], nextCursor: 'c1', complete: true })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.nextCursor).toBe('c1')
    expect(page.complete).toBe(false)
  })

  it('messages：complete=false 且 nextCursor=null → complete=true（推导）', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [], nextCursor: null, complete: false })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.complete).toBe(true)
  })

  it('sessions：缺 complete → reject（不再静默 false）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [] })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions：complete 非布尔 → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [], complete: 'true' })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions：旧草案 nextCursor 显式 string → 宽容通过，nextCursor 归 null', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [], complete: true, nextCursor: 'c1' })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.nextCursor).toBeNull()
    expect(page.complete).toBe(true)
  })

  it('sessions：旧草案 nextCursor=123 → reject（类型非法）', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [], complete: true, nextCursor: 123 })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* --------------------------- status entry 严格校验（F3） --------------------------- */

describe('sessions/status entry 校验', () => {
  it('数组折叠条目缺 type → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [{ sid: 'ses_1', turn: 2 }] })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('数组折叠条目 type 非法 → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [{ sid: 'ses_1', type: 'x' }] })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('裸 Record 条目 type 非法 → reject（v3）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ ses_1: { type: 'zombie' } })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('裸 Record 条目非对象 → reject（v2）', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ ses_1: 'busy' })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('v2 裸 Record 条目缺 type → reject', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ ses_1: { turnIncarnation: 2 } })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* --------------------------- items 元素级校验（F4） --------------------------- */

describe('items 元素级结构校验（F4，v2/v3 同规 fail-closed）', () => {
  it('sessions（v2）items 含 null → reject', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse([null], { headers: { 'X-Complete': 'true' } })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v2）items 元素缺非空 id → reject', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse([{ title: 'x' }], { headers: { 'X-Complete': 'true' } })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v3）envelope items 含 null → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [null], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v3）items 元素 id 空串 → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [{ id: '' }], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v2）items 元素缺 directory → reject（§6.1 不变量锚点）', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse([{ id: 's1' }], { headers: { 'X-Complete': 'true' } })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v2）directory 空串 → reject', async () => {
    installFetch(
      route(versions404Thin, () =>
        jsonResponse([{ id: 's1', directory: '' }], { headers: { 'X-Complete': 'true' } }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v3）items 元素缺 directory → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [{ id: 's1' }], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（v3）directory 空串 → reject', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ id: 's1', directory: '' }], complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（v2）裸数组含 null → reject', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([null])))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（v2）元素缺 parts → reject', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([{ info: { id: 'm1' } }])))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（v3）items 含 null → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [null], nextCursor: null })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（v3）元素缺 info → reject', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ parts: [] }], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（v2）items 含 null → reject', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ items: [null], discoveryComplete: true })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（v2）元素缺 directory 字段 → reject', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ items: [{ title: 'a' }], discoveryComplete: true })),
    )
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（v3）items 含 null → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [null], discoveryComplete: true })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（v3）元素 directory 空串 → reject', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [{ directory: '' }], discoveryComplete: true })),
    )
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getMessageFull：缺 parts → reject', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ info: { id: 'm1' } })))
    const { getMessageFull } = await loadEndpoints()
    await expect(getMessageFull('ses_1', 'm1')).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* ------------------------------ 错误传播/畸形 ------------------------------ */

describe('错误传播与 fail-closed', () => {
  it('404 session_not_found → reject ApiError{code,httpStatus}', async () => {
    installFetch(
      route(versions404Thin, () =>
        jsonResponse({ code: 'session_not_found', sessionID: 'ses_x' }, { status: 404 }),
      ),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_x')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'session_not_found',
      httpStatus: 404,
    })
  })

  it('v3 模式业务 4xx 同样经 apiErrorFromResponse 抛 ApiError', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ code: 'transform_busy', retry_after: 2 }, { status: 503 })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({
      code: 'transform_busy',
      httpStatus: 503,
      retryAfterSeconds: 2,
    })
  })

  it('getDirectories 畸形 body（缺 items）→ fail-closed', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ discoveryComplete: true })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getDirectories 畸形 body（items 非数组）→ fail-closed（v2）', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ items: {} })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getSessions（v2）响应非裸数组 → fail-closed', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ items: [] })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getSessionStatus items[] 元素缺 id 键 → fail-closed', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ items: [{ type: 'busy' }] })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('业务请求网络错误 → reject network_error', async () => {
    installFetch((url: string) =>
      pathOf(url) === '/slimapi/versions'
        ? versions404Thin()
        : Promise.reject(new TypeError('conn reset')),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'network_error', httpStatus: 0 })
  })
})

/* ---------------------------------------------------------------------------
 * M2 写路径（v2 catch-all / v3 §10.b 收编路由）
 * ------------------------------------------------------------------------- */

describe('写路径 v2 模式（catch-all：legacy 路径 + directory 头）', () => {
  it('sendPrompt：POST /session/{sid}/prompt_async + 头 + body 透传', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({ messageID: 'msg_1', sequence: 7 })))
    const { sendPrompt } = await loadEndpoints()
    const ack = await sendPrompt(
      'ses_1',
      { parts: [{ type: 'text', text: 'hello' }], agent: 'build' },
      '/work/dir',
    )
    expect(ack).toEqual({ messageID: 'msg_1', sequence: 7 })
    expect(calls).toHaveLength(1) // 写端点不依赖 detectApiMode（mode 显式传参）
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toBe('/session/ses_1/prompt_async')
    const h = calls[0].headers
    expect(headerGet(h, 'x-opencode-directory')).toBe('/work/dir')
    expect(headerGet(h, 'x-slimapi-version')).toBe('2')
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({
      parts: [{ type: 'text', text: 'hello' }],
      agent: 'build',
    })
  })

  it('abortSession：POST /session/{sid}/abort + directory 头，无 body 无 Content-Type', async () => {
    installFetch(route(versions404Thin, () => new Response(null, { status: 200 })))
    const { abortSession } = await loadEndpoints()
    await expect(abortSession('ses_1', '/d')).resolves.toEqual({})
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toBe('/session/ses_1/abort')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe('/d')
    expect(headerGet(calls[0].headers, 'content-type')).toBeUndefined()
    expect(calls[0].body).toBeUndefined()
  })

  it('questionReply：POST /question/{qid}/reply 带目录头（v2-contract :60 per-Location）；body {answers}', async () => {
    installFetch(route(versions404Thin, () => jsonResponse(true)))
    const { questionReply } = await loadEndpoints()
    await questionReply('q_1', [['optA'], ['b1', 'b2']], '/卡片目录')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toBe('/question/q_1/reply')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe('/卡片目录')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ answers: [['optA'], ['b1', 'b2']] })
  })

  it('questionReject：POST /question/{qid}/reject 无 body', async () => {
    installFetch(route(versions404Thin, () => jsonResponse(true)))
    const { questionReject } = await loadEndpoints()
    await questionReject('q_1', '/d')
    expect(calls[0].url).toBe('/question/q_1/reject')
    expect(calls[0].body).toBeUndefined()
    expect(headerGet(calls[0].headers, 'content-type')).toBeUndefined()
  })

  it('permissionReply：POST /permission/{pid}/reply（legacy，无 sid 进路径）；body {reply,message?}', async () => {
    installFetch(route(versions404Thin, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_9', 'once', '/d', '可以')
    expect(calls[0].url).toBe('/permission/perm_9/reply')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe('/d')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'once', message: '可以' })
  })

  it('permissionReply：message 缺省 → body 仅 {reply}', async () => {
    installFetch(route(versions404Thin, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_9', 'reject', '/d')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'reject' })
  })

  it('sid 含路径字符 → URL 编码', async () => {
    installFetch(route(versions404Thin, () => jsonResponse({})))
    const { sendPrompt } = await loadEndpoints()
    await sendPrompt('ses/needing enc', { parts: [{ type: 'text', text: 'x' }] }, '/d')
    expect(calls[0].url).toBe('/session/ses%2Fneeding%20enc/prompt_async')
  })
})

describe('写路径 v3 模式（§10.b 收编路由：/slimapi 前缀 + ?v=3&directory=，零目录/版本头）', () => {
  it('sendPrompt：POST /slimapi/session/{sid}/prompt_async?v=3&directory=；头仅 X-Client-*+JSON', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ messageID: 'm1' })))
    const { sendPrompt } = await loadEndpoints()
    await sendPrompt('ses_1', { parts: [{ type: 'text', text: 'hi' }] }, '/work dir', 'v3')
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1/prompt_async')
    const q = queryOf(calls[0].url)
    expect(q.get('v')).toBe('3')
    expect(q.get('directory')).toBe('/work dir')
    const h = calls[0].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
    expect(headerGet(h, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ parts: [{ type: 'text', text: 'hi' }] })
  })

  it('abortSession：POST /slimapi/session/{sid}/abort?v=3&directory=，无 body', async () => {
    installFetch(route(versionsV3, () => new Response(null, { status: 200 })))
    const { abortSession } = await loadEndpoints()
    await abortSession('ses_1', '/d', 'v3')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1/abort')
    expect(queryOf(calls[0].url).get('v')).toBe('3')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(calls[0].body).toBeUndefined()
  })

  it('questionReply：POST /slimapi/question/{qid}/reply?v=3&directory=（§10.b #10 全消费）', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { questionReply } = await loadEndpoints()
    await questionReply('q_1', [['a']], '/d', 'v3')
    expect(pathOf(calls[0].url)).toBe('/slimapi/question/q_1/reply')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
  })

  it('questionReject：POST /slimapi/question/{qid}/reject?v=3&directory=', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { questionReject } = await loadEndpoints()
    await questionReject('q_1', '/d', 'v3')
    expect(pathOf(calls[0].url)).toBe('/slimapi/question/q_1/reject')
    expect(queryOf(calls[0].url).get('v')).toBe('3')
  })

  it('permissionReply：POST /slimapi/session/{sid}/permissions/{pid}?v=3&directory=（§10.b #9 路径含 sid）', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_7', 'perm_9', 'always', '/d', undefined, 'v3')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_7/permissions/perm_9')
    expect(queryOf(calls[0].url).get('v')).toBe('3')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'always' })
  })

  it('sendPrompt：directory 特殊字符（空格/中文/&）URL 编码正确', async () => {
    installFetch(route(versionsV3, () => jsonResponse({})))
    const { sendPrompt } = await loadEndpoints()
    await sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/my 目录/a&b=c', 'v3')
    const q = queryOf(calls[0].url)
    expect(q.get('directory')).toBe('/my 目录/a&b=c')
    expect(calls[0].url).not.toContain('a&b=c&') // & 已被编码，不破坏 query 结构
  })
})

describe('写路径错误语义（两级制：4xx body 逐字透传 / 5xx→503 / 网络错）', () => {
  it('400 上游校验错（平坦 code body）→ ApiError{code,httpStatus}', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ code: 'BadRequest' }, { status: 400 })),
    )
    const { sendPrompt } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [] }, '/d')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'BadRequest',
      httpStatus: 400,
    })
  })

  it('422（上游 schema 校验错）→ ApiError', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ code: 'validation_error' }, { status: 422 })),
    )
    const { questionReply } = await loadEndpoints()
    await expect(questionReply('q', [['a']], '/d')).rejects.toMatchObject({
      code: 'validation_error',
      httpStatus: 422,
    })
  })

  it('503 upstream_unavailable + Retry-After 头透传 → retryAfterSeconds 解析', async () => {
    installFetch(
      route(
        versions404Thin,
        () => jsonResponse({ code: 'upstream_unavailable' }, { status: 503, headers: { 'Retry-After': '7' } }),
      ),
    )
    const { sendPrompt } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).rejects.toMatchObject({
      code: 'upstream_unavailable',
      httpStatus: 503,
      retryAfterSeconds: 7,
    })
  })

  it('404 QuestionNotFoundError 形（per-Location miss）→ ApiError 404', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ code: 'question_not_found' }, { status: 404 })),
    )
    const { questionReject } = await loadEndpoints()
    await expect(questionReject('q_x', '/d')).rejects.toMatchObject({
      code: 'question_not_found',
      httpStatus: 404,
    })
  })

  it('网络错 → network_error（httpStatus 0）', async () => {
    installFetch(() => Promise.reject(new TypeError('fetch failed')))
    const { sendPrompt } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).rejects.toMatchObject({
      code: 'network_error',
      httpStatus: 0,
    })
  })

  it('2xx 空 body → 宽松 {}；2xx 非 JSON 对象 body → malformed_response', async () => {
    installFetch(route(versions404Thin, () => new Response(null, { status: 200 })))
    const { sendPrompt } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).resolves.toEqual({})
    installFetch(route(versions404Thin, () => new Response('plain text', { status: 200 })))
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })
})

describe('写路径 rev-3 findings 回归（F1 空串 message / F2 空目录 fail-closed）', () => {
  it('F1：permissionReply 合法空串 message="" 不被丢弃（body 含 message:""）', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_1', 'once', '/d', '', 'v3')
    const postV3 = calls.find((c) => c.body !== undefined)
    expect(JSON.parse(postV3!.body ?? '')).toEqual({ reply: 'once', message: '' })
    // v2 同规（重新装载模块，v2 探测 404→v2 后走 catch-all）
    installFetch(route(versions404Thin, () => jsonResponse(true)))
    const { permissionReply: pr2 } = await loadEndpoints()
    await pr2('ses_1', 'perm_1', 'once', '/d', '')
    const postV2 = calls.find((c) => c.body !== undefined)
    expect(JSON.parse(postV2!.body ?? '')).toEqual({ reply: 'once', message: '' })
  })

  it('F1：message=undefined 仍不发 message 字段', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_1', 'always', '/d', undefined, 'v3')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'always' })
  })

  it('F2：空目录双模一律 fail-closed（TypeError，零 fetch）', async () => {
    installFetch(route(versionsV3, () => jsonResponse(true)))
    const { sendPrompt, abortSession, questionReply, permissionReply } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '')).rejects.toThrow(TypeError)
    await expect(abortSession('s', '', 'v3')).rejects.toThrow(TypeError)
    await expect(questionReply('q', [['a']], '')).rejects.toThrow(TypeError)
    await expect(permissionReply('s', 'p', 'once', '')).rejects.toThrow(TypeError)
    expect(calls.length).toBe(0) // 探测也未发生——fail 在 modePost 入口
  })
})

/* ---------------------------------------------------------------------------
 * M2 Wave2-Q：q/p 聚合读端点（显式 mode 参数，无 versions 探测）
 * ------------------------------------------------------------------------- */

describe('q/p 聚合读端点', () => {
  it('getQuestions（v2）：GET /slimapi/questions 零 query；版本头注入、无目录头；envelope 原样', async () => {
    const envelope = {
      items: [
        {
          id: 'q_1',
          sessionID: 'ses_1',
          directory: '/w',
          questions: [{ question: '继续？', header: '确认', options: [{ label: '是' }, { label: '否' }] }],
        },
      ],
      errors: [],
      authoritativeDirectories: null,
      discoveryComplete: true,
    }
    installFetch((url: string) => {
      expect(pathOf(url)).toBe('/slimapi/questions')
      return jsonResponse(envelope)
    })
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v2')).resolves.toEqual(envelope)
    expect(queryOf(calls[0].url).toString()).toBe('') // 无任何 query
    const h = calls[0].headers
    expect(headerGet(h, 'x-slimapi-version')).toBe('2')
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
  })

  it('getPermissions（v2）：GET /slimapi/permissions；白名单 7 字段 + directory stamp 条目透传', async () => {
    const envelope = {
      items: [
        {
          id: 'perm_1',
          sessionID: 'ses_1',
          directory: '/w',
          permission: 'bash',
          patterns: ['rm *'],
          metadata: { command: 'ls' },
          always: [],
        },
      ],
      errors: [{ directory: '/down', code: 'upstream_unavailable' }],
      authoritativeDirectories: ['/w'],
      discoveryComplete: false,
    }
    installFetch((url: string) => {
      expect(pathOf(url)).toBe('/slimapi/permissions')
      return jsonResponse(envelope)
    })
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v2')).resolves.toEqual(envelope)
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBe('2')
  })

  it('getQuestions（v3）：?v=3 零版本头（头仅 X-Client-*）', async () => {
    installFetch(() => jsonResponse({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v3')).resolves.toMatchObject({ items: [] })
    expect(pathOf(calls[0].url)).toBe('/slimapi/questions')
    expect(queryOf(calls[0].url).get('v')).toBe('3')
    const h = calls[0].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
  })

  it('getPermissions（v3）：?v=3 零版本头', async () => {
    installFetch(() => jsonResponse({ items: [], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v3')).resolves.toMatchObject({ items: [] })
    expect(pathOf(calls[0].url)).toBe('/slimapi/permissions')
    expect(queryOf(calls[0].url).get('v')).toBe('3')
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it('getQuestions：envelope items 含 null → reject malformed_response', async () => {
    installFetch(() => jsonResponse({ items: [null], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v2')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getQuestions：条目缺 questions 数组 → reject', async () => {
    installFetch(() =>
      jsonResponse({ items: [{ id: 'q_1', sessionID: 's', directory: '/w' }], errors: [], authoritativeDirectories: null, discoveryComplete: true }),
    )
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v2')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getPermissions：envelope items 含 null → reject malformed_response', async () => {
    installFetch(() => jsonResponse({ items: [null], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v3')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getPermissions：条目缺 sessionID → reject（白名单 7 字段面）', async () => {
    installFetch(() =>
      jsonResponse({ items: [{ id: 'perm_1', directory: '/w', permission: 'bash' }], errors: [], authoritativeDirectories: null, discoveryComplete: true }),
    )
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v2')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getQuestions：envelope 缺 items → reject；errors 非空不视为整体失败（isolated 语义）', async () => {
    installFetch(() => jsonResponse({ errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v2')).rejects.toMatchObject({ code: 'malformed_response' })
    const partial = {
      items: [],
      errors: [{ directory: '/d', code: 'upstream_unavailable' }],
      authoritativeDirectories: null,
      discoveryComplete: false,
    }
    installFetch(() => jsonResponse(partial))
    await expect(getQuestions('v2')).resolves.toEqual(partial)
  })

  it('getPermissions：业务 4xx → ApiError 透传（code/httpStatus）', async () => {
    installFetch(() => jsonResponse({ code: 'version_required', accepted: [2, 2] }, { status: 400 }))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v2')).rejects.toMatchObject({
      name: 'ApiError',
      code: 'version_required',
      httpStatus: 400,
    })
  })
})

/* ---------------------------------------------------------------------------
 * rev-3 F4：q/p envelope 字段级校验（恶意/畸形样本 → malformed_response）
 * ------------------------------------------------------------------------- */

/** 合法 question 条目（含全部可选字段——custom/multiple/header/description/tool）。 */
const VALID_QUESTION_ENTRY = {
  id: 'q_1',
  sessionID: 'ses_1',
  directory: '/w',
  questions: [
    {
      question: '格式？',
      header: '格式',
      options: [{ label: 'JSON', description: '严格' }, { label: 'YAML' }],
      multiple: true,
      custom: true,
    },
  ],
  tool: { messageID: 'm_1', callID: 'c_1' },
}

/** 合法 permission 条目。 */
const VALID_PERMISSION_ENTRY = {
  id: 'perm_1',
  sessionID: 'ses_1',
  directory: '/w',
  permission: 'bash',
  patterns: ['rm *'],
  metadata: { command: 'ls' },
  always: ['always-key'],
}

function qEnvelopeWith(items: unknown[], overrides: Record<string, unknown> = {}) {
  return { items, errors: [], authoritativeDirectories: null, discoveryComplete: true, ...overrides }
}

describe('q/p envelope 字段级校验（F4）', () => {
  it('全字段合法样本（含 custom/multiple/header/description/tool）双端点通过', async () => {
    installFetch(() => jsonResponse(qEnvelopeWith([VALID_QUESTION_ENTRY])))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions('v2')).resolves.toMatchObject({ items: [VALID_QUESTION_ENTRY] })
    installFetch(() => jsonResponse(qEnvelopeWith([VALID_PERMISSION_ENTRY])))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions('v2')).resolves.toMatchObject({ items: [VALID_PERMISSION_ENTRY] })
  })

  describe('envelope 元字段', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['errors 缺失', { errors: undefined }],
      ['errors 非数组', { errors: 'nope' }],
      ['errors 元素缺 code', { errors: [{ directory: '/d' }] }],
      ['errors 元素 code 非字符串', { errors: [{ directory: '/d', code: 42 }] }],
      ['errors 元素缺 directory', { errors: [{ code: 'x' }] }],
      ['authoritativeDirectories 缺失（undefined）', { authoritativeDirectories: undefined }],
      ['authoritativeDirectories 非数组非 null', { authoritativeDirectories: '/w' }],
      ['authoritativeDirectories 含非字符串', { authoritativeDirectories: ['/w', 3] }],
      ['authoritativeDirectories 含空串', { authoritativeDirectories: [''] }],
      ['discoveryComplete 缺失', { discoveryComplete: undefined }],
      ['discoveryComplete 非布尔', { discoveryComplete: 'yes' }],
      ['discoveryComplete 数字 1', { discoveryComplete: 1 }],
    ]
    for (const [name, overrides] of cases) {
      it(`getQuestions：${name} → malformed_response`, async () => {
        installFetch(() => jsonResponse(qEnvelopeWith([], overrides)))
        const { getQuestions } = await loadEndpoints()
        await expect(getQuestions('v2')).rejects.toMatchObject({
          name: 'ApiError',
          code: 'malformed_response',
        })
      })
    }

    it('authoritativeDirectories 合法 partial（string[]）通过', async () => {
      installFetch(() => jsonResponse(qEnvelopeWith([], { authoritativeDirectories: ['/w', '/x'], discoveryComplete: false })))
      const { getQuestions } = await loadEndpoints()
      await expect(getQuestions('v2')).resolves.toMatchObject({ authoritativeDirectories: ['/w', '/x'] })
    })
  })

  describe('question 条目字段', () => {
    const entryCases: Array<[string, unknown]> = [
      ['id 非字符串', { ...VALID_QUESTION_ENTRY, id: 42 }],
      ['id 空串', { ...VALID_QUESTION_ENTRY, id: '' }],
      ['sessionID 缺失', { id: 'q_1', directory: '/w', questions: [] }],
      ['questions 非数组', { ...VALID_QUESTION_ENTRY, questions: 'x' }],
      ['Info 非对象', { ...VALID_QUESTION_ENTRY, questions: ['x'] }],
      ['Info question 缺失', { ...VALID_QUESTION_ENTRY, questions: [{ options: [] }] }],
      ['Info question 空串', { ...VALID_QUESTION_ENTRY, questions: [{ question: '', options: [] }] }],
      ['Info header 非字符串', { ...VALID_QUESTION_ENTRY, questions: [{ ...VALID_QUESTION_ENTRY.questions[0], header: 3 }] }],
      ['Info multiple 非布尔', { ...VALID_QUESTION_ENTRY, questions: [{ ...VALID_QUESTION_ENTRY.questions[0], multiple: 'yes' }] }],
      ['Info custom 非布尔', { ...VALID_QUESTION_ENTRY, questions: [{ ...VALID_QUESTION_ENTRY.questions[0], custom: 1 }] }],
      ['Info options 缺失', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q' }] }],
      ['Info options 非数组', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q', options: 'ab' }] }],
      ['Option 非对象', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q', options: ['x'] }] }],
      ['Option label 缺失', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q', options: [{}] }] }],
      ['Option label 空串', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q', options: [{ label: '' }] }] }],
      ['Option description 非字符串', { ...VALID_QUESTION_ENTRY, questions: [{ question: 'q', options: [{ label: 'a', description: 1 }] }] }],
    ]
    for (const [name, item] of entryCases) {
      it(`getQuestions：${name} → malformed_response`, async () => {
        installFetch(() => jsonResponse(qEnvelopeWith([item])))
        const { getQuestions } = await loadEndpoints()
        await expect(getQuestions('v2')).rejects.toMatchObject({
          name: 'ApiError',
          code: 'malformed_response',
        })
      })
    }
  })

  describe('permission 条目字段', () => {
    const entryCases: Array<[string, unknown]> = [
      ['permission 缺失', { id: 'p', sessionID: 's', directory: '/w', patterns: [], metadata: {}, always: [] }],
      ['permission 非字符串', { ...VALID_PERMISSION_ENTRY, permission: 42 }],
      ['patterns 非数组', { ...VALID_PERMISSION_ENTRY, patterns: 'rm *' }],
      ['patterns 含非字符串', { ...VALID_PERMISSION_ENTRY, patterns: ['rm *', 3] }],
      ['always 含非字符串', { ...VALID_PERMISSION_ENTRY, always: ['k', null] }],
      ['metadata 非对象', { ...VALID_PERMISSION_ENTRY, metadata: 'cmd' }],
      ['metadata 数组（伪装对象）', { ...VALID_PERMISSION_ENTRY, metadata: [] }],
      ['metadata null', { ...VALID_PERMISSION_ENTRY, metadata: null }],
    ]
    for (const [name, item] of entryCases) {
      it(`getPermissions：${name} → malformed_response`, async () => {
        installFetch(() => jsonResponse(qEnvelopeWith([item])))
        const { getPermissions } = await loadEndpoints()
        await expect(getPermissions('v2')).rejects.toMatchObject({
          name: 'ApiError',
          code: 'malformed_response',
        })
      })
    }
  })
})

/* ---------------------------------------------------------------------------
 * M3 Wave 1：agent/command catalog + messages mode=merged
 * ------------------------------------------------------------------------- */

const VALID_AGENT_ENTRY = {
  name: 'build',
  description: 'Build agent',
  mode: 'primary',
  hidden: false,
  native: true,
}

const VALID_COMMAND_ENTRY = {
  name: 'test',
  description: 'Run tests',
  agent: 'build',
  hints: { command: 'pnpm test' },
}

describe('M3 catalog endpoints', () => {
  it('getAgents/getCommands：v2 使用裸数组、路径与 directory 头', async () => {
    installFetch(
      route(versions404Thin, (url) =>
        pathOf(url) === '/slimapi/agent'
          ? jsonResponse([VALID_AGENT_ENTRY])
          : jsonResponse([VALID_COMMAND_ENTRY]),
      ),
    )
    const { getAgents, getCommands } = await loadEndpoints()

    await expect(getAgents('/workspace')).resolves.toEqual([VALID_AGENT_ENTRY])
    expect(pathOf(calls[1].url)).toBe('/slimapi/agent')
    expect(queryOf(calls[1].url).toString()).toBe('')
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBe('2')
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBe('/workspace')

    await expect(getCommands('/workspace')).resolves.toEqual([VALID_COMMAND_ENTRY])
    expect(pathOf(calls[2].url)).toBe('/slimapi/command')
    expect(headerGet(calls[2].headers, 'x-slimapi-version')).toBe('2')
    expect(headerGet(calls[2].headers, 'x-opencode-directory')).toBe('/workspace')
  })

  it('getAgents/getCommands：v3 使用 ?v=3 + directory，且响应仍为裸数组', async () => {
    installFetch(
      route(versionsV3, (url) =>
        pathOf(url) === '/slimapi/agent'
          ? jsonResponse([VALID_AGENT_ENTRY])
          : jsonResponse([VALID_COMMAND_ENTRY]),
      ),
    )
    const { getAgents, getCommands } = await loadEndpoints()

    await expect(getAgents('/workspace')).resolves.toEqual([VALID_AGENT_ENTRY])
    expect(pathOf(calls[1].url)).toBe('/slimapi/agent')
    expect(queryOf(calls[1].url).get('v')).toBe('3')
    expect(queryOf(calls[1].url).get('directory')).toBe('/workspace')
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBeUndefined()

    await expect(getCommands('/workspace')).resolves.toEqual([VALID_COMMAND_ENTRY])
    expect(pathOf(calls[2].url)).toBe('/slimapi/command')
    expect(queryOf(calls[2].url).get('v')).toBe('3')
    expect(queryOf(calls[2].url).get('directory')).toBe('/workspace')
  })

  it.each([
    ['agent', () => import('./endpoints').then(({ getAgents }) => getAgents(undefined, { mode: 'v2', selectedWireVersion: 2 }))],
    ['command', () => import('./endpoints').then(({ getCommands }) => getCommands(undefined, { mode: 'v2', selectedWireVersion: 2 }))],
  ])('%s：非数组响应 reject malformed_response', async (_name, call) => {
    installFetch(() => jsonResponse({ items: [] }))
    await expect(call()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('catalog：元素非对象或 name 为空均 reject malformed_response', async () => {
    installFetch(() => jsonResponse([null]))
    const { getAgents } = await loadEndpoints()
    await expect(getAgents(undefined, { mode: 'v2', selectedWireVersion: 2 })).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(() => jsonResponse([{ ...VALID_AGENT_ENTRY, name: '' }]))
    await expect(getAgents(undefined, { mode: 'v2', selectedWireVersion: 2 })).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(() => jsonResponse([{ ...VALID_COMMAND_ENTRY, name: 42 }]))
    const { getCommands } = await loadEndpoints()
    await expect(getCommands(undefined, { mode: 'v2', selectedWireVersion: 2 })).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('catalog：空数组合法，hints 作为 opaque 对象透传', async () => {
    installFetch(() => jsonResponse([]))
    const { getCommands } = await loadEndpoints()
    await expect(getCommands(undefined, { mode: 'v2', selectedWireVersion: 2 })).resolves.toEqual([])

    installFetch(() => jsonResponse([{ ...VALID_COMMAND_ENTRY, hints: { nested: ['opaque'] } }]))
    await expect(getCommands(undefined, { mode: 'v2', selectedWireVersion: 2 })).resolves.toMatchObject([{ hints: { nested: ['opaque'] } }])
  })
})

describe('M3 messages mode=merged', () => {
  const VALID_MESSAGE = { info: { id: 'm_1' }, parts: [] }

  it('v2：mode=merged 追加到裸数组请求', async () => {
    installFetch(route(versions404Thin, () => jsonResponse([VALID_MESSAGE])))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('s_1', { mode: 'merged', directory: '/workspace' })).resolves.toMatchObject({
      items: [VALID_MESSAGE],
    })
    expect(queryOf(calls[1].url).get('mode')).toBe('merged')
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBe('/workspace')
  })

  it('v3：mode=merged 追加到 envelope 请求', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ items: [VALID_MESSAGE], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('s_1', { mode: 'merged' })).resolves.toMatchObject({
      items: [VALID_MESSAGE],
    })
    expect(queryOf(calls[1].url).get('mode')).toBe('merged')
    expect(queryOf(calls[1].url).get('v')).toBe('3')
  })
})

/* ------------------- getSessionSkeleton（micro-PR，B5a-5 消费） ------------------- */

describe('getSessionSkeleton', () => {
  it('v3：路径 /slimapi/session/{sid}?v=3&directory=，头仅 X-Client-*；返回 skeleton', async () => {
    const skel = { id: 'ses_1', directory: '/w', title: 't' }
    installFetch(route(versionsV3, () => jsonResponse(skel)))
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1', { directory: '/w' })).resolves.toEqual(skel)
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/ses_1')
    expect(queryOf(calls[1].url).get('v')).toBe('3')
    expect(queryOf(calls[1].url).get('directory')).toBe('/w')
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it('v3：sid 编码进路径', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ id: 's/x', directory: '/w' })),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await getSessionSkeleton('s/x')
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/s%2Fx')
  })

  it('v2：catch-all legacy 路径 /session/{sid} 无 query + 版本头/目录头', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ id: 'ses_1', directory: '/w' })),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1', { directory: '/w' })).resolves.toMatchObject({
      id: 'ses_1',
    })
    expect(pathOf(calls[1].url)).toBe('/session/ses_1')
    expect(queryOf(calls[1].url).get('v')).toBeNull()
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBe('2')
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBe('/w')
  })

  it('fail-closed：200 缺 directory → malformed_response（移组判定依赖该字段）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ id: 'ses_1' })))
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

  it('404 → ApiError 抛出（调用方按 remove 语义处理）', async () => {
    installFetch(
      route(
        versionsV3,
        () => jsonResponse({ code: 'thin_route_not_found', message: 'gone' }, { status: 404 }),
      ),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_gone')).rejects.toMatchObject({
      httpStatus: 404,
    })
  })
})

/* ---------------------------------------------------------------------------
 * B5b-3（PHASE-5 L7）：/file 通路（fileUrl 双编码 + getFileContent 双模/校验/错误）
 * ------------------------------------------------------------------------- */

describe('B5b-3：fileUrl 双 encodeURIComponent', () => {
  it('directory/path 保留字符（& = ? / 空格）全量编码，href 为 query 形态', async () => {
    const { fileUrl } = await loadEndpoints()
    expect(fileUrl('/work/dir', 'src/a.ts')).toBe(
      '/slimapi/file/content?directory=%2Fwork%2Fdir&path=src%2Fa.ts',
    )
    const href = fileUrl('a&b=c?d e/f', 'x&y=z?q r/s t')
    expect(href).toBe(
      '/slimapi/file/content?directory='
        + encodeURIComponent('a&b=c?d e/f')
        + '&path='
        + encodeURIComponent('x&y=z?q r/s t'),
    )
    // 不用 URLSearchParams 形态（空格 → +）；显式 %20 且无裸 & 混入
    expect(href).not.toContain('+')
    expect(href.startsWith('/slimapi/file/content?directory=a%26b%3Dc%3Fd%20e%2Ff&path=')).toBe(true)
    // 可逆：按 query 解析后与原值一致
    const params = queryOf(href)
    expect(params.get('directory')).toBe('a&b=c?d e/f')
    expect(params.get('path')).toBe('x&y=z?q r/s t')
  })
})

/* 终审 F2：fileUrl 域反解——MessageView 点击拦截（onMessageBodyClick）用。
 * 规范相对 href 可逆还原业务参数；一切非规范形态（跨 origin / dot-segment /
 * 路径段形态 / 家族外路由）返回 null（不拦截，放行默认行为）。 */
describe('B5b-3 F2：parseFileContentHref（点击拦截反解）', () => {
  it('fileUrl 产出的 href 可逆还原 directory/path（含保留字符）', async () => {
    const { fileUrl, parseFileContentHref } = await loadEndpoints()
    const href = fileUrl('/work/dir x', 'src/a&b.ts')
    expect(parseFileContentHref(href)).toEqual({ directory: '/work/dir x', path: 'src/a&b.ts' })
    // 未编码的直观形态同获支持（renderer 放行的等价形态）
    expect(parseFileContentHref('/slimapi/file/content?directory=/work&path=src/a.ts')).toEqual({
      directory: '/work',
      path: 'src/a.ts',
    })
  })

  it('跨 origin 绝对形态 / 非 content 路由 / 路径段形态 / dot-segment → null', async () => {
    const { parseFileContentHref } = await loadEndpoints()
    const origin = window.location.origin
    expect(parseFileContentHref(`http://evil.com/slimapi/file/content?directory=a&path=b`)).toBeNull()
    expect(parseFileContentHref(`//evil.com/slimapi/file/content?directory=a&path=b`)).toBeNull()
    // 同源绝对形态：可反解（renderer gate 放行的同一形态族）
    expect(parseFileContentHref(`${origin}/slimapi/file/content?directory=a&path=b`)).toEqual({
      directory: 'a',
      path: 'b',
    })
    // 家族外 / 路径段形态 / dot-segment 逃逸 / 大写
    expect(parseFileContentHref('/slimapi/sessions')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/content/secret.png')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/content?directory=a&path=../etc')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/content?directory=a&path=%2e%2e%2Fetc')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/content?directory=a&path=a%5C..%5Cb')).toBeNull()
    expect(parseFileContentHref('/SLIMAPI/FILE/CONTENT?directory=a&path=b')).toBeNull()
    // 缺参/空值
    expect(parseFileContentHref('/slimapi/file/content?path=b')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/content?directory=&path=b')).toBeNull()
  })
})

describe('B5b-3：getFileContent', () => {
  it('v3：GET /slimapi/file/content?v=3&directory=&path=（directory 消费集路由）', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ type: 'text', content: 'hello 文件' })),
    )
    const { getFileContent } = await loadEndpoints()
    const body = await getFileContent('/work', 'src/a.ts')
    expect(body).toEqual({ type: 'text', content: 'hello 文件' })
    expect(calls.length).toBe(2) // versions 探测 + 内容请求
    const req = calls[1]!
    expect(pathOf(req.url)).toBe('/slimapi/file/content')
    expect(queryOf(req.url).get('path')).toBe('src/a.ts')
    expect(queryOf(req.url).get('v')).toBe('3')
    expect(queryOf(req.url).get('directory')).toBe('/work')
  })

  it('v3：binary 载荷（真 base64 + encoding/mimeType）原样透传', async () => {
    installFetch(
      route(
        versionsV3,
        () =>
          jsonResponse({ type: 'binary', content: 'iVBORw0KGgo=', encoding: 'base64', mimeType: 'image/png' }),
      ),
    )
    const { getFileContent } = await loadEndpoints()
    await expect(getFileContent('/w', 'logo.png')).resolves.toEqual({
      type: 'binary',
      content: 'iVBORw0KGgo=',
      encoding: 'base64',
      mimeType: 'image/png',
    })
  })

  it('v2：legacy /file/content + directory 头（catch-all 分叉）', async () => {
    installFetch(
      route(versions404Thin, () => jsonResponse({ type: 'text', content: 'legacy' })),
    )
    const { getFileContent } = await loadEndpoints()
    const body = await getFileContent('/old', 'a.txt')
    expect(body).toEqual({ type: 'text', content: 'legacy' })
    const req = calls[1]!
    expect(req.url).toBe('/file/content?path=a.txt')
    expect(headerGet(req.headers, 'x-opencode-directory')).toBe('/old')
    expect(headerGet(req.headers, 'x-slimapi-version')).toBe('2')
  })

  it('413 response_too_large 透传为 ApiError（4xx 逐字透传）', async () => {
    installFetch(
      route(
        versionsV3,
        () => jsonResponse({ code: 'response_too_large', message: 'too big' }, { status: 413 }),
      ),
    )
    const { getFileContent } = await loadEndpoints()
    await expect(getFileContent('/w', 'big.bin')).rejects.toMatchObject({
      code: 'response_too_large',
      httpStatus: 413,
      message: 'too big',
    })
  })

  it('403 directory_not_allowed 透传为 ApiError', async () => {
    installFetch(
      route(
        versionsV3,
        () => jsonResponse({ code: 'directory_not_allowed' }, { status: 403 }),
      ),
    )
    const { getFileContent } = await loadEndpoints()
    await expect(getFileContent('/denied', 'a.txt')).rejects.toMatchObject({
      code: 'directory_not_allowed',
      httpStatus: 403,
    })
  })

  it('结构校验 fail-closed：未知 type / 缺 content / 非法 encoding → malformed_response', async () => {
    installFetch(
      route(versionsV3, () => jsonResponse({ type: 'image', content: 'x' })),
    )
    const { getFileContent } = await loadEndpoints()
    await expect(getFileContent('/w', 'a')).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(route(versionsV3, () => jsonResponse({ type: 'text' })))
    const { getFileContent: g2 } = await loadEndpoints()
    await expect(g2('/w', 'a')).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(
      route(
        versionsV3,
        () => jsonResponse({ type: 'binary', content: 'x', encoding: 42, mimeType: 'image/png' }),
      ),
    )
    const { getFileContent: g3 } = await loadEndpoints()
    await expect(g3('/w', 'a')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('入参 fail-closed（零 fetch）：空目录 TypeError / dot-segment / 绝对路径 / 反斜杠 → invalid_file_path', async () => {
    installFetch(route(versionsV3, () => jsonResponse({ type: 'text', content: 'x' })))
    const { getFileContent } = await loadEndpoints()
    await expect(getFileContent('', 'a.ts')).rejects.toThrow(TypeError)
    await expect(getFileContent('/w', '')).rejects.toThrow(TypeError)
    for (const bad of ['../etc/passwd', 'src/../../etc', './x', '/etc/passwd', 'a\\..\\b']) {
      await expect(getFileContent('/w', bad)).rejects.toMatchObject({ code: 'invalid_file_path' })
    }
    expect(calls.length).toBe(0) // 连 versions 探测都未发生
  })
})

/* ---------------------- B5b-1 v4 全局列表（sessions） ---------------------- */

const VERSIONS_V4 = {
  current: 4,
  available: [3, 4],
  capabilities: {
    '4': { globalSessions: true, auxiliaryFilters: true, sseReplay: true, qpImmediateFull: true },
  },
  sidecarVersion: '4.0.0',
}
const versionsV4 = () => jsonResponse(VERSIONS_V4)

describe('v4 模式 getSessions（B5b-1 契约；T1 门闩开放后经协商激活）', () => {
  it('URL 形态：?v=4&parent=none&cursor&limit=500，绝不携带 directory/roots/start', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({
          items: [
            { id: 's1', directory: '/w', project: { id: 'pj1', name: 'w', worktree: '/w' } },
          ],
          nextCursor: 'cur_2',
          complete: false,
        }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({
      parent: 'none',
      cursor: 'cur_1',
      search: 'refactor',
      // v4 白名单外参数（调用方 legacy 形态透传）不得进入 URL——v4 收即 422/400
      directory: '/w',
      roots: true,
      start: 1750000000000,
    } as never)
    expect(page).toEqual({
      items: [
        { id: 's1', directory: '/w', project: { id: 'pj1', name: 'w', worktree: '/w' } },
      ],
      nextCursor: 'cur_2',
      complete: false,
    })
    expect(page.degraded).toBeUndefined()
    expect(pathOf(calls[1].url)).toBe('/slimapi/sessions')
    const q = queryOf(calls[1].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('parent')).toBe('none')
    expect(q.get('cursor')).toBe('cur_1')
    expect(q.get('search')).toBe('refactor')
    expect(q.get('limit')).toBe('500')
    expect(q.get('directory')).toBeNull()
    expect(q.get('roots')).toBeNull()
    expect(q.get('start')).toBeNull()
    expect(headerGet(calls[1].headers, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(calls[1].headers, 'x-opencode-directory')).toBeUndefined()
  })

  it('limit 域钳制：缺省/非法 → 500；超上限 999 → 500；0 → 1', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], nextCursor: null, complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    await getSessions({ parent: 'none' })
    expect(queryOf(calls[1].url).get('limit')).toBe('500')
    await getSessions({ parent: 'none', limit: 999 })
    expect(queryOf(calls[2].url).get('limit')).toBe('500')
    await getSessions({ parent: 'none', limit: 0 })
    expect(queryOf(calls[3].url).get('limit')).toBe('1')
  })

  it('degraded:true 解析为 page.degraded===true（§4.2 降级页形状）', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ items: [], nextCursor: null, complete: true, degraded: true }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.degraded).toBe(true)
    expect(page.complete).toBe(true)
  })

  it('degraded:false（sidecar 4.2.0 global 查询显式返回）→ 正常解析，无降级标记', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ items: [], nextCursor: null, complete: true, degraded: false }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.items).toEqual([])
    expect(page.degraded).toBeUndefined()
  })

  it.each([
    ['缺 items', { nextCursor: null, complete: true }],
    ['缺 nextCursor', { items: [], complete: true }],
    ['nextCursor 空串', { items: [], nextCursor: '', complete: true }],
    ['缺 complete', { items: [], nextCursor: null }],
    ['complete 非布尔', { items: [], nextCursor: null, complete: 'yes' }],
    ['degraded 非布尔（字符串）', { items: [], nextCursor: null, complete: true, degraded: 'yes' }],
    ['items 元素缺 directory', { items: [{ id: 's1' }], nextCursor: null, complete: true }],
    ['items 元素缺 id', { items: [{ directory: '/w' }], nextCursor: null, complete: true }],
  ])('fail-closed：%s → malformed_response', async (_name, body) => {
    installFetch(route(versionsV4, () => jsonResponse(body)))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({ parent: 'none' })).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

  it('400 invalid_cursor 经 apiErrorFromResponse 抛 ApiError（消费方丢 cursor 重拉分支）', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ code: 'invalid_cursor', message: 'keyset fingerprint mismatch' }, { status: 400 }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({ parent: 'none', cursor: 'stale' })).rejects.toMatchObject({
      code: 'invalid_cursor',
      httpStatus: 400,
    })
  })

  it('503 auxiliary_unavailable 抛 ApiError 且携带 Retry-After（消费方清 cursor 降级页分支）', async () => {
    installFetch(
      route(
        versionsV4,
        () =>
          jsonResponse({ code: 'auxiliary_unavailable' }, { status: 503, headers: { 'Retry-After': '30' } }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({ parent: 'none', cursor: 'c1' })).rejects.toMatchObject({
      code: 'auxiliary_unavailable',
      httpStatus: 503,
      retryAfterSeconds: 30,
    })
  })

  it('capability 缺键（globalSessions 非 true）→ 协商层 fail-closed（T1：更早于 v4_feature_disabled 防线）', async () => {
    installFetch(
      route(
        () =>
          jsonResponse({
            current: 4,
            available: [4],
            capabilities: { '4': { globalSessions: false, sseReplay: true } },
          }),
        () => jsonResponse({ items: [], nextCursor: null, complete: true }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({ parent: 'none' })).rejects.toMatchObject({
      code: 'unsupported_version',
    })
    expect(calls).toHaveLength(1) // 仅 versions 探测，sessions 请求未发出
  })

  it('v4 条目 project 字段宽松透传（SessionSkeletonV4 超集，v4-contract §4.1）', async () => {
    const item = {
      id: 's1',
      directory: '/w',
      project: null,
      extraV4Field: { any: 'shape' },
    }
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [item], nextCursor: null, complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.items[0]).toEqual(item)
  })

  /* -------- T1 tokens 列运行时解析（v4-adoption Task 1：B3 前置） -------- */

  it('T1 tokens：五平铺列 tokens_* → item.tokenColumns 五列对象；无 tokens 字段则不注入', async () => {
    const withTokens = {
      id: 's1',
      directory: '/w',
      tokens_input: 120,
      tokens_output: 80,
      tokens_reasoning: 0,
      tokens_cache_read: null,
      tokens_cache_write: null,
    }
    const withoutTokens = { id: 's2', directory: '/w' }
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ items: [withTokens, withoutTokens], nextCursor: null, complete: true }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.items[0].tokenColumns).toEqual({
      input: 120,
      output: 80,
      reasoning: 0,
      cache_read: 0, // null 显式归零（协议语义：未用即 0）
      cache_write: 0,
    })
    expect(page.items[0].partial).toBeUndefined() // 全列合法 → 不标记不完整
    expect(page.items[1].tokenColumns).toBeUndefined() // 无 tokens 字段：不注入空对象
  })

  it('T1 tokens：null 显式归零；非法值（负数/缺列/非数值类型）→ 列缺失 + partial=true', async () => {
    const items = [
      {
        id: 's1',
        directory: '/w',
        tokens_input: null, // null → 0（显式未用）
        tokens_output: -5, // 负数 → 缺失 + 不完整
        tokens_reasoning: 'lots', // 非数值类型 → 缺失 + 不完整（JSON 无法承载非有限数，运行时防御分支同规）
        // tokens_cache_read 缺失（undefined）→ 缺失 + 不完整
        tokens_cache_write: 3,
      },
    ]
    installFetch(
      route(versionsV4, () => jsonResponse({ items, nextCursor: null, complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.items[0].tokenColumns).toEqual({
      input: 0,
      cache_write: 3,
    })
    expect(page.items[0].partial).toBe(true)
  })

  it('T1 tokens：条目级 partial/degraded 平铺字段透传到 SessionSkeleton', async () => {
    installFetch(
      route(
        versionsV4,
        () =>
          jsonResponse({
            items: [
              { id: 's1', directory: '/w', tokens_input: 1, partial: true },
              { id: 's2', directory: '/w', degraded: true },
            ],
            nextCursor: null,
            complete: true,
          }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({ parent: 'none' })
    expect(page.items[0].partial).toBe(true)
    expect(page.items[1].degraded).toBe(true)
  })
})

/* ------------------ §5.3 回滚开关 VITE_LEGACY_FAVORITE_FANOUT ------------------ */

describe('§5.3 回滚开关（v2 方案：回退=代码改动+重部署，无运行时降级开关）', () => {
  it('断言①③改写：开关=1 也被忽略——协商只认 capabilities 门闩，全端点 ?v=4 v4 形态', async () => {
    vi.stubEnv('VITE_LEGACY_FAVORITE_FANOUT', '1')
    installFetch(
      route(versionsV4, (url) =>
        pathOf(url).startsWith('/slimapi/messages/')
          ? jsonResponse({ items: [], nextCursor: null })
          : pathOf(url).endsWith('/status')
            ? jsonResponse({})
            : jsonResponse({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true }),
      ),
    )
    const { detectApiMode, getSessions, getMessages, getSessionStatus } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ mode: 'v3', selectedWireVersion: 4 })
    await getSessions({ parent: 'none' })
    const q = queryOf(calls[1].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('parent')).toBe('none')
    expect(q.get('directory')).toBeNull() // v4 全局形态；legacy directory 形态不再出现
    await getMessages('ses_1', { directory: '/w' })
    expect(queryOf(calls[2].url).get('v')).toBe('4')
    await getSessionStatus()
    expect(queryOf(calls[3].url).get('v')).toBe('4') // 全端点一致 v=4，无 v3/v4 混跑
  })

  it('开关=1 且 v4-only + 门闩满足 → selectedWireVersion=4（不再 fail-closed）', async () => {
    vi.stubEnv('VITE_LEGACY_FAVORITE_FANOUT', '1')
    installFetch(
      route(
        () => jsonResponse({ current: 4, available: [4], capabilities: VERSIONS_V4.capabilities }),
        () => jsonResponse({ items: [], nextCursor: null, complete: true }),
      ),
    )
    const { detectApiMode, getSessions } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
    await expect(getSessions({ parent: 'none' })).resolves.toMatchObject({ items: [] })
  })

  it('开关缺省/其它值 → 协商结果与开关无关（[3,4]+cap → 4）', async () => {
    vi.stubEnv('VITE_LEGACY_FAVORITE_FANOUT', '0')
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], nextCursor: null, complete: true })),
    )
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
  })
})

/* ---------------------------------------------------------------------------
 * Wave 2 批次 1：method-aware 写路径 + 文件/模型/会话端点
 * ------------------------------------------------------------------------- */

describe('Wave 2 modeWrite 方法与双模语义', () => {
  const cases = [
    {
      method: 'PATCH',
      mode: 'v2',
      path: '/session/ses_1',
      invoke: async () => (await loadEndpoints()).archiveSession('ses_1', '/work', 'v2', 123),
    },
    {
      method: 'PATCH',
      mode: 'v3',
      path: '/slimapi/session/ses_1',
      invoke: async () => (await loadEndpoints()).archiveSession('ses_1', '/work', 'v3', 123),
    },
    {
      method: 'DELETE',
      mode: 'v2',
      path: '/session/ses_1',
      invoke: async () => (await loadEndpoints()).deleteSession('ses_1', '/work', 'v2'),
    },
    {
      method: 'DELETE',
      mode: 'v3',
      path: '/slimapi/session/ses_1',
      invoke: async () => (await loadEndpoints()).deleteSession('ses_1', '/work', 'v3'),
    },
    {
      method: 'POST',
      mode: 'v2',
      path: '/session',
      invoke: async () => (await loadEndpoints()).createSession('/work', 'v2'),
    },
    {
      method: 'POST',
      mode: 'v3',
      path: '/slimapi/session',
      invoke: async () => (await loadEndpoints()).createSession('/work', 'v3'),
    },
  ] as const

  it.each(cases)('$method $mode 成功：保留路径、目录绑定与方法', async ({ method, mode, path, invoke }) => {
    installFetch(() => (method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({ id: 'ses_new' })))

    await invoke()
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe(method)
    expect(pathOf(calls[0].url)).toBe(path)
    if (method === 'DELETE') {
      expect(calls[0].body).toBeUndefined()
      expect(headerGet(calls[0].headers, 'content-type')).toBeUndefined()
    }
    if (mode === 'v2') {
      expect(queryOf(calls[0].url).toString()).toBe('')
      expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe('/work')
      expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBe('2')
    } else {
      expect(queryOf(calls[0].url).get('v')).toBe('3')
      expect(queryOf(calls[0].url).get('directory')).toBe('/work')
      expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
      expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
    }
  })

  it.each(cases)('$method $mode 失败：统一解析 ApiError', async ({ invoke }) => {
    installFetch(() => jsonResponse({ code: 'write_rejected' }, { status: 409 }))
    await expect(invoke()).rejects.toMatchObject({
      name: 'ApiError',
      code: 'write_rejected',
      httpStatus: 409,
    })
    expect(calls).toHaveLength(1)
  })

  it('PATCH body 支持 epoch-ms 与 null 两种 archived 形状', async () => {
    installFetch(() => jsonResponse({ id: 'ses_1' }))
    const { archiveSession } = await loadEndpoints()

    await archiveSession('ses_1', '/work', 'v2', 1_726_000_000_000)
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ time: { archived: 1_726_000_000_000 } })

    await archiveSession('ses_1', '/work', 'v2', null)
    expect(JSON.parse(calls[1].body ?? '')).toEqual({ time: { archived: null } })
  })

  it('POST createSession 发送最小 body {directory}', async () => {
    installFetch(() => jsonResponse({ id: 'ses_new', title: 'New session' }))
    const { createSession } = await loadEndpoints()
    await expect(createSession('/work', 'v2')).resolves.toMatchObject({ id: 'ses_new' })
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ directory: '/work' })
  })

  it('PATCH v3 跟随已协商 selectedWireVersion，不硬编码 v=3（T1 后 VERSIONS_V4 协商出 4）', async () => {
    installFetch(
      route(
        () => jsonResponse(VERSIONS_V4),
        () => jsonResponse({ id: 'ses_1' }),
      ),
    )
    const { archiveSession, detectApiMode } = await loadEndpoints()
    await detectApiMode()
    await archiveSession('ses_1', '/work', 'v3', 123)
    expect(queryOf(calls[1].url).get('v')).toBe('4')
  })

  it.each([
    ['archiveSession', async () => (await loadEndpoints()).archiveSession('s', '', 'v2', 1)],
    ['deleteSession', async () => (await loadEndpoints()).deleteSession('s', '', 'v3')],
    ['createSession', async () => (await loadEndpoints()).createSession('', 'v2')],
  ])('%s 空目录 fail-closed 且不发 fetch', async (_name, invoke) => {
    installFetch(() => jsonResponse({}))
    await expect(invoke()).rejects.toThrow(TypeError)
    expect(calls).toHaveLength(0)
  })
})

describe('Wave 2 只读端点双模与闭合投影', () => {
  const modeV2 = { mode: 'v2', selectedWireVersion: 2 } as const
  const modeV3 = { mode: 'v3', selectedWireVersion: 3 } as const

  it.each([
    [modeV2, '/file', false],
    [modeV3, '/slimapi/file', true],
  ] as const)('listDir：$mode 双模路径与 LegacyEntry 闭合字段', async (mode, expectedPath, usesQuery) => {
    const raw = [
      {
        name: 'src',
        path: 'src',
        absolute: '/work/src',
        type: 'directory',
        ignored: false,
        extra: 'drop-me',
      },
    ]
    installFetch(() => jsonResponse(raw))
    const { listDir } = await loadEndpoints()

    await expect(listDir('/work', '/work', mode)).resolves.toEqual([
      { name: 'src', path: 'src', absolute: '/work/src', type: 'directory', ignored: false },
    ])
    expect(pathOf(calls[0].url)).toBe(expectedPath)
    expect(queryOf(calls[0].url).get('path')).toBe('/work')
    expect(queryOf(calls[0].url).get('directory')).toBe(usesQuery ? '/work' : null)
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe(usesQuery ? undefined : '/work')
  })

  it('getProviders：仅返回闭合 DTO，明文 key/env/options 与其它字段不外泄', async () => {
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'provider-a',
            name: 'Provider A',
            source: 'config',
            env: ['PROVIDER_KEY'],
            key: 'sk-plaintext-secret',
            options: { apiKey: 'another-secret' },
            models: {
              'model-a': {
                id: 'model-a',
                providerID: 'provider-a',
                name: 'Model A',
                limit: { context: 128_000, output: 8_192 },
                options: { reasoning: true },
                headers: { Authorization: 'Bearer secret' },
              },
            },
          },
        ],
        default: { 'provider-a': 'model-a' },
      }),
    )
    const { getProviders } = await loadEndpoints()

    const result = await getProviders('/work', modeV3)
    expect(result).toEqual([
      {
        id: 'provider-a',
        name: 'Provider A',
        models: [{ id: 'model-a', name: 'Model A', limit: { context: 128_000 } }],
      },
    ])
    expect(JSON.stringify(result)).not.toContain('sk-plaintext-secret')
    expect(JSON.stringify(result)).not.toContain('PROVIDER_KEY')
    expect(JSON.stringify(result)).not.toContain('options')
    expect(pathOf(calls[0].url)).toBe('/slimapi/config/providers')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
  })

  it('T3 providers v4 fixture：无 env/key/options/apiKey 的投影形状正常通过且输出闭合投影', async () => {
    // v4 sidecar 投影已在上游收敛——fixture 只含 id/name/models（无敏感/杂字段）。
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'provider-v4',
            name: 'Provider V4',
            models: {
              'model-v4': { id: 'model-v4', name: 'Model V4', limit: { context: 128_000 } },
            },
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    const result = await getProviders('/work', modeV3)
    expect(result).toEqual([
      {
        id: 'provider-v4',
        name: 'Provider V4',
        models: [{ id: 'model-v4', name: 'Model V4', limit: { context: 128_000 } }],
      },
    ])
    const json = JSON.stringify(result)
    for (const banned of ['env', 'apiKey', 'options', 'key']) {
      expect(json).not.toContain(banned)
    }
  })

  it('getProviders：畸形响应错误不携带原始敏感字段', async () => {
    installFetch(() => jsonResponse({ providers: [{ key: 'must-not-leak' }] }))
    const { getProviders } = await loadEndpoints()
    const error = await getProviders('/work', modeV2).catch((caught) => caught)
    expect(error).toMatchObject({ code: 'malformed_response', fields: {} })
    expect(String(error)).not.toContain('must-not-leak')
    expect(pathOf(calls[0].url)).toBe('/config/providers')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe('/work')
  })

  it('getProviders：HTTP 错误也不把原始响应敏感字段带入 ApiError', async () => {
    installFetch(() =>
      jsonResponse(
        {
          code: 'provider_error',
          message: 'must-not-leak-message',
          key: 'must-not-leak-key',
        },
        { status: 500 },
      ),
    )
    const { getProviders } = await loadEndpoints()
    const error = await getProviders('/work', modeV3).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'provider_error', fields: {} })
    expect(
      typeof error === 'object' && error !== null && 'fields' in error ? error.fields : null,
    ).toEqual({})
    expect(String(error)).not.toContain('must-not-leak')
  })

  it.each([
    [modeV2, '/session/ses%2Fchild/children', false],
    [modeV3, '/slimapi/sessions/ses%2Fchild/children', true],
  ] as const)('getChildren：$mode 使用实际 sid 路径并返回 skeleton 数组', async (mode, expectedPath, usesQuery) => {
    const child = { id: 'child_1', directory: '/work', parentID: 'ses/child', title: 'Child' }
    installFetch(() => jsonResponse([child]))
    const { getChildren } = await loadEndpoints()

    await expect(getChildren('ses/child', '/work', mode)).resolves.toEqual([child])
    expect(pathOf(calls[0].url)).toBe(expectedPath)
    expect(queryOf(calls[0].url).get('directory')).toBe(usesQuery ? '/work' : null)
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBe(usesQuery ? undefined : '/work')
  })
})

/* ---------------------------------------------------------------------------
 * Task 1（v3-traffic-plan）：ETag 条件请求——modeGet 条件通道 + 端点集成
 * ------------------------------------------------------------------------- */

describe('T1-C2 modeGet 条件通道（经端点驱动，fetch mock 断言）', () => {
  it('缓存命中 → 请求注入 If-None-Match；首次（miss）不带', async () => {
    installFetch(
      route(
        versionsV3,
        () => jsonResponse({ items: [{ id: 's1', directory: '/w' }], complete: true }, { headers: { ETag: 'e1' } }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    await getSessions({})
    expect(headerGet(calls[1].headers, 'if-none-match')).toBeUndefined()
    await getSessions({})
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    expect(calls).toHaveLength(3)
  })

  it('304 → 不抛错，上层拿该次 lookup 捕获的 matched 快照（无重发）', async () => {
    let n = 0
    installFetch(
      route(versionsV3, () => {
        n += 1
        return n === 1
          ? jsonResponse({ items: [{ id: 's1', directory: '/w' }], complete: true }, { headers: { ETag: 'e1' } })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getSessions } = await loadEndpoints()
    const first = await getSessions({})
    const second = await getSessions({})
    expect(second).toEqual(first)
    expect(second).toEqual({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true })
    expect(n).toBe(2) // 304 命中即返回，无防御重发
  })

  it('304 且缓存已失效（无 matched）→ 无 INM 防御重发一次；重发 200 → 正常返回', async () => {
    let n = 0
    installFetch(
      route(versionsV3, () => {
        n += 1
        if (n === 1) {
          return jsonResponse({ items: [{ id: 's1', directory: '/w' }], complete: true }, { headers: { ETag: 'e1' } })
        }
        if (n === 2) {
          return new Response(null, { status: 304 }) // 缓存被清后仍 304（防御通道）
        }
        return jsonResponse({ items: [{ id: 's2', directory: '/w' }], complete: true }) // 重发 200（无 ETag）
      }),
    )
    const { getSessions } = await loadEndpoints()
    await getSessions({}) // 存入 e1
    const etagCache = await import('./etagCache')
    etagCache.clear() // 模拟缓存淘汰竞态：第二次请求 lookup miss
    const page = await getSessions({})
    expect(page).toEqual({ items: [{ id: 's2', directory: '/w' }], nextCursor: null, complete: true })
    expect(n).toBe(3) // 原请求(304) + 防御重发(200)
    expect(headerGet(calls[2].headers, 'if-none-match')).toBeUndefined()
    expect(headerGet(calls[3].headers, 'if-none-match')).toBeUndefined()
  })

  it('防御重发仍 304 → 抛 ApiError（http_304），不再重试', async () => {
    let n = 0
    installFetch(
      route(versionsV3, () => {
        n += 1
        return new Response(null, { status: 304 })
      }),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'http_304' })
    expect(n).toBe(2) // 原请求 + 一次防御重发，然后 fail-closed
  })

  it('200 无 ETag → invalidate：后续请求不再携带 INM', async () => {
    let n = 0
    installFetch(
      route(versionsV3, () => {
        n += 1
        return n === 1
          ? jsonResponse({ items: [], complete: true }, { headers: { ETag: 'e1' } })
          : jsonResponse({ items: [], complete: true }) // 无 ETag
      }),
    )
    const { getSessions } = await loadEndpoints()
    await getSessions({}) // 存入 e1
    await getSessions({}) // 200 无 ETag → invalidate（本次仍带 INM 发出）
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    await getSessions({}) // 缓存已清 → 不带 INM
    expect(headerGet(calls[3].headers, 'if-none-match')).toBeUndefined()
  })
})

describe('T1-C3 端点集成（缓存时机=版本归一+envelope 校验之后）', () => {
  it('getSessions（v2）：二次带 INM（与目录头共存）；304 上层拿同形 SessionsPage（X-Complete 投影保持）', async () => {
    let n = 0
    installFetch(
      route(versions404Thin, () => {
        n += 1
        return n === 1
          ? jsonResponse([{ id: 's1', directory: '/d' }], {
              headers: { 'X-Complete': 'true', ETag: 'e1' },
            })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getSessions } = await loadEndpoints()
    const first = await getSessions({ directory: '/d', roots: true })
    const second = await getSessions({ directory: '/d', roots: true })
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    expect(headerGet(calls[2].headers, 'x-opencode-directory')).toBe('/d')
    expect(second).toEqual(first)
    expect(second).toEqual({ items: [{ id: 's1', directory: '/d' }], nextCursor: null, complete: true })
  })

  it('getSessionStatus：二次带 INM；304 返回归一化 status Record', async () => {
    const record = { ses_1: { type: 'busy', turn: 2 } }
    let n = 0
    installFetch(
      route(versionsV3, (url) => {
        if (pathOf(url) !== '/slimapi/sessions/status') return jsonResponse({})
        n += 1
        return n === 1 ? jsonResponse(record, { headers: { ETag: 'e1' } }) : new Response(null, { status: 304 })
      }),
    )
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual(record)
    await expect(getSessionStatus()).resolves.toEqual(record)
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    expect(n).toBe(2)
  })

  it('getMessages：二次带 INM；304 返回同形 Page（v3 envelope 归一结果）', async () => {
    let n = 0
    installFetch(
      route(versionsV3, (url) => {
        if (!pathOf(url).startsWith('/slimapi/messages/')) return jsonResponse({})
        n += 1
        return n === 1
          ? jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: 'cur_1' }, { headers: { ETag: 'e1' } })
          : new Response(null, { status: 304 })
      }),
    )
    const { getMessages } = await loadEndpoints()
    await getMessages('ses_1', { directory: '/w' })
    const page = await getMessages('ses_1', { directory: '/w' })
    expect(page).toEqual({ items: [{ info: {}, parts: [] }], nextCursor: 'cur_1', complete: false })
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    expect(n).toBe(2)
  })
})

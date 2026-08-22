/**
 * endpoints.test.ts —— API 端点层全矩阵（v4-only）。
 *
 * 版本协商缓存在模块级，故每个用例 vi.resetModules() + 动态 import 取新实例；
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
})

/* ------------------------------ detectApiMode ------------------------------ */

describe('detectApiMode', () => {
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

  it('available 仅 [4] 无 capabilities → fail-closed（无降级车道）', async () => {
    installFetch(route(() => jsonResponse({ current: 4, available: [4] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  it('available [3,4] 无 capabilities → fail-closed（不再降级 v3）', async () => {
    installFetch(route(() => jsonResponse({ current: 4, available: [3, 4] }), () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
  })

  /*
   * v4-only 协商矩阵：
   *   [3,4]+cap→4｜[4]+cap→4（下方）｜[3,4]无cap→fail-closed｜[4]无cap→fail-closed（上方例）
   *   无 4（[2,3]）→fail-closed｜无交集→错误｜畸形→错误（下方/上文 malformed 例）
   */
  it('T1 门闩：[3,4] + capabilities["4"].globalSessions=true → selectedWireVersion=4', async () => {
    installFetch(route(versionsV4, () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({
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
    await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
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

  it('available [2,3]（无 4）→ fail-closed unsupported_version（sidecar 未公告 wire=4）', async () => {
    installFetch(route(versionsV3, () => jsonResponse({})))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'unsupported_version' })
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
          return versionsV4()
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
    expect(fourth.selectedWireVersion).toBe(4)
  })

  it('失败不缓存：reject 后下次调用重新探测', async () => {
    installFetch(() => Promise.reject(new TypeError('down')))
    const { detectApiMode } = await loadEndpoints()
    await expect(detectApiMode()).rejects.toMatchObject({ code: 'network_error' })
    installFetch(route(versionsV4, () => jsonResponse({})))
    const info = await detectApiMode()
    expect(info.selectedWireVersion).toBe(4)
  })
})

/* ------------------------------ v4 模式请求 ------------------------------ */

describe('v4 模式请求', () => {
  it('getSessions：URL 带 v=4 与业务参数；头仅 X-Client-*；envelope {items,nextCursor,complete} 归一', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({
      search: 'hello world',
      limit: 50,
    })
    expect(page).toEqual({
      items: [{ id: 's1', directory: '/w' }],
      nextCursor: null,
      complete: true,
    })
    expect(pathOf(calls[1].url)).toBe('/slimapi/sessions')
    const q = queryOf(calls[1].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('search')).toBe('hello world')
    expect(q.get('limit')).toBe('50')
    expect(q.get('directory')).toBeNull()
    expect(q.get('roots')).toBeNull()
    expect(q.get('start')).toBeNull()
    const h = calls[1].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
    expect(headerGet(h, 'x-client-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
  })

  it('getSessions：complete=false 透传', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], nextCursor: null, complete: false })))
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.complete).toBe(false)
  })

  it('getMessages：envelope {items,nextCursor:null} → complete=true', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1', { before: 'cur_9', limit: 30, directory: '/d' })
    expect(page).toEqual({
      items: [{ info: {}, parts: [] }],
      nextCursor: null,
      complete: true,
    })
    expect(pathOf(calls[0].url)).toBe('/slimapi/messages/ses_1')
    const q = queryOf(calls[0].url)
    expect(q.get('before')).toBe('cur_9')
    expect(q.get('limit')).toBe('30')
    expect(q.get('v')).toBe('4')
    expect(q.get('directory')).toBe('/d')
  })

  it('getMessages：nextCursor 非空 → complete=false', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: 'cur_1' })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.nextCursor).toBe('cur_1')
    expect(page.complete).toBe(false)
  })

  it('getMessages：sid 编码进路径', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], nextCursor: null })))
    const { getMessages } = await loadEndpoints()
    await getMessages('ses/needs encoding')
    expect(pathOf(calls[0].url)).toBe('/slimapi/messages/ses%2Fneeds%20encoding')
  })

  it('getMessageFull：路径 /full/{mid} + v=4&directory=；返回裸 MessageSkeleton', async () => {
    const full = { info: { id: 'msg_1', role: 'user' }, parts: [{ id: 'p1' }] }
    installFetch(route(versionsV4, () => jsonResponse(full)))
    const { getMessageFull } = await loadEndpoints()
    const body = await getMessageFull('ses_1', 'msg_1', '/w')
    expect(body).toEqual(full)
    expect(pathOf(calls[0].url)).toBe('/slimapi/messages/ses_1/full/msg_1')
    const q = queryOf(calls[0].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('directory')).toBe('/w')
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it('getSessionStatus：rev3 裸 Record 直通且不消费 directory', async () => {
    const record = { ses_1: { type: 'busy', turn: 2 }, ses_2: { type: 'idle' } }
    installFetch(route(versionsV4, () => jsonResponse(record)))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual(record)
    expect(pathOf(calls[0].url)).toBe('/slimapi/sessions/status')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBeNull()
  })

  it('getSessionStatus：旧草案 envelope/数组形态 → fail-closed（rev4 §4.3 裸 Record）', async () => {
    const { getSessionStatus } = await loadEndpoints()
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ sid: 'ses_1', type: 'busy', turnIncarnation: 3 }] })),
    )
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
    installFetch(route(versionsV4, () => jsonResponse([{ sid: 'ses_1', type: 'busy' }])))
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
    installFetch(route(versionsV4, () => jsonResponse({ items: { ses_1: { type: 'idle' } } })))
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getDirectories：envelope 返回 items', async () => {
    const items = [{ directory: '/w', title: 'w' }]
    installFetch(
      route(versionsV4, () => jsonResponse({ items, discoveryComplete: true })),
    )
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).resolves.toEqual(items)
    expect(queryOf(calls[0].url).get('v')).toBe('4')
  })
})

/* --------------------------- slimapi 3.1.0 expand --------------------------- */

describe('getExpand', () => {
  it('text fragment：返回 message/part envelope，并使用 v4 query + directory', async () => {
    const fragment = {
      category: 'part_text',
      messageID: 'msg_1',
      partID: 'part_1',
      data: { text: 'expanded text' },
    }
    installFetch(route(versionsV4, () => jsonResponse(fragment)))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1', { directory: '/work' }))
      .resolves.toEqual(fragment)
    expect(pathOf(calls[0].url)).toBe('/slimapi/messages/ses_1/expand/part_text/msg_1/part_1')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
    // F-022：§14 canonical 键序——v 第一、directory 第二
    const search = calls[0].url.slice(calls[0].url.indexOf('?'))
    const keys = [...new URLSearchParams(search).keys()]
    expect(keys).toEqual(['v', 'directory'])
  })

  it('state input fragment：保留 object|null data 形态', async () => {
    const fragment = {
      category: 'part_state_input_full',
      messageID: 'msg_1',
      partID: 'tool_1',
      data: { input: { command: 'pwd' } },
    }
    installFetch(route(versionsV4, () => jsonResponse(fragment)))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_state_input_full', 'msg_1', 'tool_1')).resolves.toEqual(fragment)
  })

  it.each([
    [404, 'expand_target_not_found'],
    [400, 'expand_category_mismatch'],
    [413, 'expand_fragment_too_large'],
    [502, 'upstream_invalid_shape'],
  ])('maps %s expand error without changing its code', async (status, code) => {
    installFetch(route(versionsV4, () => jsonResponse({ code }, { status })))
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1')).rejects.toMatchObject({
      code,
      httpStatus: status,
    })
  })

  it('fail-closed：fragment envelope/data 形态非法 → malformed_response', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ category: 'part_text', messageID: 'msg_1', partID: 'part_1', data: { text: 42 } }),
      ),
    )
    const { getExpand } = await loadEndpoints()
    await expect(getExpand('ses_1', 'part_text', 'msg_1', 'part_1')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

})

/* --------------------------- v3 envelope 严格校验（F2） --------------------------- */

describe('v3 envelope 严格校验', () => {
  it('messages：nextCursor=123 → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], nextCursor: 123 })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：缺 nextCursor → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [] })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：nextCursor 空串 → reject（退化游标 fail-closed，防 before= 空翻页死循环）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], nextCursor: '' })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：complete 非布尔 → reject', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], nextCursor: null, complete: 'yes' })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：complete=true 与 nextCursor 非 null 矛盾 → 推导为准 complete=false，不报错', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], nextCursor: 'c1', complete: true })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.nextCursor).toBe('c1')
    expect(page.complete).toBe(false)
  })

  it('messages：complete=false 且 nextCursor=null → complete=true（推导）', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], nextCursor: null, complete: false })),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1')
    expect(page.complete).toBe(true)
  })

  it('sessions：缺 complete → reject（不再静默 false）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [] })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions：complete 非布尔 → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], complete: 'true' })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions：nextCursor 显式 string → 正常透传（v4 正式字段）', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], complete: true, nextCursor: 'c1' })),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.nextCursor).toBe('c1')
    expect(page.complete).toBe(true)
  })

  it('sessions：nextCursor=123 → reject（类型非法）', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], complete: true, nextCursor: 123 })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* --------------------------- status entry 严格校验（F3） --------------------------- */

describe('sessions/status entry 校验', () => {
  it('数组折叠条目缺 type → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [{ sid: 'ses_1', turn: 2 }] })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('数组折叠条目 type 非法 → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [{ sid: 'ses_1', type: 'x' }] })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('裸 Record 条目 type 非法 → reject（v3）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ses_1: { type: 'zombie' } })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('裸 Record 条目非对象 → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ses_1: 'busy' })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('裸 Record 条目缺 type → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ses_1: { turnIncarnation: 2 } })))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* --------------------------- items 元素级校验（F4） --------------------------- */

describe('items 元素级结构校验（F4，v2/v3 同规 fail-closed）', () => {
  it('sessions（envelope）envelope items 含 null → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [null], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（envelope）items 元素 id 空串 → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [{ id: '' }], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（envelope）items 元素缺 directory → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [{ id: 's1' }], complete: true })))
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('sessions（envelope）directory 空串 → reject', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ id: 's1', directory: '' }], complete: true })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages：元素缺 parts → reject', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ info: { id: 'm1' } }], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（envelope）items 含 null → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [null], nextCursor: null })))
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('messages（envelope）元素缺 info → reject', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ parts: [] }], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（envelope）items 含 null → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [null], discoveryComplete: true })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('directories（envelope）元素 directory 空串 → reject', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [{ directory: '' }], discoveryComplete: true })),
    )
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getMessageFull：缺 parts → reject', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ info: { id: 'm1' } })))
    const { getMessageFull } = await loadEndpoints()
    await expect(getMessageFull('ses_1', 'm1')).rejects.toMatchObject({ code: 'malformed_response' })
  })
})

/* ------------------------------ 错误传播/畸形 ------------------------------ */

describe('错误传播与 fail-closed', () => {
  it('404 session_not_found → reject ApiError{code,httpStatus}', async () => {
    installFetch(
      route(versionsV4, () =>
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

  it('业务 4xx 同样经 apiErrorFromResponse 抛 ApiError', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ code: 'transform_busy', retry_after: 2 }, { status: 503 })),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({
      code: 'transform_busy',
      httpStatus: 503,
      retryAfterSeconds: 2,
    })
  })

  it('getDirectories 畸形 body（缺 items）→ fail-closed', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ discoveryComplete: true })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getDirectories 畸形 body（items 非数组）→ fail-closed', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: {} })))
    const { getDirectories } = await loadEndpoints()
    await expect(getDirectories()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getSessionStatus 数组 body → fail-closed（rev4 §4.3 裸 Record）', async () => {
    installFetch(route(versionsV4, () => jsonResponse([{ type: 'busy' }])))
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('业务请求网络错误 → reject network_error', async () => {
    installFetch((url: string) =>
      pathOf(url) === '/slimapi/versions'
        ? versionsV4()
        : Promise.reject(new TypeError('conn reset')),
    )
    const { getSessions } = await loadEndpoints()
    await expect(getSessions({})).rejects.toMatchObject({ code: 'network_error', httpStatus: 0 })
  })
})

/* ---------------------------------------------------------------------------
 * M2 写路径（v4 §10.b 收编路由）
 * ------------------------------------------------------------------------- */

describe('写路径（§10.b 收编路由：/slimapi 前缀 + ?v=4&directory=，零目录/版本头）', () => {
  it('sendPrompt：POST /slimapi/session/{sid}/prompt_async?v=4&directory=；头仅 X-Client-*+JSON', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ messageID: 'm1' })))
    const { sendPrompt } = await loadEndpoints()
    await sendPrompt('ses_1', { parts: [{ type: 'text', text: 'hi' }] }, '/work dir')
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1/prompt_async')
    const q = queryOf(calls[0].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('directory')).toBe('/work dir')
    const h = calls[0].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
    expect(headerGet(h, 'x-client-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(headerGet(h, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ parts: [{ type: 'text', text: 'hi' }] })
  })

  it('abortSession：POST /slimapi/session/{sid}/abort?v=4&directory=，无 body', async () => {
    installFetch(route(versionsV4, () => new Response(null, { status: 200 })))
    const { abortSession } = await loadEndpoints()
    await abortSession('ses_1', '/d')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1/abort')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(calls[0].body).toBeUndefined()
  })

  it('questionReply：POST /slimapi/question/{qid}/reply?v=4&directory=（§10.b #10 全消费）', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { questionReply } = await loadEndpoints()
    await questionReply('q_1', [['a']], '/d')
    expect(pathOf(calls[0].url)).toBe('/slimapi/question/q_1/reply')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
  })

  it('questionReject：POST /slimapi/question/{qid}/reject?v=4&directory=', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { questionReject } = await loadEndpoints()
    await questionReject('q_1', '/d')
    expect(pathOf(calls[0].url)).toBe('/slimapi/question/q_1/reject')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
  })

  it('permissionReply：POST /slimapi/session/{sid}/permissions/{pid}?v=4&directory=（§10.b #9 路径含 sid）', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_7', 'perm_9', 'always', '/d')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_7/permissions/perm_9')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/d')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'always' })
  })

  it('sendPrompt：directory 特殊字符（空格/中文/&）URL 编码正确', async () => {
    installFetch(route(versionsV4, () => jsonResponse({})))
    const { sendPrompt } = await loadEndpoints()
    await sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/my 目录/a&b=c')
    const q = queryOf(calls[0].url)
    expect(q.get('directory')).toBe('/my 目录/a&b=c')
    expect(calls[0].url).not.toContain('a&b=c&') // & 已被编码，不破坏 query 结构
  })

  it('executeCommand：POST /slimapi/session/{sid}/command?v=4&directory=；body {command,arguments,agent?}（arguments 为原始文本字符串）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ok: true })))
    const { executeCommand } = await loadEndpoints()
    await executeCommand('ses_1', { command: 'compact', arguments: 'focus  workspace', agent: 'build' }, '/work dir')
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1/command')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work dir')
    expect(headerGet(calls[0].headers, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(calls[0].headers, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({
      command: 'compact',
      arguments: 'focus  workspace',
      agent: 'build',
    })
  })

  it('executeCommand：无 agent 键省略；空 arguments 合法（空串透传）；空 body 响应 → {}', async () => {
    installFetch(route(versionsV4, () => new Response(null, { status: 200 })))
    const { executeCommand } = await loadEndpoints()
    await expect(executeCommand('s', { command: 'new', arguments: '' }, '/d')).resolves.toEqual({})
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ command: 'new', arguments: '' })
  })

  it('executeCommand：directory 特殊字符 URL 编码；空目录 fail-closed（TypeError，与 sendPrompt 同规）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({})))
    const { executeCommand } = await loadEndpoints()
    await executeCommand('s', { command: 'new', arguments: '' }, '/my 目录/a&b=c')
    expect(queryOf(calls[0].url).get('directory')).toBe('/my 目录/a&b=c')
    await expect(executeCommand('s', { command: 'new', arguments: '' }, '')).rejects.toThrow(TypeError)
  })
})

describe('写路径错误语义（两级制：4xx body 逐字透传 / 5xx→503 / 网络错）', () => {
  it('400 上游校验错（平坦 code body）→ ApiError{code,httpStatus}', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ code: 'BadRequest' }, { status: 400 })),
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
      route(versionsV4, () => jsonResponse({ code: 'validation_error' }, { status: 422 })),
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
        versionsV4,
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
      route(versionsV4, () => jsonResponse({ code: 'question_not_found' }, { status: 404 })),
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
    installFetch(route(versionsV4, () => new Response(null, { status: 200 })))
    const { sendPrompt } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).resolves.toEqual({})
    installFetch(route(versionsV4, () => new Response('plain text', { status: 200 })))
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '/d')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })
})

describe('写路径 rev-3 findings 回归（F1 空串 message / F2 空目录 fail-closed）', () => {
  it('F1：permissionReply 合法空串 message="" 不被丢弃（body 含 message:""）', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_1', 'once', '/d', '')
    const post = calls.find((c) => c.body !== undefined)
    expect(JSON.parse(post!.body ?? '')).toEqual({ reply: 'once', message: '' })
  })

  it('F1：message=undefined 仍不发 message 字段', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { permissionReply } = await loadEndpoints()
    await permissionReply('ses_1', 'perm_1', 'always', '/d')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ reply: 'always' })
  })

  it('F2：空目录一律 fail-closed（TypeError，零 fetch）', async () => {
    installFetch(route(versionsV4, () => jsonResponse(true)))
    const { sendPrompt, abortSession, questionReply, permissionReply } = await loadEndpoints()
    await expect(sendPrompt('s', { parts: [{ type: 'text', text: 'x' }] }, '')).rejects.toThrow(TypeError)
    await expect(abortSession('s', '')).rejects.toThrow(TypeError)
    await expect(questionReply('q', [['a']], '')).rejects.toThrow(TypeError)
    await expect(permissionReply('s', 'p', 'once', '')).rejects.toThrow(TypeError)
    expect(calls.length).toBe(0) // 探测也未发生——fail 在 modePost 入口
  })
})

/* ---------------------------------------------------------------------------
 * M2 Wave2-Q：q/p 聚合读端点（显式 mode 参数，无 versions 探测）
 * ------------------------------------------------------------------------- */

describe('q/p 聚合读端点', () => {
  it('getQuestions：GET /slimapi/questions?v=4；头仅 X-Client-*；envelope 原样', async () => {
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
    await expect(getQuestions()).resolves.toEqual(envelope)
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    const h = calls[0].headers
    expect(headerGet(h, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
  })

  it('getPermissions：GET /slimapi/permissions?v=4；白名单 7 字段 + directory stamp 条目透传', async () => {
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
    await expect(getPermissions()).resolves.toEqual(envelope)
    expect(queryOf(calls[0].url).get('v')).toBe('4')
  })

  it('getQuestions：envelope items 含 null → reject malformed_response', async () => {
    installFetch(() => jsonResponse({ items: [null], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getQuestions：条目缺 questions 数组 → reject', async () => {
    installFetch(() =>
      jsonResponse({ items: [{ id: 'q_1', sessionID: 's', directory: '/w' }], errors: [], authoritativeDirectories: null, discoveryComplete: true }),
    )
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getPermissions：envelope items 含 null → reject malformed_response', async () => {
    installFetch(() => jsonResponse({ items: [null], errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getPermissions：条目缺 sessionID → reject（白名单 7 字段面）', async () => {
    installFetch(() =>
      jsonResponse({ items: [{ id: 'perm_1', directory: '/w', permission: 'bash' }], errors: [], authoritativeDirectories: null, discoveryComplete: true }),
    )
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getQuestions：envelope 缺 items → reject；errors 非空不视为整体失败（isolated 语义）', async () => {
    installFetch(() => jsonResponse({ errors: [], authoritativeDirectories: null, discoveryComplete: true }))
    const { getQuestions } = await loadEndpoints()
    await expect(getQuestions()).rejects.toMatchObject({ code: 'malformed_response' })
    const partial = {
      items: [],
      errors: [{ directory: '/d', code: 'upstream_unavailable' }],
      authoritativeDirectories: null,
      discoveryComplete: false,
    }
    installFetch(() => jsonResponse(partial))
    await expect(getQuestions()).resolves.toEqual(partial)
  })

  it('getPermissions：业务 4xx → ApiError 透传（code/httpStatus）', async () => {
    installFetch(() => jsonResponse({ code: 'version_required', accepted: [2, 2] }, { status: 400 }))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions()).rejects.toMatchObject({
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
    await expect(getQuestions()).resolves.toMatchObject({ items: [VALID_QUESTION_ENTRY] })
    installFetch(() => jsonResponse(qEnvelopeWith([VALID_PERMISSION_ENTRY])))
    const { getPermissions } = await loadEndpoints()
    await expect(getPermissions()).resolves.toMatchObject({ items: [VALID_PERMISSION_ENTRY] })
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
        await expect(getQuestions()).rejects.toMatchObject({
          name: 'ApiError',
          code: 'malformed_response',
        })
      })
    }

    it('authoritativeDirectories 合法 partial（string[]）通过', async () => {
      installFetch(() => jsonResponse(qEnvelopeWith([], { authoritativeDirectories: ['/w', '/x'], discoveryComplete: false })))
      const { getQuestions } = await loadEndpoints()
      await expect(getQuestions()).resolves.toMatchObject({ authoritativeDirectories: ['/w', '/x'] })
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
        await expect(getQuestions()).rejects.toMatchObject({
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
        await expect(getPermissions()).rejects.toMatchObject({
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
  it('getAgents/getCommands：?v=4 + directory query，响应裸数组', async () => {
    installFetch(
      route(versionsV4, (url) =>
        pathOf(url) === '/slimapi/agent'
          ? jsonResponse([VALID_AGENT_ENTRY])
          : jsonResponse([VALID_COMMAND_ENTRY]),
      ),
    )
    const { getAgents, getCommands } = await loadEndpoints()

    await expect(getAgents('/workspace')).resolves.toEqual([VALID_AGENT_ENTRY])
    expect(pathOf(calls[0].url)).toBe('/slimapi/agent')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/workspace')
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()

    await expect(getCommands('/workspace')).resolves.toEqual([VALID_COMMAND_ENTRY])
    expect(pathOf(calls[1].url)).toBe('/slimapi/command')
    expect(queryOf(calls[1].url).get('v')).toBe('4')
    expect(queryOf(calls[1].url).get('directory')).toBe('/workspace')
  })

  it.each([
    ['agent', () => import('./endpoints').then(({ getAgents }) => getAgents())],
    ['command', () => import('./endpoints').then(({ getCommands }) => getCommands())],
  ])('%s：非数组响应 reject malformed_response', async (_name, call) => {
    installFetch(() => jsonResponse({ items: [] }))
    await expect(call()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('catalog：元素非对象或 name 为空均 reject malformed_response', async () => {
    installFetch(() => jsonResponse([null]))
    const { getAgents } = await loadEndpoints()
    await expect(getAgents()).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(() => jsonResponse([{ ...VALID_AGENT_ENTRY, name: '' }]))
    await expect(getAgents()).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(() => jsonResponse([{ ...VALID_COMMAND_ENTRY, name: 42 }]))
    const { getCommands } = await loadEndpoints()
    await expect(getCommands()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('catalog：空数组合法，hints 作为 opaque 对象透传', async () => {
    installFetch(() => jsonResponse([]))
    const { getCommands } = await loadEndpoints()
    await expect(getCommands()).resolves.toEqual([])

    installFetch(() => jsonResponse([{ ...VALID_COMMAND_ENTRY, hints: { nested: ['opaque'] } }]))
    await expect(getCommands()).resolves.toMatchObject([{ hints: { nested: ['opaque'] } }])
  })
})

describe('M3 messages mode=merged', () => {
  const VALID_MESSAGE = { info: { id: 'm_1' }, parts: [] }

  it('mode=merged 追加到 envelope 请求', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [VALID_MESSAGE], nextCursor: null })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('s_1', { mode: 'merged' })).resolves.toMatchObject({
      items: [VALID_MESSAGE],
    })
    expect(queryOf(calls[0].url).get('mode')).toBe('merged')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
  })
})

/* ------------------- getSessionSkeleton（micro-PR，B5a-5 消费） ------------------- */

describe('getSessionSkeleton', () => {
  it('路径 /slimapi/session/{sid}?v=4&directory=，头仅 X-Client-*；返回 skeleton', async () => {
    const skel = { id: 'ses_1', directory: '/w', title: 't' }
    installFetch(route(versionsV4, () => jsonResponse(skel)))
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1', { directory: '/w' })).resolves.toEqual(skel)
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/w')
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it('sid 编码进路径', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ id: 's/x', directory: '/w' })),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await getSessionSkeleton('s/x')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/s%2Fx')
  })

  it('fail-closed：200 缺 directory → malformed_response（移组判定依赖该字段）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ id: 'ses_1' })))
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1')).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

  it('404 → ApiError 抛出（调用方按 remove 语义处理）', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ code: 'thin_route_not_found', message: 'gone' }, { status: 404 }),
      ),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_gone')).rejects.toMatchObject({
      httpStatus: 404,
    })
  })

  it('tokens_* 五平铺列 → tokenColumns 归一化（与 getSessions 列表投影同形，changed 定向刷新消费）', async () => {
    // live 实测（sidecar 4.2.0）：单查 skeleton_session 投影带 tokens_* 平铺列。
    // 归一化后 changed 定向刷新用单查结果替换列表条目时 token 列不缺失——
    // ContextTab.readTokenColumns / applySessionUpsert 消费 tokenColumns 嵌套形状。
    installFetch(
      route(versionsV4, () =>
        jsonResponse({
          id: 'ses_1',
          directory: '/w',
          title: 't',
          tokens_input: 1200,
          tokens_output: 300,
          tokens_reasoning: null, // null = 显式归零
          tokens_cache_read: 50,
          tokens_cache_write: null,
        }),
      ),
    )
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_1', { directory: '/w' })).resolves.toEqual({
      id: 'ses_1',
      directory: '/w',
      title: 't',
      tokens_input: 1200,
      tokens_output: 300,
      tokens_reasoning: null,
      tokens_cache_read: 50,
      tokens_cache_write: null,
      tokenColumns: { input: 1200, output: 300, reasoning: 0, cache_read: 50, cache_write: 0 },
    })
  })

  it('无 tokens_* 平铺列 → 不注入 tokenColumns（原样返回）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ id: 'ses_2', directory: '/w' })))
    const { getSessionSkeleton } = await loadEndpoints()
    await expect(getSessionSkeleton('ses_2')).resolves.toEqual({ id: 'ses_2', directory: '/w' })
  })
})

/* ---------------------------------------------------------------------------
 * B5b-3（PHASE-5 L7）→ P5 收官（批次⑥）：/file 通路（fileUrl 双编码 + raw 链接形态）
 * ------------------------------------------------------------------------- */

describe('B5b-3：fileUrl 双 encodeURIComponent（P5 raw 形态）', () => {
  it('path/v/directory 保留字符（& = ? / 空格）全量编码，href 为 raw query 形态', async () => {
    const { fileUrl } = await loadEndpoints()
    expect(fileUrl('/work/dir', 'src/a.ts')).toBe(
      '/slimapi/file/raw?path=src%2Fa.ts&v=4&directory=%2Fwork%2Fdir',
    )
    const href = fileUrl('a&b=c?d e/f', 'x&y=z?q r/s t')
    expect(href).toBe(
      '/slimapi/file/raw?path='
        + encodeURIComponent('x&y=z?q r/s t')
        + '&v=4&directory='
        + encodeURIComponent('a&b=c?d e/f'),
    )
    // 不用 URLSearchParams 形态（空格 → +）；显式 %20 且无裸 & 混入
    expect(href).not.toContain('+')
    expect(href.startsWith('/slimapi/file/raw?path=x%26y%3Dz%3Fq%20r%2Fs%20t&v=4&directory=')).toBe(true)
    // 可逆：按 query 解析后与原值一致
    const params = queryOf(href)
    expect(params.get('directory')).toBe('a&b=c?d e/f')
    expect(params.get('path')).toBe('x&y=z?q r/s t')
    expect(params.get('v')).toBe('4')
  })
})

/* 终审 F2：fileUrl 域反解——MessageView 点击拦截（onMessageBodyClick）用。
 * 规范相对 href 可逆还原业务参数；一切非规范形态（跨 origin / dot-segment /
 * 路径段形态 / 家族外路由）返回 null（不拦截，放行默认行为）。 */
describe('B5b-3 F2：parseFileContentHref（点击拦截反解，P5 raw 形态）', () => {
  it('fileUrl 产出的 href 可逆还原 directory/path（含保留字符）', async () => {
    const { fileUrl, parseFileContentHref } = await loadEndpoints()
    const href = fileUrl('/work/dir x', 'src/a&b.ts')
    expect(parseFileContentHref(href)).toEqual({ directory: '/work/dir x', path: 'src/a&b.ts' })
    // 未编码的直观形态同获支持（renderer 放行的等价形态；须携带 v=4）
    expect(parseFileContentHref('/slimapi/file/raw?path=src/a.ts&v=4&directory=/work')).toEqual({
      directory: '/work',
      path: 'src/a.ts',
    })
  })

  it('跨 origin 绝对形态 / 非 raw 路由 / 路径段形态 / dot-segment / 缺 v → null', async () => {
    const { parseFileContentHref } = await loadEndpoints()
    const origin = window.location.origin
    expect(parseFileContentHref(`http://evil.com/slimapi/file/raw?path=b&v=4&directory=a`)).toBeNull()
    expect(parseFileContentHref(`//evil.com/slimapi/file/raw?path=b&v=4&directory=a`)).toBeNull()
    // 同源绝对形态：可反解（renderer gate 放行的同一形态族）
    expect(parseFileContentHref(`${origin}/slimapi/file/raw?path=b&v=4&directory=a`)).toEqual({
      directory: 'a',
      path: 'b',
    })
    // 家族外 / 路径段形态 / dot-segment 逃逸 / 大写
    expect(parseFileContentHref('/slimapi/sessions')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw/secret.png')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw?path=../etc&v=4&directory=a')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw?path=%2e%2e%2Fetc&v=4&directory=a')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw?path=a%5C..%5Cb&v=4&directory=a')).toBeNull()
    expect(parseFileContentHref('/SLIMAPI/FILE/RAW?path=b&v=4&directory=a')).toBeNull()
    // 缺 v=4（直开导航无法命中服务端，不构成可反解形态）
    expect(parseFileContentHref('/slimapi/file/raw?path=b&directory=a')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw?path=b&v=3&directory=a')).toBeNull()
    // 缺参/空值
    expect(parseFileContentHref('/slimapi/file/raw?path=b&v=4')).toBeNull()
    expect(parseFileContentHref('/slimapi/file/raw?path=b&v=4&directory=')).toBeNull()
  })
})

/* ------------------- P5（slimapi 4.11.0）/file/raw 裸字节直读 ------------------- */

describe('P5 getFileRaw', () => {
  it('GET /slimapi/file/raw?v=4&directory=&path=：裸 Response 透传（body + Content-Type），无 If-None-Match', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    installFetch(
      route(
        versionsV4,
        () => new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } }),
      ),
    )
    const { getFileRaw } = await loadEndpoints()
    const response = await getFileRaw('/work', 'logo.png')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
    expect(calls.length).toBe(1) // 无 versions 探测（协商仅 getSessions/启动链触发）
    const req = calls[0]!
    expect(req.method).toBe('GET')
    expect(pathOf(req.url)).toBe('/slimapi/file/raw')
    expect(queryOf(req.url).get('path')).toBe('logo.png')
    expect(queryOf(req.url).get('v')).toBe('4')
    expect(queryOf(req.url).get('directory')).toBe('/work')
    expect(headerGet(req.headers, 'if-none-match')).toBeUndefined() // 一次性下载：无条件请求
  })

  it('text/plain 同通道：body 与 Content-Type 原样透传（服务端 MIME 保真）', async () => {
    installFetch(
      route(
        versionsV4,
        () => new Response('hello 文件', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
      ),
    )
    const { getFileRaw } = await loadEndpoints()
    const response = await getFileRaw('/work', 'a.txt')
    expect(await response.text()).toBe('hello 文件')
    expect(response.headers.get('Content-Type')).toBe('text/plain')
  })

  it('413 response_too_large → ApiError（就地报错，不回退 /file/content）', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ code: 'response_too_large', message: 'too big' }, { status: 413 }),
      ),
    )
    const { getFileRaw } = await loadEndpoints()
    await expect(getFileRaw('/w', 'big.bin')).rejects.toMatchObject({
      code: 'response_too_large',
      httpStatus: 413,
      message: 'too big',
    })
    expect(calls.length).toBe(1) // 单请求，无 413 回退重发
    expect(pathOf(calls[0]!.url)).toBe('/slimapi/file/raw')
  })

  it('502 raw_decode_failed → ApiError（上游信封畸形）', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ code: 'raw_decode_failed', message: 'envelope broken' }, { status: 502 }),
      ),
    )
    const { getFileRaw } = await loadEndpoints()
    await expect(getFileRaw('/w', 'x.bin')).rejects.toMatchObject({
      code: 'raw_decode_failed',
      httpStatus: 502,
    })
  })

  it('503 upstream_unavailable → ApiError（上游 5xx 归一）', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ code: 'upstream_unavailable' }, { status: 503 })),
    )
    const { getFileRaw } = await loadEndpoints()
    await expect(getFileRaw('/w', 'x.bin')).rejects.toMatchObject({
      code: 'upstream_unavailable',
      httpStatus: 503,
    })
  })

  it('入参 fail-closed（零 fetch）：空 path TypeError / 空 directory TypeError / dot-segment → invalid_file_path', async () => {
    installFetch(route(versionsV4, () => new Response('x')))
    const { getFileRaw } = await loadEndpoints()
    await expect(getFileRaw('/w', '')).rejects.toThrow(TypeError)
    await expect(getFileRaw('/w', '')).rejects.toThrow('getFileRaw: path 不得为空') // op 参数化（批次⑤ C.1）
    await expect(getFileRaw('', 'a.ts')).rejects.toThrow(TypeError)
    for (const bad of ['../etc/passwd', 'src/../../etc', './x', '/etc/passwd', 'a\\..\\b']) {
      await expect(getFileRaw('/w', bad)).rejects.toMatchObject({ code: 'invalid_file_path' })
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
    await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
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
      path: '/slimapi/session/ses_1',
      invoke: async () => (await loadEndpoints()).archiveSession('ses_1', '/work', 123),
    },
    {
      method: 'DELETE',
      path: '/slimapi/session/ses_1',
      invoke: async () => (await loadEndpoints()).deleteSession('ses_1', '/work'),
    },
    {
      method: 'POST',
      path: '/slimapi/session',
      invoke: async () => (await loadEndpoints()).createSession('/work'),
    },
  ] as const

  it.each(cases)('$method 成功：保留路径、目录绑定与方法', async ({ method, path, invoke }) => {
    installFetch(() => (method === 'DELETE' ? new Response(null, { status: 204 }) : jsonResponse({ id: 'ses_new' })))

    await invoke()
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe(method)
    expect(pathOf(calls[0].url)).toBe(path)
    if (method === 'DELETE') {
      expect(calls[0].body).toBeUndefined()
      expect(headerGet(calls[0].headers, 'content-type')).toBeUndefined()
    }
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(calls[0].headers, 'x-slimapi-version')).toBeUndefined()
  })

  it.each(cases)('$method 失败：统一解析 ApiError', async ({ invoke }) => {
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

    await archiveSession('ses_1', '/work', 1_726_000_000_000)
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ time: { archived: 1_726_000_000_000 } })

    await archiveSession('ses_1', '/work', null)
    expect(JSON.parse(calls[1].body ?? '')).toEqual({ time: { archived: null } })
  })

  it('POST createSession 发送最小 body {directory}', async () => {
    installFetch(() => jsonResponse({ id: 'ses_new', title: 'New session' }))
    const { createSession } = await loadEndpoints()
    await expect(createSession('/work')).resolves.toMatchObject({ id: 'ses_new' })
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ directory: '/work' })
  })

  it('PATCH 恒 ?v=4（协商层已锁定 wire=4）', async () => {
    installFetch(
      route(
        () => jsonResponse(VERSIONS_V4),
        () => jsonResponse({ id: 'ses_1' }),
      ),
    )
    const { archiveSession, detectApiMode } = await loadEndpoints()
    await detectApiMode()
    await archiveSession('ses_1', '/work', 123)
    expect(queryOf(calls[1].url).get('v')).toBe('4')
  })

  it.each([
    ['archiveSession', async () => (await loadEndpoints()).archiveSession('s', '', 1)],
    ['deleteSession', async () => (await loadEndpoints()).deleteSession('s', '')],
    ['createSession', async () => (await loadEndpoints()).createSession('')],
  ])('%s 空目录 fail-closed 且不发 fetch', async (_name, invoke) => {
    installFetch(() => jsonResponse({}))
    await expect(invoke()).rejects.toThrow(TypeError)
    expect(calls).toHaveLength(0)
  })
})

describe('renameSession', () => {
  it('PATCH /slimapi/session/{sid}?v=4&directory=，body {title}，返回 SessionSkeleton', async () => {
    installFetch(() => jsonResponse({ id: 'ses_1', directory: '/work', title: '新标题' }))
    const { renameSession } = await loadEndpoints()
    const result = await renameSession('ses_1', '新标题', { directory: '/work' })
    expect(result).toMatchObject({ id: 'ses_1', title: '新标题' })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('PATCH')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses_1')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ title: '新标题' })
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
  })

  it('空 title（空串/纯空白）抛 TypeError 且不发请求', async () => {
    installFetch(() => jsonResponse({}))
    const { renameSession } = await loadEndpoints()
    await expect(renameSession('ses_1', '', { directory: '/w' })).rejects.toThrow(TypeError)
    await expect(renameSession('ses_1', '   ', { directory: '/w' })).rejects.toThrow(TypeError)
    expect(calls).toHaveLength(0)
  })

  it('空 sid 抛 TypeError', async () => {
    installFetch(() => jsonResponse({}))
    const { renameSession } = await loadEndpoints()
    await expect(renameSession('', '标题', { directory: '/w' })).rejects.toThrow(TypeError)
    expect(calls).toHaveLength(0)
  })

  it('title trim 后发送，body {title} 不含原始空白', async () => {
    installFetch(() => jsonResponse({ id: 'ses_1', directory: '/w', title: 'trimmed' }))
    const { renameSession } = await loadEndpoints()
    await renameSession('ses_1', '  trimmed  ', { directory: '/w' })
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ title: 'trimmed' })
  })

  it('directory 参数透传（如 archiveSession 模式）', async () => {
    installFetch(() => jsonResponse({ id: 'ses_1', directory: '/custom/dir', title: 't' }))
    const { renameSession } = await loadEndpoints()
    await renameSession('ses_1', 't', { directory: '/custom/dir' })
    expect(queryOf(calls[0].url).get('directory')).toBe('/custom/dir')
  })

  it('失败响应解析为 ApiError', async () => {
    installFetch(() => jsonResponse({ code: 'write_rejected' }, { status: 409 }))
    const { renameSession } = await loadEndpoints()
    await expect(renameSession('ses_1', 't', { directory: '/w' })).rejects.toMatchObject({
      name: 'ApiError',
      code: 'write_rejected',
      httpStatus: 409,
    })
  })

  it('特殊字符 sid 经 encodeURIComponent 编码', async () => {
    installFetch(() => jsonResponse({ id: 'ses/1 x', directory: '/w', title: 't' }))
    const { renameSession } = await loadEndpoints()
    await renameSession('ses/1 x', 't', { directory: '/w' })
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/ses%2F1%20x')
  })
})

/* ------- sidecar v4.3.0 §16：session 写操作 POST 等效路由（readiness 门控，F-007 经 classifyReadiness） ------- */

/** C-030 U 十一项全集（与服务端恒发 required 同形；slimapi 4.11.0 起第 11 项 sessions.details.v4）。 */
const READINESS_REQUIRED_ALL = [
  'selector.v4',
  'session.list.global.v4',
  'session.single.projection.v4',
  'messages.expand.v4',
  'providers.redacted.v4',
  'events.global.replay.v4',
  'events.token.replay.v4',
  'representation.vary.v4',
  'method.boundary.v4',
  'session.post-actions.v4',
  'sessions.details.v4',
]

/**
 * 协商门闩（globalSessions）+ 合法 readiness（F-007 分类器视角）声明
 * session.post-actions.v4：required=U 全集；satisfied 含 ⑦ 依赖对
 * （post-actions + method.boundary）但不含 messages.expand.v4 → ready=false
 * 自洽（required ⊄ satisfied）；caps["4"] 无 expand 键 → ⑤ 自洽。
 */
const versionsPostActions = () =>
  jsonResponse({
    current: 4,
    available: [3, 4],
    capabilities: {
      '4': {
        globalSessions: true,
        readiness: {
          ready: false,
          required: READINESS_REQUIRED_ALL,
          satisfied: ['method.boundary.v4', 'session.post-actions.v4'],
        },
      },
    },
    sidecarVersion: '4.11.0',
  })

describe('session 写操作 POST 等效路由（sidecar v4.3.0 契约 §16 POST 族）', () => {
  it('门控通过：archiveSession 发 POST /session/ses_1，body 含 time.archived', async () => {
    installFetch(route(versionsPostActions, () => jsonResponse({ id: 'ses_1' })))
    const { detectApiMode, archiveSession } = await loadEndpoints()
    await expect(detectApiMode()).resolves.toMatchObject({ selectedWireVersion: 4 })
    await archiveSession('ses_1', '/work', 123)
    expect(calls).toHaveLength(2) // versions 探测 + 1 次写
    expect(calls[1].method).toBe('POST')
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/ses_1')
    expect(JSON.parse(calls[1].body ?? '')).toEqual({ time: { archived: 123 } })
    expect(queryOf(calls[1].url).get('v')).toBe('4')
    expect(queryOf(calls[1].url).get('directory')).toBe('/work')
  })

  it('门控通过：取消归档（archived=null）走 POST，body {time:{archived:null}}', async () => {
    installFetch(route(versionsPostActions, () => jsonResponse({ id: 'ses_1' })))
    const { detectApiMode, archiveSession } = await loadEndpoints()
    await detectApiMode()
    await archiveSession('ses_1', '/work', null)
    expect(calls[1].method).toBe('POST')
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/ses_1')
    expect(JSON.parse(calls[1].body ?? '')).toEqual({ time: { archived: null } })
  })

  it('门控通过：deleteSession 发 POST /session/ses_1/delete（≡ DELETE）', async () => {
    // deleteSession 不消费响应体：200 JSON / 204 均可
    installFetch(route(versionsPostActions, () => jsonResponse({ id: 'ses_1' })))
    const { detectApiMode, deleteSession } = await loadEndpoints()
    await detectApiMode()
    await deleteSession('ses_1', '/work')
    expect(calls[1].method).toBe('POST')
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/ses_1/delete')
    expect(calls[1].body).toBeUndefined() // 原样转发，无 body
  })

  it('门控通过：特殊字符 sid 经 encodeURIComponent 编码进 POST 路径', async () => {
    installFetch(route(versionsPostActions, () => jsonResponse({ id: 'ses_new' })))
    const { detectApiMode, archiveSession, deleteSession } = await loadEndpoints()
    await detectApiMode()
    const sid = 'ses/1 x?y'
    await archiveSession(sid, '/work', 1)
    expect(pathOf(calls[1].url)).toBe(`/slimapi/session/${encodeURIComponent(sid)}`)
    await deleteSession(sid, '/work')
    expect(pathOf(calls[2].url)).toBe(`/slimapi/session/${encodeURIComponent(sid)}/delete`)
  })

  it('门控不通过（capabilities["4"] 无 readiness，sidecar 4.2）→ 仍 PATCH/DELETE（回归锚定）', async () => {
    installFetch(
      route(
        () => jsonResponse({ ...VERSIONS_V4, sidecarVersion: '4.2.0' }),
        () => jsonResponse({ id: 'ses_1' }),
      ),
    )
    const { detectApiMode, archiveSession, deleteSession } = await loadEndpoints()
    await detectApiMode()
    await archiveSession('ses_1', '/work', 123)
    expect(calls[1].method).toBe('PATCH')
    expect(pathOf(calls[1].url)).toBe('/slimapi/session/ses_1')
    await deleteSession('ses_1', '/work')
    expect(calls[2].method).toBe('DELETE')
    expect(pathOf(calls[2].url)).toBe('/slimapi/session/ses_1')
  })

  it('门控不通过（合法 readiness 但 satisfied 缺 session.post-actions.v4 项）→ 仍 PATCH/DELETE', async () => {
    installFetch(
      route(
        () =>
          jsonResponse({
            ...VERSIONS_V4,
            capabilities: {
              '4': {
                globalSessions: true,
                readiness: {
                  ready: false,
                  required: READINESS_REQUIRED_ALL,
                  satisfied: ['method.boundary.v4'],
                },
              },
            },
            sidecarVersion: '4.11.0',
          }),
        () => jsonResponse({ id: 'ses_1' }),
      ),
    )
    const { detectApiMode, archiveSession, deleteSession } = await loadEndpoints()
    await detectApiMode()
    await archiveSession('ses_1', '/work', 123)
    expect(calls[1].method).toBe('PATCH')
    await deleteSession('ses_1', '/work')
    expect(calls[2].method).toBe('DELETE')
  })

  it('F-007 矛盾 fail-close（⑦：satisfied 含 post-actions 缺 method.boundary）→ 仍 PATCH/DELETE + warn 上报', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      installFetch(
        route(
          () =>
            jsonResponse({
              ...VERSIONS_V4,
              capabilities: {
                '4': {
                  globalSessions: true,
                  readiness: {
                    ready: false,
                    required: READINESS_REQUIRED_ALL,
                    satisfied: ['session.post-actions.v4'],
                  },
                },
              },
              sidecarVersion: '4.11.0',
            }),
          () => jsonResponse({ id: 'ses_1' }),
        ),
      )
      const { detectApiMode, archiveSession } = await loadEndpoints()
      await detectApiMode()
      await archiveSession('ses_1', '/work', 123)
      expect(calls[1].method).toBe('PATCH')
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('C-033 条件 7'))
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('sessionPostActionsEnabled 单元：未协商（null）/ v3 / 合法通过 / 矛盾 fail-close 四态', async () => {
    installFetch(route(versionsPostActions, () => jsonResponse({ id: 'ses_1' })))
    const { sessionPostActionsEnabled, archiveSession } = await loadEndpoints()
    expect(sessionPostActionsEnabled()).toBe(false) // 未 detectApiMode → cachedMode=null
    await archiveSession('ses_1', '/work', 123)
    expect(calls[0].method).toBe('PATCH') // 未协商不触发探测，直接走 PATCH
    expect(sessionPostActionsEnabled(null)).toBe(false)
    expect(sessionPostActionsEnabled({ selectedWireVersion: 3, versions: undefined })).toBe(false)
    expect(
      sessionPostActionsEnabled({
        selectedWireVersion: 4,
        versions: {
          current: 4,
          available: [4],
          capabilities: {
            '4': {
              globalSessions: true,
              readiness: {
                ready: false,
                required: READINESS_REQUIRED_ALL,
                satisfied: ['method.boundary.v4', 'session.post-actions.v4'],
              },
            },
          },
        },
      }),
    ).toBe(true)
    // C-033 ④：readiness 非对象 → 矛盾 fail-close（不回退静态键/不从 current 推断）
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(
        sessionPostActionsEnabled({
          selectedWireVersion: 4,
          versions: {
            current: 4,
            available: [4],
            capabilities: { '4': { globalSessions: true, readiness: 'broken' as never } },
          },
        }),
      ).toBe(false)
      expect(warnSpy).toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('Wave 2 只读端点与闭合投影', () => {
  it('listDir：/slimapi/file 路径 + ?v=4&directory= 与 LegacyEntry 闭合字段', async () => {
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

    await expect(listDir('/work', '/work')).resolves.toEqual([
      { name: 'src', path: 'src', absolute: '/work/src', type: 'directory', ignored: false },
    ])
    expect(pathOf(calls[0].url)).toBe('/slimapi/file')
    expect(queryOf(calls[0].url).get('path')).toBe('/work')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
  })

  it('getProviders：v4 数组投影（limit 在场）→ 闭合 DTO，明文 key/env/options 与其它字段不外泄', async () => {
    // v4 live 形状（providers-projection-v2）：models 为数组；本例 limit 三子键在场。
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
            models: [
              {
                id: 'model-a',
                providerID: 'provider-a',
                name: 'Model A',
                limit: { context: 128_000, input: 32_000, output: 8_192 },
                status: { state: 'ready' },
                variants: [{ id: 'default', options: { apiKey: 'variant-secret' } }],
              },
            ],
          },
        ],
        default: { 'provider-a': 'model-a' },
      }),
    )
    const { getProviders } = await loadEndpoints()

    const result = await getProviders('/work')
    expect(result).toEqual([
      {
        id: 'provider-a',
        name: 'Provider A',
        models: [
          { id: 'model-a', name: 'Model A', limit: { context: 128_000, input: 32_000, output: 8_192 } },
        ],
      },
    ])
    expect(JSON.stringify(result)).not.toContain('sk-plaintext-secret')
    expect(JSON.stringify(result)).not.toContain('PROVIDER_KEY')
    expect(JSON.stringify(result)).not.toContain('options')
    expect(JSON.stringify(result)).not.toContain('variant-secret')
    expect(pathOf(calls[0].url)).toBe('/slimapi/config/providers')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
  })

  it('T3 providers v4 live 投影：models 数组 + 无 limit 字段 → 正常解析（limit 缺省仍可用）', async () => {
    // v4 live 实测（sidecar 4.2.0）：顶层 {default, providers[]}；providers[] 元素
    // {id, name, source?, models:[...]}；models 元素 {id, name, providerID, status,
    // variants}——**无 limit**。缺省条目不带 limit 键（消费端只显 token 数）。
    installFetch(() =>
      jsonResponse({
        default: { 'zhipuai-coding-plan': 'glm-5.3' },
        providers: [
          {
            id: 'zhipuai-coding-plan',
            name: '智谱',
            source: 'api',
            models: [
              {
                id: 'glm-5.3',
                name: 'GLM 5.3',
                providerID: 'zhipuai-coding-plan',
                status: { state: 'ready', detail: null },
                variants: [{ id: 'default', name: 'Default' }],
              },
              { id: 'glm-5.3-air', name: 'GLM 5.3 Air', providerID: 'zhipuai-coding-plan' },
            ],
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    const result = await getProviders('/work')
    expect(result).toEqual([
      {
        id: 'zhipuai-coding-plan',
        name: '智谱',
        models: [
          { id: 'glm-5.3', name: 'GLM 5.3' },
          { id: 'glm-5.3-air', name: 'GLM 5.3 Air' },
        ],
      },
    ])
    // 闭合投影：default/source/providerID/status/variants 均不穿透。
    const json = JSON.stringify(result)
    for (const banned of ['env', 'apiKey', 'options', 'key', 'variants', 'status', 'source', 'default']) {
      expect(json).not.toContain(banned)
    }
  })

  it('T3 providers v4：limit 缺省与在场混排——在场条目保留三子键，缺省条目无 limit 键', async () => {
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'mixed',
            name: 'Mixed',
            models: [
              { id: 'with-limit', name: 'With Limit', limit: { context: 200_000, output: 8_192 } },
              { id: 'no-limit', name: 'No Limit' },
            ],
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    await expect(getProviders('/work')).resolves.toEqual([
      {
        id: 'mixed',
        name: 'Mixed',
        models: [
          { id: 'with-limit', name: 'With Limit', limit: { context: 200_000, output: 8_192 } },
          { id: 'no-limit', name: 'No Limit' },
        ],
      },
    ])
  })

  it('F-015：limit 无 context（仅 input/output）→ 合法子键保留，条目带 limit 键', async () => {
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'p',
            name: 'P',
            models: [{ id: 'm', name: 'M', limit: { input: 60_000, output: 4_096 } }],
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    await expect(getProviders('/work')).resolves.toEqual([
      { id: 'p', name: 'P', models: [{ id: 'm', name: 'M', limit: { input: 60_000, output: 4_096 } }] },
    ])
  })

  it('F-015：limit 无 output（仅 context）→ 保留 context，不凭空补 output', async () => {
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'p',
            name: 'P',
            models: [{ id: 'm', name: 'M', limit: { context: 128_000 } }],
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    await expect(getProviders('/work')).resolves.toEqual([
      { id: 'p', name: 'P', models: [{ id: 'm', name: 'M', limit: { context: 128_000 } }] },
    ])
  })

  it('F-015：limit 子键逐子键 int-else-omit——非整数/负数/字符串值省略，全缺 → 无 limit 键（不 fail-closed）', async () => {
    installFetch(() =>
      jsonResponse({
        providers: [
          {
            id: 'broken',
            name: 'Broken',
            models: [
              // context 畸形省略，input 合法保留
              { id: 'mixed', name: 'Mixed', limit: { context: 'unlimited', input: 60_000 } },
              // 三键全畸形 → 无 limit 键
              { id: 'none', name: 'None', limit: { context: 'unlimited', input: 1.5, output: -1 } },
            ],
          },
        ],
      }),
    )
    const { getProviders } = await loadEndpoints()
    await expect(getProviders('/work')).resolves.toEqual([
      {
        id: 'broken',
        name: 'Broken',
        models: [
          { id: 'mixed', name: 'Mixed', limit: { input: 60_000 } },
          { id: 'none', name: 'None' },
        ],
      },
    ])
  })

  it('getProviders：畸形响应错误不携带原始敏感字段', async () => {
    installFetch(() => jsonResponse({ providers: [{ key: 'must-not-leak' }] }))
    const { getProviders } = await loadEndpoints()
    const error = await getProviders('/work').catch((caught) => caught)
    expect(error).toMatchObject({ code: 'malformed_response', fields: {} })
    expect(String(error)).not.toContain('must-not-leak')
    expect(pathOf(calls[0].url)).toBe('/slimapi/config/providers')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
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
    const error = await getProviders('/work').catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'provider_error', fields: {} })
    expect(
      typeof error === 'object' && error !== null && 'fields' in error ? error.fields : null,
    ).toEqual({})
    expect(String(error)).not.toContain('must-not-leak')
  })

  it('getChildren：使用实际 sid 路径 + ?v=4&directory= 并返回 skeleton 数组', async () => {
    const child = { id: 'child_1', directory: '/work', parentID: 'ses/child', title: 'Child' }
    installFetch(() => jsonResponse([child]))
    const { getChildren } = await loadEndpoints()

    await expect(getChildren('ses/child', '/work')).resolves.toEqual([child])
    expect(pathOf(calls[0].url)).toBe('/slimapi/sessions/ses%2Fchild/children')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
    expect(headerGet(calls[0].headers, 'x-opencode-directory')).toBeUndefined()
  })
})

/* ---------------------------------------------------------------------------
 * Task 1（v3-traffic-plan）：ETag 条件请求——modeGet 条件通道 + 端点集成
 * ------------------------------------------------------------------------- */

describe('T1-C2 modeGet 条件通道（经端点驱动，fetch mock 断言）', () => {
  it('缓存命中 → 请求注入 If-None-Match；首次（miss）不带', async () => {
    installFetch(
      route(
        versionsV4,
        () => jsonResponse({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true }, { headers: { ETag: 'e1' } }),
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
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true }, { headers: { ETag: 'e1' } })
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
      route(versionsV4, () => {
        n += 1
        if (n === 1) {
          return jsonResponse({ items: [{ id: 's1', directory: '/w' }], nextCursor: null, complete: true }, { headers: { ETag: 'e1' } })
        }
        if (n === 2) {
          return new Response(null, { status: 304 }) // 缓存被清后仍 304（防御通道）
        }
        return jsonResponse({ items: [{ id: 's2', directory: '/w' }], nextCursor: null, complete: true }) // 重发 200（无 ETag）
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
      route(versionsV4, () => {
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
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse({ items: [], nextCursor: null, complete: true }, { headers: { ETag: 'e1' } })
          : jsonResponse({ items: [], nextCursor: null, complete: true }) // 无 ETag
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
  it('getSessions：二次带 INM；304 上层拿同形 SessionsPage', async () => {
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse({ items: [{ id: 's1', directory: '/d' }], nextCursor: null, complete: true }, {
              headers: { ETag: 'e1' },
            })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getSessions } = await loadEndpoints()
    const first = await getSessions({})
    const second = await getSessions({})
    expect(headerGet(calls[2].headers, 'if-none-match')).toBe('e1')
    expect(second).toEqual(first)
    expect(second).toEqual({ items: [{ id: 's1', directory: '/d' }], nextCursor: null, complete: true })
  })

  it('getSessionStatus：二次带 INM；304 返回归一化 status Record', async () => {
    const record = { ses_1: { type: 'busy', turn: 2 } }
    let n = 0
    installFetch(
      route(versionsV4, (url) => {
        if (pathOf(url) !== '/slimapi/sessions/status') return jsonResponse({})
        n += 1
        return n === 1 ? jsonResponse(record, { headers: { ETag: 'e1' } }) : new Response(null, { status: 304 })
      }),
    )
    const { getSessionStatus } = await loadEndpoints()
    await expect(getSessionStatus()).resolves.toEqual(record)
    await expect(getSessionStatus()).resolves.toEqual(record)
    expect(headerGet(calls[1].headers, 'if-none-match')).toBe('e1')
    expect(n).toBe(2)
  })

  it('getChildren（P2 thin ETag 接入）：首轮 200 存 ETag，次轮带 INM；304 回放同形 skeleton 数组', async () => {
    const child = { id: 'child_1', directory: '/work', parentID: 'ses/child', title: 'Child' }
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse([child], { headers: { ETag: 'e1' } })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getChildren } = await loadEndpoints()
    const first = await getChildren('ses/child', '/work')
    const second = await getChildren('ses/child', '/work')
    expect(second).toEqual(first)
    expect(second).toEqual([child])
    expect(n).toBe(2) // 304 命中即回放，无重发
    // 模块实例跨用例复用（versions 探测已在早前用例发生）→ 本用例 calls 即两次 children：
    // calls[0]=首轮 200（miss，无 INM）；calls[1]=次轮 304（带 INM）
    expect(headerGet(calls[0].headers, 'if-none-match')).toBeUndefined()
    expect(headerGet(calls[1].headers, 'if-none-match')).toBe('e1')
  })

  it('getChildren：缓存 key 含 directory——同 sid 换目录不误命中（两轮均全量 200、无 INM）', async () => {
    const child = { id: 'child_1', directory: '/w1', parentID: 'p', title: 'C1' }
    installFetch(route(versionsV4, () => jsonResponse([child], { headers: { ETag: 'e1' } })))
    const { getChildren } = await loadEndpoints()
    await getChildren('p', '/w1')
    await getChildren('p', '/w2')
    expect(headerGet(calls[0].headers, 'if-none-match')).toBeUndefined()
    expect(headerGet(calls[1].headers, 'if-none-match')).toBeUndefined()
    expect(queryOf(calls[1].url).get('directory')).toBe('/w2') // directory 作用域随请求正确传递
  })

  it('getDiff（P6 thin 路由）：首轮 200 存 ETag，次轮带 INM；304 回放同形 FileDiff[]', async () => {
    const diffs = [
      { path: 'src/a.ts', status: 'modified', diff: '@@ -1 +1 @@\n-a\n+b' },
      { file: 'docs/b.md', kind: 'added' },
    ]
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse(diffs, { headers: { ETag: 'e1' } })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getDiff } = await loadEndpoints()
    const first = await getDiff('ses/1', 'm1', '/work')
    const second = await getDiff('ses/1', 'm1', '/work')
    expect(second).toEqual(first)
    expect(second).toEqual(diffs)
    expect(n).toBe(2) // 304 命中即回放，无重发
    // versions 探测已在早前用例发生 → calls[0]=首轮 200（无 INM）；calls[1]=次轮 304（INM）
    expect(pathOf(calls[0].url)).toBe('/slimapi/sessions/ses%2F1/diff')
    expect(queryOf(calls[0].url).get('messageID')).toBe('m1')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBe('/work')
    expect(headerGet(calls[0].headers, 'if-none-match')).toBeUndefined()
    expect(headerGet(calls[1].headers, 'if-none-match')).toBe('e1')
  })

  it('getDiff：缓存 key 含 directory——同 sid 换目录不误命中（无 INM，directory 随请求）', async () => {
    installFetch(route(versionsV4, () => jsonResponse([], { headers: { ETag: 'e1' } })))
    const { getDiff } = await loadEndpoints()
    await getDiff('p', 'm1', '/w1')
    await getDiff('p', 'm1', '/w2')
    expect(headerGet(calls[0].headers, 'if-none-match')).toBeUndefined()
    expect(headerGet(calls[1].headers, 'if-none-match')).toBeUndefined()
    expect(queryOf(calls[1].url).get('directory')).toBe('/w2')
  })

  it('getDiff：入参 fail-closed（零 fetch）——空 sid/messageID/directory → TypeError', async () => {
    installFetch(route(versionsV4, () => jsonResponse([]))) // 重置 calls 基线
    const { getDiff } = await loadEndpoints()
    await expect(getDiff('', 'm1', '/w')).rejects.toThrow(TypeError)
    await expect(getDiff('p', '', '/w')).rejects.toThrow(TypeError)
    await expect(getDiff('p', 'm1', '')).rejects.toThrow(TypeError)
    expect(calls.length).toBe(0)
  })

  it('getDiff：非裸数组 / 含非对象元素 → malformed_response（fail-closed）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ diffs: [] })))
    const { getDiff } = await loadEndpoints()
    await expect(getDiff('p', 'm1', '/w')).rejects.toMatchObject({ code: 'malformed_response' })

    installFetch(route(versionsV4, () => jsonResponse([{ path: 'a' }, 'not-an-object'])))
    const { getDiff: g2 } = await loadEndpoints()
    await expect(g2('p', 'm1', '/w')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('getMessages：二次带 INM；304 返回同形 Page（v3 envelope 归一结果）', async () => {
    let n = 0
    installFetch(
      route(versionsV4, (url) => {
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
    expect(headerGet(calls[1].headers, 'if-none-match')).toBe('e1')
    expect(n).toBe(2)
  })
})

describe('P1 getMessages since 差分（slimapi 4.11.0）', () => {
  it('since 拼进 query；不发 If-None-Match、不写缓存（增量不可缓存）', async () => {
    let n = 0
    installFetch(
      route(versionsV4, (url) => {
        if (!pathOf(url).startsWith('/slimapi/messages/')) return jsonResponse({})
        n += 1
        const since = queryOf(url).get('since')
        if (since === null) {
          return jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: null }, { headers: { ETag: 'e-full' } })
        }
        return jsonResponse(
          { items: [], removed: [], nextSince: `next-${since}` },
          { headers: { ETag: `e-delta-${since}` } }, // 即使服务端给了 ETag 也不得入缓存
        )
      }),
    )
    const { getMessages } = await loadEndpoints()
    await getMessages('ses_1', { directory: '/w' }) // #1 全量：e-full 落缓存
    expect(headerGet(calls[0].headers, 'if-none-match')).toBeUndefined()

    await getMessages('ses_1', { directory: '/w', since: 't1' }) // #2 差分
    const q2 = queryOf(calls[1].url)
    expect(q2.get('since')).toBe('t1')
    expect(q2.get('before')).toBeNull()
    expect(headerGet(calls[1].headers, 'if-none-match')).toBeUndefined() // 无 etagKey

    await getMessages('ses_1', { directory: '/w', since: 't2' }) // #3 差分
    expect(headerGet(calls[2].headers, 'if-none-match')).toBeUndefined() // #2 的 ETag 未被缓存

    await getMessages('ses_1', { directory: '/w' }) // #4 全量：仍用 e-full（缓存未被差分污染）
    expect(headerGet(calls[3].headers, 'if-none-match')).toBe('e-full')
    expect(n).toBe(4)
  })

  it('since 增量形状透传：removed/nextSince 条件键 + nextCursor 缺席归一 null', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ items: [{ info: {}, parts: [] }], removed: ['msg_1', 'msg_2'], nextSince: 't9' }),
      ),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1', { directory: '/w', since: 't1' })
    expect(page).toEqual({
      items: [{ info: {}, parts: [] }],
      nextCursor: null, // 差分 nextCursor 缺席合法 → 归一 null（skip 必在断言）
      complete: true,
      removed: ['msg_1', 'msg_2'],
      nextSince: 't9',
    })
  })

  it('since 返回全量形状（无 removed 有 nextSince）→ 透传（服务端 reset 正常路径）', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: null, nextSince: 't3' }),
      ),
    )
    const { getMessages } = await loadEndpoints()
    const page = await getMessages('ses_1', { directory: '/w', since: 't1' })
    expect(page).toEqual({
      items: [{ info: {}, parts: [] }],
      nextCursor: null,
      complete: true,
      nextSince: 't3',
    })
    expect('removed' in page).toBe(false)
  })

  it('非 since 全量页带 nextSince → 透传且落缓存（304 回放含条件键）', async () => {
    let n = 0
    installFetch(
      route(versionsV4, (url) => {
        if (!pathOf(url).startsWith('/slimapi/messages/')) return jsonResponse({})
        n += 1
        return n === 1
          ? jsonResponse({ items: [{ info: {}, parts: [] }], nextCursor: null, nextSince: 't1' }, { headers: { ETag: 'e1' } })
          : new Response(null, { status: 304, headers: { ETag: 'e1' } })
      }),
    )
    const { getMessages } = await loadEndpoints()
    const first = await getMessages('ses_1', { directory: '/w' })
    expect(first.nextSince).toBe('t1')
    const second = await getMessages('ses_1', { directory: '/w' })
    expect(second).toEqual(first) // 304 回放同形（含 nextSince）
    expect(n).toBe(2)
  })

  it('since+before 同现 → 客户端 fail-fast（开发期断言，调用方契约）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ items: [], nextCursor: null })))
    const { getMessages } = await loadEndpoints()
    await expect(
      getMessages('ses_1', { directory: '/w', since: 't1', before: 'cur_9' }),
    ).rejects.toThrow('since 与 before 不可同现')
    expect(calls).toHaveLength(0) // 零请求
  })

  it('removed 非字符串数组 → malformed_response', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], removed: ['ok', 42], nextSince: 't2' })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1', { directory: '/w', since: 't1' })).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })

  it('nextSince 出现但非非空字符串 → malformed_response', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ items: [], removed: [], nextSince: '' })),
    )
    const { getMessages } = await loadEndpoints()
    await expect(getMessages('ses_1', { directory: '/w', since: 't1' })).rejects.toMatchObject({
      code: 'malformed_response',
    })
  })
})

/* ---------------------------------------------------------------------------
 * T6（UX Batch D Lane A3）：actions 全局通道 + fork/revert + parentID 透传回归
 * ------------------------------------------------------------------------- */

describe('T6 actions 全局通道（/slimapi/actions——无 directory，?v=4 必带）', () => {
  it('C1 getActions：GET /slimapi/actions?v=4，无 directory 参数；头仅 X-Client-*（GET 无 body）', async () => {
    const catalog = {
      enabled: true,
      actions: [
        { name: 'plan_limit', kind: 'query', description: '查询当前计划剩余额度', requireConfirm: false },
        { name: 'restart', kind: 'exec', description: '重启服务', requireConfirm: true },
      ],
    }
    installFetch(route(versionsV4, () => jsonResponse(catalog)))
    const { getActions } = await loadEndpoints()
    // C4 合法 fixture（Global Constraints 实测形状）→ ActionCatalog 闭合投影
    await expect(getActions()).resolves.toEqual(catalog)
    expect(calls[0].method).toBe('GET')
    expect(pathOf(calls[0].url)).toBe('/slimapi/actions')
    const q = queryOf(calls[0].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('directory')).toBeNull()
    const h = calls[0].headers
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
    expect(headerGet(h, 'x-client-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'content-type')).toBeUndefined()
  })

  it('C1 invokeAction：POST /slimapi/actions/a%20b?v=4 body {"confirm":true}；无 directory 参数/头', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ok: true, exit_code: 0, duration_ms: 12 })))
    const { invokeAction } = await loadEndpoints()
    await invokeAction('a b', true)
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/actions/a%20b')
    const q = queryOf(calls[0].url)
    expect(q.get('v')).toBe('4')
    expect(q.get('directory')).toBeNull()
    const h = calls[0].headers
    expect(headerGet(h, 'x-opencode-directory')).toBeUndefined()
    expect(headerGet(h, 'x-client-name')).toBe('oc-webui')
    expect(headerGet(h, 'x-client-version')).toBe(APP_VERSION)
    expect(headerGet(h, 'x-client-id')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(headerGet(h, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ confirm: true })
  })

  it('C2 exec fixture {ok,exit_code,duration_ms}（snake_case wire）→ {kind:"exec",ok,exitCode,durationMs}', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ ok: true, exit_code: 0, duration_ms: 12 })))
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('restart', true)).resolves.toEqual({
      kind: 'exec',
      ok: true,
      exitCode: 0,
      durationMs: 12,
    })
  })

  it('C2 query fixture {markdown,truncated} → {kind:"query",markdown,truncated}', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ markdown: '# x', truncated: false })))
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('plan_limit', false)).resolves.toEqual({
      kind: 'query',
      markdown: '# x',
      truncated: false,
    })
  })

  it('C2 服务端显式 kind="query" 且同时含 ok/markdown → 按 kind 判别为 query（不落 exec）', async () => {
    // 真实服务端形状（actions.py ActionResult）：query 响应同时含 ok/exit_code/duration_ms/markdown。
    // 旧形状判别 exec 优先 → 误判 exec → ActionsMenu 弹窗挂死「查询中…」。
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ kind: 'query', ok: true, exit_code: 0, duration_ms: 87, markdown: '# 结果', truncated: false }),
      ),
    )
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('status', false)).resolves.toEqual({
      kind: 'query',
      markdown: '# 结果',
      truncated: false,
    })
  })

  it('C2 服务端显式 kind="exec" 且残留 markdown:null → 按 kind 判别为 exec', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ kind: 'exec', ok: false, exit_code: 1, duration_ms: 5, markdown: null, truncated: false }),
      ),
    )
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('restart', true)).resolves.toEqual({
      kind: 'exec',
      ok: false,
      exitCode: 1,
      durationMs: 5,
    })
  })

  it('C2 未知形状（无 ok/markdown 判别键）→ ApiError fail-closed', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ foo: 1 })))
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('x', false)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'malformed_response',
    })
  })

  it('C3 409 {code:"action_confirm_required"} → ApiError code 原样保留', async () => {
    installFetch(
      route(versionsV4, () => jsonResponse({ code: 'action_confirm_required' }, { status: 409 })),
    )
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('restart', false)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'action_confirm_required',
      httpStatus: 409,
    })
  })

  it('C3 429 {code:"action_throttled"} → ApiError 且不进 result parser（Response.text spy 零调用）', async () => {
    // readLooseJson 专用 response.text()；apiErrorFromResponse 只读 response.json()
    // （undici 的 json() 内部复用 this.text()——先 mock json 隔离错误取体路径，
    // 使 text 成为 parser 专属探针：非 2xx 若误入 result parser 必调用 text）。
    const res = jsonResponse({ code: 'action_throttled' }, { status: 429 })
    vi.spyOn(res, 'json').mockResolvedValue({ code: 'action_throttled' })
    const textSpy = vi.spyOn(res, 'text')
    installFetch(route(versionsV4, () => res))
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('restart', true)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'action_throttled',
      httpStatus: 429,
    })
    expect(textSpy).not.toHaveBeenCalled()
  })

  it('C3 503 {code:"action_unavailable"} → ApiError 且不进 result parser（Response.text spy 零调用）', async () => {
    const res = jsonResponse({ code: 'action_unavailable' }, { status: 503 })
    vi.spyOn(res, 'json').mockResolvedValue({ code: 'action_unavailable' })
    const textSpy = vi.spyOn(res, 'text')
    installFetch(route(versionsV4, () => res))
    const { invokeAction } = await loadEndpoints()
    await expect(invokeAction('restart', true)).rejects.toMatchObject({
      name: 'ApiError',
      code: 'action_unavailable',
      httpStatus: 503,
    })
    expect(textSpy).not.toHaveBeenCalled()
  })

  it('C4 malformed：actions 非数组 → ApiError fail-closed', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ enabled: true, actions: {} })))
    const { getActions } = await loadEndpoints()
    await expect(getActions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('C4 malformed：actions[] 项缺 name → ApiError fail-closed', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({ enabled: true, actions: [{ kind: 'exec', description: 'd', requireConfirm: true }] }),
      ),
    )
    const { getActions } = await loadEndpoints()
    await expect(getActions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('C4 malformed：kind 非法 "foo" → ApiError fail-closed', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({
          enabled: true,
          actions: [{ name: 'x', kind: 'foo', description: 'd', requireConfirm: false }],
        }),
      ),
    )
    const { getActions } = await loadEndpoints()
    await expect(getActions()).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('C4 getActions 响应体非 JSON → malformed_response ApiError', async () => {
    installFetch(route(versionsV4, () => new Response('not json', { status: 200 })))
    const { getActions } = await loadEndpoints()
    await expect(getActions()).rejects.toMatchObject({
      name: 'ApiError',
      code: 'malformed_response',
    })
  })
})

describe('T6 fork/revert（modePost 模式：§10.b 收编路由 + ?v=4&directory=）', () => {
  it('C1 forkSession：POST /slimapi/session/s1/fork?v=4&directory=%2Ftmp body {"messageID":"m1"}；skeleton 解析返回', async () => {
    const skeleton = { id: 'ses_fork', directory: '/tmp', title: 'fork of s1' }
    installFetch(route(versionsV4, () => jsonResponse(skeleton)))
    const { forkSession } = await loadEndpoints()
    await expect(forkSession('s1', 'm1', '/tmp')).resolves.toEqual(skeleton)
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/s1/fork')
    expect(calls[0].url).toContain('v=4')
    expect(calls[0].url).toContain('directory=%2Ftmp')
    expect(headerGet(calls[0].headers, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ messageID: 'm1' })
  })

  it('C1 revertSession：POST /slimapi/session/s1/revert?v=4&directory=%2Ftmp body {"messageID":"m1"}；响应宽松透传', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ reverted: true, messageID: 'm1' })))
    const { revertSession } = await loadEndpoints()
    await expect(revertSession('s1', 'm1', '/tmp')).resolves.toEqual({ reverted: true, messageID: 'm1' })
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/session/s1/revert')
    expect(calls[0].url).toContain('v=4')
    expect(calls[0].url).toContain('directory=%2Ftmp')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ messageID: 'm1' })
  })

  it('fork 响应畸形 skeleton（缺 directory）→ malformed_response（过既有 session skeleton parser）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ id: 'ses_fork' })))
    const { forkSession } = await loadEndpoints()
    await expect(forkSession('s1', 'm1', '/tmp')).rejects.toMatchObject({ code: 'malformed_response' })
  })

  it('fork/revert：空目录 → TypeError（modeWrite §6.1 空目录守卫复用，actions 通道对比）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ id: 'x', directory: '/tmp' })))
    const { forkSession, revertSession } = await loadEndpoints()
    await expect(forkSession('s1', 'm1', '')).rejects.toThrow(TypeError)
    await expect(revertSession('s1', 'm1', '')).rejects.toThrow(TypeError)
  })
})

describe('T6-C5 sessions parentID 透传回归（protocol.ts:357 字段既有，只加用例）', () => {
  it('getSessions items[] 元素带 parentID → 原样保留透传', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({
          items: [{ id: 's_child', directory: '/w', parentID: 's_parent' }],
          nextCursor: null,
          complete: true,
        }),
      ),
    )
    const { getSessions } = await loadEndpoints()
    const page = await getSessions({})
    expect(page.items[0]).toMatchObject({ id: 's_child', parentID: 's_parent' })
  })
})

/* ---------------- §18 批量会话详情 postSessionDetails（v4-only 全局路由） ---------------- */

describe('postSessionDetails（v4-contract §18；全局路由无 directory）', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('正常批：POST /slimapi/sessions/details?v=4，body {"sids"}；sessions/missing 透传（missing 非空 + tokenColumns 同规归一）', async () => {
    installFetch(
      route(versionsV4, () =>
        jsonResponse({
          sessions: [
            { id: 's1', directory: '/w' },
            { id: 's2', directory: '/w', tokens_input: 12 },
          ],
          missing: ['s_gone'],
        }),
      ),
    )
    const { postSessionDetails } = await loadEndpoints()
    const result = await postSessionDetails(['s1', 's2', 's_gone'])
    expect(result).toEqual({
      sessions: [
        { id: 's1', directory: '/w' },
        { id: 's2', directory: '/w', tokens_input: 12, tokenColumns: { input: 12 } },
      ],
      missing: ['s_gone'],
    })
    expect(calls.length).toBe(1)
    expect(calls[0].method).toBe('POST')
    expect(pathOf(calls[0].url)).toBe('/slimapi/sessions/details')
    expect(queryOf(calls[0].url).get('v')).toBe('4')
    expect(queryOf(calls[0].url).get('directory')).toBeNull()
    expect(headerGet(calls[0].headers, 'content-type')).toBe('application/json')
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ sids: ['s1', 's2', 's_gone'] })
  })

  it('sids 去重后打网：重复 sid 合并；去重后恰 50（原始 51 含重复）→ 放行', async () => {
    const sids50 = Array.from({ length: 50 }, (_, i) => `s${i}`)
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        // 分区校验（rev-sgpt Major 1）要求响应恰好覆盖请求集合——以 missing 全集回显
        return jsonResponse(
          n === 1 ? { sessions: [], missing: ['s1', 's2'] } : { sessions: [], missing: sids50 },
        )
      }),
    )
    const { postSessionDetails } = await loadEndpoints()
    await postSessionDetails(['s1', 's1', 's2'])
    expect(JSON.parse(calls[0].body ?? '')).toEqual({ sids: ['s1', 's2'] })
    await postSessionDetails([...sids50, 's0'])
    expect(JSON.parse(calls[1].body ?? '')).toEqual({ sids: sids50 })
    expect(calls.length).toBe(2)
  })

  it('>50 拒绝：去重后 51 个 → 本地 ApiError too_many_sids（不打网）', async () => {
    installFetch(route(versionsV4, () => jsonResponse({ sessions: [], missing: [] })))
    const { postSessionDetails } = await loadEndpoints()
    const sids = Array.from({ length: 51 }, (_, i) => `s${i}`)
    await expect(postSessionDetails(sids)).rejects.toMatchObject({
      code: 'too_many_sids',
      httpStatus: 0,
    })
    expect(calls.length).toBe(0)
  })

  it('503 transform_busy 首次失败 → 按 Retry-After=2 重试成功（fake timers 推进）', async () => {
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse(
              { code: 'transform_busy', retry_after: 2 },
              { status: 503, headers: { 'retry-after': '2' } },
            )
          : jsonResponse({ sessions: [{ id: 's1', directory: '/w' }], missing: [] })
      }),
    )
    vi.useFakeTimers()
    const { postSessionDetails } = await loadEndpoints()
    const pending = postSessionDetails(['s1'])
    await vi.advanceTimersByTimeAsync(1999)
    expect(calls.length).toBe(1) // 退避未到，未重试
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toEqual({
      sessions: [{ id: 's1', directory: '/w' }],
      missing: [],
    })
    expect(calls.length).toBe(2)
  })

  it('503 transform_busy 无 Retry-After 头/字段 → 缺省 2s 退避（§18 Retry-After: 2 兜底）', async () => {
    let n = 0
    installFetch(
      route(versionsV4, () => {
        n += 1
        return n === 1
          ? jsonResponse({ code: 'transform_busy' }, { status: 503 })
          : jsonResponse({ sessions: [], missing: ['s1'] })
      }),
    )
    vi.useFakeTimers()
    const { postSessionDetails } = await loadEndpoints()
    const pending = postSessionDetails(['s1'])
    await vi.advanceTimersByTimeAsync(2000)
    await expect(pending).resolves.toEqual({ sessions: [], missing: ['s1'] })
    expect(calls.length).toBe(2)
  })

  it('重试耗尽（maxRetries=2 → 共 3 次请求，2s→4s 指数退避）→ 抛最后一个 transform_busy', async () => {
    installFetch(
      route(
        versionsV4,
        () =>
          jsonResponse(
            { code: 'transform_busy', retry_after: 2 },
            { status: 503, headers: { 'retry-after': '2' } },
          ),
      ),
    )
    vi.useFakeTimers()
    const { postSessionDetails } = await loadEndpoints()
    const pending = expect(postSessionDetails(['s1'])).rejects.toMatchObject({
      code: 'transform_busy',
      httpStatus: 503,
      retryAfterSeconds: 2,
    })
    await vi.advanceTimersByTimeAsync(2000)
    expect(calls.length).toBe(2) // 第一次退避（2s）结束 → 第 2 次请求
    await vi.advanceTimersByTimeAsync(3999)
    expect(calls.length).toBe(2) // 第二次退避（4s）差 1ms → 第 3 次未发
    await vi.advanceTimersByTimeAsync(1)
    expect(calls.length).toBe(3)
    await pending
  })

  it('503 auxiliary_unavailable（Retry-After: 30，dbaux 不可用）不属重试范围 → 直接抛，单次请求', async () => {
    installFetch(
      route(
        versionsV4,
        () =>
          jsonResponse(
            { code: 'auxiliary_unavailable' },
            { status: 503, headers: { 'retry-after': '30' } },
          ),
      ),
    )
    const { postSessionDetails } = await loadEndpoints()
    await expect(postSessionDetails(['s1'])).rejects.toMatchObject({
      code: 'auxiliary_unavailable',
      httpStatus: 503,
      retryAfterSeconds: 30,
    })
    expect(calls.length).toBe(1)
  })

  it.each([
    ['sessions 缺失', { missing: [] }],
    ['sessions 非数组', { sessions: {}, missing: [] }],
    ['missing 缺失', { sessions: [] }],
    ['missing 非 string[]（含数字）', { sessions: [], missing: ['a', 1] }],
    ['条目无 id', { sessions: [{ directory: '/w' }], missing: [] }],
    ['条目缺 directory', { sessions: [{ id: 's1' }], missing: [] }],
  ])('fail-closed：%s → malformed_response（单次请求不重试）', async (_name, body) => {
    installFetch(route(versionsV4, () => jsonResponse(body)))
    const { postSessionDetails } = await loadEndpoints()
    await expect(postSessionDetails(['s1'])).rejects.toMatchObject({
      code: 'malformed_response',
    })
    expect(calls.length).toBe(1)
  })

  // rev-sgpt Major 1：严格分区校验——sessions/missing 须恰好分割请求集合
  it.each<[string, string[], Record<string, unknown>]>([
    ['遗漏请求 sid（全空响应）', ['s1'], { sessions: [], missing: [] }],
    [
      '遗漏请求 sid（部分覆盖）',
      ['s1', 's2'],
      { sessions: [{ id: 's1', directory: '/w' }], missing: [] },
    ],
    [
      'sessions 越界（含未请求 sid）',
      ['s1'],
      { sessions: [{ id: 's2', directory: '/w' }], missing: [] },
    ],
    ['missing 越界（含未请求 sid）', ['s1'], { sessions: [], missing: ['s2'] }],
    [
      '同 sid 双现（sessions∩missing）',
      ['s1'],
      { sessions: [{ id: 's1', directory: '/w' }], missing: ['s1'] },
    ],
    [
      'sessions 内重复 sid',
      ['s1'],
      { sessions: [{ id: 's1', directory: '/w' }, { id: 's1', directory: '/w' }], missing: [] },
    ],
    [
      '顶层 degraded:true（§18 无此字段）',
      ['s1'],
      { sessions: [{ id: 's1', directory: '/w' }], missing: [], degraded: true },
    ],
  ])('分区校验 fail-closed：%s → malformed_response（单次请求不重试）', async (_name, sids, body) => {
    installFetch(route(versionsV4, () => jsonResponse(body)))
    const { postSessionDetails } = await loadEndpoints()
    await expect(postSessionDetails(sids)).rejects.toMatchObject({
      code: 'malformed_response',
    })
    expect(calls.length).toBe(1)
  })

  it('恰一分区：requested 全覆盖、无多余、互斥 → 正常返回；顶层 degraded:false 容忍，条目级 degraded 透传', async () => {
    installFetch(
      route(
        versionsV4,
        () =>
          jsonResponse({
            sessions: [
              { id: 's1', directory: '/w' },
              { id: 's3', directory: '/w', degraded: true },
            ],
            missing: ['s2'],
            degraded: false,
          }),
      ),
    )
    const { postSessionDetails } = await loadEndpoints()
    await expect(postSessionDetails(['s1', 's2', 's3'])).resolves.toEqual({
      sessions: [
        { id: 's1', directory: '/w' },
        { id: 's3', directory: '/w', degraded: true },
      ],
      missing: ['s2'],
    })
    expect(calls.length).toBe(1)
  })
})

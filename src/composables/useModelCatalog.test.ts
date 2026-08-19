import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { getProviders } from '../api/endpoints'
import { ApiError } from '../api/client'
import type { ProviderEntry } from '../api/protocol'
import { useModelCatalog } from './useModelCatalog'

vi.mock('../api/endpoints', () => ({
  getProviders: vi.fn(),
}))

const PROVIDERS: ProviderEntry[] = [
  { id: 'empty', name: '空 Provider', models: [] },
  {
    id: 'openai',
    name: 'OpenAI',
    models: [{ id: 'gpt-5', name: 'GPT-5', limit: { context: 200_000 } }],
  },
]

beforeEach(() => {
  vi.mocked(getProviders).mockReset().mockResolvedValue(PROVIDERS)
})

describe('useModelCatalog', () => {
  it('按需加载：创建时不请求；refresh 后过滤 models 为空的 provider', async () => {
    const catalog = useModelCatalog(ref('/work'))
    expect(getProviders).not.toHaveBeenCalled()

    await catalog.refresh()

    expect(getProviders).toHaveBeenCalledWith('/work')
    expect(catalog.providers.value).toStrictEqual([PROVIDERS[1]])
    expect(catalog.loading.value).toBe(false)
    expect(catalog.error.value).toBeNull()
  })

  it('失败可重试：错误落地，下一次 refresh 成功后清除', async () => {
    vi.mocked(getProviders)
      .mockRejectedValueOnce(new Error('provider 503'))
      .mockResolvedValueOnce(PROVIDERS)
    const catalog = useModelCatalog(ref('/work'))

    await catalog.refresh()
    expect(catalog.error.value).toBe('provider 503')
    expect(catalog.providers.value).toEqual([])

    await catalog.refresh()
    expect(catalog.error.value).toBeNull()
    expect(catalog.providers.value).toStrictEqual([PROVIDERS[1]])
  })

  it('首次加载后目录切换自动重拉，并立即清空旧目录模型', async () => {
    let resolveNext!: (value: ProviderEntry[]) => void
    const directory = ref('/work')
    const catalog = useModelCatalog(directory)
    await catalog.refresh()

    vi.mocked(getProviders).mockImplementationOnce(
      () => new Promise((resolve) => { resolveNext = resolve }),
    )
    directory.value = '/repo2'
    await nextTick()

    expect(getProviders).toHaveBeenLastCalledWith('/repo2')
    expect(catalog.providers.value).toEqual([])
    expect(catalog.loading.value).toBe(true)
    resolveNext([{ id: 'anthropic', name: 'Anthropic', models: [
      { id: 'claude', name: 'Claude', limit: { context: 100_000 } },
    ] }])
    await vi.waitFor(() => expect(catalog.loading.value).toBe(false))
    expect(catalog.providers.value[0]?.id).toBe('anthropic')
  })
})

/* ------------------------------------------------------------------------- *
 * T3（v4-adoption R3）：错误链经 errorCopy() 转文案（端到端：ApiError → UI 文案）。
 * ------------------------------------------------------------------------- */
describe('useModelCatalog T3 错误链', () => {
  it.each([
    { httpStatus: 405, code: 'method_not_applicable', copy: '该方法在 v4 视图不适用' },
    { httpStatus: 502, code: 'provider_upstream_malformed', copy: '上游服务返回数据异常' },
    { httpStatus: 413, code: 'provider_projection_limit', copy: '响应超出安全投影上限' },
  ])('$code → $copy', async ({ httpStatus, code, copy }) => {
    vi.mocked(getProviders)
      .mockReset()
      .mockRejectedValueOnce(new ApiError({ code, message: `${code} (HTTP ${httpStatus})`, httpStatus }))
    const catalog = useModelCatalog(ref('/work'))
    await catalog.refresh()
    expect(catalog.error.value).toBe(copy)
  })
})

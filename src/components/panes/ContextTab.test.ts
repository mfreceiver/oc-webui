import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ContextTab from './ContextTab.vue'
import type { SessionSkeleton } from '../../api/protocol'
import type { MessageTokenUsage } from '../chat/ChatMessageList.vue'
import { getProviders, getSessionSkeleton } from '../../api/endpoints'

vi.mock('../../api/endpoints', () => ({
  getSessionSkeleton: vi.fn(),
  getProviders: vi.fn(),
}))

const baseSession = {
  id: 'sess-abcdef123456',
  directory: '/work',
  agent: 'build',
  model: 'fallback-model',
  modelID: 'gpt-5',
} satisfies SessionSkeleton

beforeEach(() => {
  // T3：tokens 权威化默认基线——单查缺省解析为无 tokens 的骨架；catalog 缺省无模型。
  vi.mocked(getSessionSkeleton).mockReset().mockResolvedValue({ ...baseSession })
  vi.mocked(getProviders).mockReset().mockResolvedValue([])
})

describe('ContextTab：会话信息与当前加载窗口用量', () => {
  it('显示共享的上下文用量，并保留完整会话 ID', () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: baseSession,
        contextUsage: { tokens: { total: 32_000, input: 20_000, output: 8_000 }, limit: 128_000 },
      },
    })

    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('sess-abc')
    expect(wrapper.get('[data-testid="context-session-id"]').text()).toBe('sess-abcdef123456')
    expect(wrapper.get('[data-testid="context-session-agent"]').text()).toBe('build')
    expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    expect(wrapper.get('[data-testid="context-usage-text"]').text()).toContain('32,000 / 128,000')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-conn-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-linked-card"]').exists()).toBe(false)
  })

  it('窗口内无样本或查不到 limit 时上下文长度显示破折号，不做局部累计', async () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: { ...baseSession, title: '命名会话' },
        contextUsage: null,
      },
    })
    expect(wrapper.get('[data-testid="context-session-name"]').text()).toBe('命名会话')
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')

    await wrapper.setProps({ contextUsage: null })
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('—')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
  })

  describe('sessionModel 窄化', () => {
    it('modelID 优先于 model（字符串形态）', () => {
      const wrapper = mount(ContextTab, {
        props: { session: baseSession },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    })

    it('model 为对象形态时显示 id', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: {
            ...baseSession,
            modelID: undefined,
            model: { id: 'glm-5.3', providerID: 'zhipuai-coding-plan', variant: 'default' } as any,
          } as any,
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('glm-5.3')
    })

    it('model 为对象形态且无 id 时 fallback 到 modelID', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: {
            ...baseSession,
            model: { providerID: 'zhipuai-coding-plan' } as any,
          } as any,
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('gpt-5')
    })

    it('model/modelID 均缺失时显示破折号', () => {
      const wrapper = mount(ContextTab, {
        props: {
          session: { ...baseSession, model: undefined, modelID: undefined },
        },
      })
      expect(wrapper.get('[data-testid="context-session-model"]').text()).toBe('—')
    })
  })
})


/* ------------------------------------------------------------------------- *
 * T3（v4-adoption Task 3 / B3）：tokens 权威化——五列和=权威总量；
 * 不完整/partial/page degraded → getSessionSkeleton 单查 canonical 五列；
 * 单查失败或不完整 → 已知值求和 + 「数据不完整」标记。null=显式归零。
 * ------------------------------------------------------------------------- */
describe('ContextTab T3 tokens 权威化', () => {
  function mountTokens(session: SessionSkeleton | null, sessionPageDegraded = false) {
    return mount(ContextTab, { props: { session, sessionPageDegraded } })
  }
  const totalOf = (w: ReturnType<typeof mountTokens>) =>
    w.get('[data-testid="context-token-total"]').text()

  it('全零：五列全 0 → 权威总量 0，不单查，无不完整标记', async () => {
    const w = mountTokens({
      ...baseSession,
      tokenColumns: { input: 0, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
    })
    await flushPromises()
    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(totalOf(w)).toBe('0')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })

  it('含 null（平铺列形态）：null=显式归零，仍权威不单查', async () => {
    const w = mountTokens({
      ...baseSession,
      tokens_input: 1000,
      tokens_output: null,
      tokens_reasoning: 500,
      tokens_cache_read: 0,
      tokens_cache_write: 250,
    })
    await flushPromises()
    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(totalOf(w)).toBe('1,750')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })

  it('字段缺失 → 单查 v4 single projection（canonical 五列）补全，无标记', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce({
      ...baseSession,
      tokens_input: 10,
      tokens_output: 20,
      tokens_reasoning: 30,
      tokens_cache_read: 40,
      tokens_cache_write: 50,
    })
    const w = mountTokens({ ...baseSession, tokenColumns: { input: 1, output: 2 } })
    await flushPromises()
    await flushPromises()
    expect(getSessionSkeleton).toHaveBeenCalledWith('sess-abcdef123456', { directory: '/work' })
    expect(totalOf(w)).toBe('150')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })

  it('非有限列值视为缺失 → 单查 canonical 补全', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce({
      ...baseSession,
      tokens_input: 100,
      tokens_output: 100,
      tokens_reasoning: 100,
      tokens_cache_read: 100,
      tokens_cache_write: 100,
    })
    const w = mountTokens({
      ...baseSession,
      tokenColumns: {
        input: Number.POSITIVE_INFINITY,
        output: 2,
        reasoning: 3,
        cache_read: 4,
        cache_write: 5,
      },
    })
    await flushPromises()
    await flushPromises()
    expect(getSessionSkeleton).toHaveBeenCalled()
    expect(totalOf(w)).toBe('500')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })

  it('partial skeleton 且单查也不完整：已知值求和 + 「数据不完整」标记', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce({
      ...baseSession,
      tokens_input: 1000,
    })
    const w = mountTokens({
      ...baseSession,
      partial: true,
      tokenColumns: { input: 100, output: 200 },
    })
    await flushPromises()
    await flushPromises()
    // 并集：input 以单查为准（1000）+ output 200 → 1,200；三列缺 → 标记。
    expect(totalOf(w)).toContain('1,200')
    expect(totalOf(w)).toContain('数据不完整')
  })

  it('sessionPageDegraded：列表列完整也不信任 → 单查 canonical 覆盖', async () => {
    vi.mocked(getSessionSkeleton).mockResolvedValueOnce({
      ...baseSession,
      tokens_input: 10,
      tokens_output: 20,
      tokens_reasoning: 30,
      tokens_cache_read: 40,
      tokens_cache_write: 50,
    })
    const w = mountTokens(
      {
        ...baseSession,
        tokenColumns: { input: 1, output: 1, reasoning: 1, cache_read: 1, cache_write: 1 },
      },
      true,
    )
    await flushPromises()
    await flushPromises()
    expect(getSessionSkeleton).toHaveBeenCalledTimes(1)
    expect(totalOf(w)).toBe('150')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })

  it('单查失败：退回 skeleton 已知值求和 + 标记', async () => {
    vi.mocked(getSessionSkeleton).mockRejectedValueOnce(new Error('network down'))
    const w = mountTokens({ ...baseSession, tokenColumns: { input: 100, output: 200 } })
    await flushPromises()
    await flushPromises()
    expect(totalOf(w)).toContain('300')
    expect(totalOf(w)).toContain('数据不完整')
  })

  it('模型 limit 经 useModelCatalog 已知：显示 X / Y（Z%）；无 limit 只显 token 数', async () => {
    vi.mocked(getProviders).mockResolvedValueOnce([
      {
        id: 'openai',
        name: 'OpenAI',
        models: [{ id: 'gpt-5', name: 'GPT-5', limit: { context: 200_000 } }],
      },
    ])
    const w = mountTokens({
      ...baseSession,
      tokenColumns: { input: 20_000, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
    })
    await flushPromises()
    await flushPromises()
    expect(totalOf(w)).toBe('20,000 / 200,000（10%）')
  })

  it('热修回归：session.model 对象形态 + v4 catalog 条目无 limit → 模型名照常解析、总量只显 token 数（不崩溃）', async () => {
    // live（sidecar 4.2.0）：session.model 为对象 {id, providerID}；providers 投影
    // models[] 元素无 limit 字段——modelLimit 查找命中但 limit 缺省 → null 降级。
    vi.mocked(getProviders).mockResolvedValueOnce([
      {
        id: 'zhipuai-coding-plan',
        name: '智谱',
        models: [{ id: 'glm-5.3', name: 'GLM 5.3' }],
      },
    ])
    const w = mountTokens({
      ...baseSession,
      modelID: undefined,
      model: { id: 'glm-5.3', providerID: 'zhipuai-coding-plan' } as unknown as SessionSkeleton['model'],
      tokenColumns: { input: 20_000, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
    })
    await flushPromises()
    await flushPromises()
    expect(w.get('[data-testid="context-session-model"]').text()).toBe('glm-5.3')
    expect(totalOf(w)).toBe('20,000') // 无 limit → 只显 token 数
  })

  it('session=null：tokens 行显示破折号，不单查', async () => {
    const w = mountTokens(null)
    await flushPromises()
    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(totalOf(w)).toBe('—')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })
})

describe('「最近请求」token 分解区（lastRequestTokens prop）', () => {
  interface SampleShape {
    tokens: MessageTokenUsage
    model: string | null
    providerID: string | null
  }

  function sampleOf(
    tokens: MessageTokenUsage,
    model: string | null = 'gpt-5',
    providerID: string | null = 'openai',
  ): SampleShape {
    return { tokens, model, providerID }
  }

  function mountRequest(sample: SampleShape | null) {
    return mount(ContextTab, { props: { session: baseSession, lastRequestTokens: sample } })
  }

  const fullTokens: MessageTokenUsage = {
    total: 31_500,
    input: 20_000,
    output: 8_000,
    reasoning: 2_000,
    cache: { read: 1_500, write: 500 },
  }

  const labelsOf = (wrapper: ReturnType<typeof mountRequest>) =>
    wrapper
      .get('[data-testid="context-request-card"]')
      .findAll('.context-kv-grid > span')
      .map((label) => label.text())

  it('全字段样本：六行 kv 全渲染、中文 label 顺序固定、值千分位格式化、模型名标注', async () => {
    const w = mountRequest(sampleOf(fullTokens))
    await flushPromises()
    expect(labelsOf(w)).toEqual(['输入', '缓存读', '缓存写', '推理', '输出', '合计'])
    expect(w.get('[data-testid="context-request-input"]').text()).toBe('20,000')
    expect(w.get('[data-testid="context-request-cache-read"]').text()).toBe('1,500')
    expect(w.get('[data-testid="context-request-cache-write"]').text()).toBe('500')
    expect(w.get('[data-testid="context-request-reasoning"]').text()).toBe('2,000')
    expect(w.get('[data-testid="context-request-output"]').text()).toBe('8,000')
    expect(w.get('[data-testid="context-request-total"]').text()).toBe('31,500')
    expect(w.get('[data-testid="context-request-model"]').text()).toBe('gpt-5')
  })

  it('0 值行隐藏：reasoning=0 且 cache.write=0 → 对应行不渲染，其余行保留', async () => {
    const w = mountRequest(
      sampleOf({ ...fullTokens, reasoning: 0, cache: { read: 1_500, write: 0 } }),
    )
    await flushPromises()
    expect(w.find('[data-testid="context-request-reasoning"]').exists()).toBe(false)
    expect(w.find('[data-testid="context-request-cache-write"]').exists()).toBe(false)
    expect(labelsOf(w)).toEqual(['输入', '缓存读', '输出', '合计'])
    expect(w.get('[data-testid="context-request-cache-read"]').text()).toBe('1,500')
  })

  it('cacheWrite=0 隐藏但 cacheRead>0 显示（缓存维度不对称展示）', async () => {
    const w = mountRequest(
      sampleOf({ ...fullTokens, cache: { read: 9_999, write: 0 } }),
    )
    await flushPromises()
    expect(w.find('[data-testid="context-request-cache-write"]').exists()).toBe(false)
    expect(w.get('[data-testid="context-request-cache-read"]').text()).toBe('9,999')
  })

  it('恒显行：input/output 缺省 → 输入与合计仍渲染并显示 —（其余缺省行隐藏）', async () => {
    const w = mountRequest(sampleOf({ total: 5_000 }, null, null))
    await flushPromises()
    expect(labelsOf(w)).toEqual(['输入', '合计'])
    expect(w.get('[data-testid="context-request-input"]').text()).toBe('—')
    expect(w.get('[data-testid="context-request-total"]').text()).toBe('5,000')
    expect(w.find('[data-testid="context-request-output"]').exists()).toBe(false)
    expect(w.find('[data-testid="context-request-model"]').exists()).toBe(false)
  })

  it('无样本（null / 不传 prop）：显示「暂无请求数据」占位，不渲染分区卡', async () => {
    const w = mountRequest(null)
    await flushPromises()
    expect(w.get('[data-testid="context-request-empty"]').text()).toBe('暂无请求数据')
    expect(w.find('[data-testid="context-request-card"]').exists()).toBe(false)

    const w2 = mount(ContextTab, { props: { session: baseSession } })
    await flushPromises()
    expect(w2.get('[data-testid="context-request-empty"]').text()).toBe('暂无请求数据')
  })

  it('样本更新：setProps 换新样本后各行值替换（旧样本不再显示）', async () => {
    const w = mountRequest(sampleOf(fullTokens))
    await flushPromises()
    expect(w.get('[data-testid="context-request-total"]').text()).toBe('31,500')

    await w.setProps({
      lastRequestTokens: sampleOf(
        { total: 1_000, input: 600, output: 400, cache: undefined },
        'glm-5.3',
        'zhipuai-coding-plan',
      ),
    })
    expect(w.get('[data-testid="context-request-input"]').text()).toBe('600')
    expect(w.get('[data-testid="context-request-output"]').text()).toBe('400')
    expect(w.get('[data-testid="context-request-total"]').text()).toBe('1,000')
    expect(w.find('[data-testid="context-request-cache-read"]').exists()).toBe(false)
    expect(w.get('[data-testid="context-request-model"]').text()).toBe('glm-5.3')
  })
})

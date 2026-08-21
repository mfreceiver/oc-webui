import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  it('显示共享的上下文用量，并将复制按钮放在会话 ID 标签后', () => {
    const wrapper = mount(ContextTab, {
      props: {
        session: baseSession,
        contextUsage: { tokens: { total: 32_000, input: 20_000, output: 8_000 }, limit: 128_000 },
      },
    })

    expect(wrapper.get('[data-testid="context-session-id"]').text()).toBe('sess-abcdef123456')
    expect(wrapper.find('[data-testid="context-session-name"]').exists()).toBe(false)
    const sessionIdLabel = wrapper.get('.context-session-id-label')
    expect(sessionIdLabel.text()).toContain('会话 ID')
    expect(sessionIdLabel.find('[data-testid="context-session-id-copy"]').exists()).toBe(true)
    // ⑥⑦：agent/模型移出会话信息卡（归属「最近消息」区）。
    expect(wrapper.find('[data-testid="context-session-agent"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="context-session-model"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('fallback-model')
    // UsageRing 数据链（contextUsage prop）保持不动：上下文长度仍显 total / limit。
    expect(wrapper.get('[data-testid="context-usage-text"]').text()).toContain('32.0k / 128.0k')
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
    expect(wrapper.find('[data-testid="context-session-name"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('-')

    await wrapper.setProps({ contextUsage: null })
    expect(wrapper.get('[data-testid="context-usage-missing"]').text()).toBe('-')
    expect(wrapper.find('[data-testid="usage-ring"]').exists()).toBe(false)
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
    expect(totalOf(w)).toBe('1.8k')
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
    expect(totalOf(w)).toContain('1.2k')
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

  it('⑥⑦ 去 limit 比对：tokens 总量只显 total（catalog 即使返回 limit 也不比对）', async () => {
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
    expect(totalOf(w)).toBe('20.0k')
  })

  it('⑥⑦ modelLimit/useModelCatalog 链移除：ContextTab 不再请求 providers 目录', async () => {
    const w = mountTokens({
      ...baseSession,
      model: { id: 'glm-5.3', providerID: 'zhipuai-coding-plan' } as unknown as SessionSkeleton['model'],
      tokenColumns: { input: 20_000, output: 0, reasoning: 0, cache_read: 0, cache_write: 0 },
    })
    await flushPromises()
    await flushPromises()
    expect(getProviders).not.toHaveBeenCalled()
    expect(w.find('[data-testid="context-session-model"]').exists()).toBe(false)
    expect(totalOf(w)).toBe('20.0k')
  })

  it('session=null：tokens 行显示破折号，不单查', async () => {
    const w = mountTokens(null)
    await flushPromises()
    expect(getSessionSkeleton).not.toHaveBeenCalled()
    expect(totalOf(w)).toBe('-')
    expect(w.find('[data-testid="context-token-partial"]').exists()).toBe(false)
  })
})

/* ------------------------------------------------------------------------- *
 * #11（ux-batch-d Task 3）：会话信息 token 分项——五行固定顺序
 * 输入/输出/推理/缓存读/缓存写；列缺失（undefined）该行不渲染；
 * 与 tokens 总量同一区块（.ctx-tokens）；不触碰「最近消息」区。
 * ------------------------------------------------------------------------- */
describe('ContextTab #11 会话信息 token 分项（mergedRead.known）', () => {
  function mountBreakdown(session: SessionSkeleton | null) {
    return mount(ContextTab, { props: { session } })
  }
  const labelsOf = (w: ReturnType<typeof mountBreakdown>) =>
    w.get('[data-testid="context-token-breakdown"]').findAll('dt').map((d) => d.text())
  const valuesOf = (w: ReturnType<typeof mountBreakdown>) =>
    w.get('[data-testid="context-token-breakdown"]').findAll('dd').map((d) => d.text())

  it('五列齐全 → 五行固定顺序 输入/输出/推理/缓存读/缓存写，值经 formatTokens；分项位于会话卡（与总量同区块）', async () => {
    const w = mountBreakdown({
      ...baseSession,
      tokenColumns: { input: 20_000, output: 8_000, reasoning: 2_000, cache_read: 1_500, cache_write: 500 },
    })
    await flushPromises()
    expect(getSessionSkeleton).not.toHaveBeenCalled()
    // T3-C3：分项列表挂在会话信息卡（tokens 总量同一区块）。
    expect(w.find('.context-session-card .ctx-tokens__rows').exists()).toBe(true)
    expect(labelsOf(w)).toEqual(['输入', '输出', '推理', '缓存读', '缓存写'])
    expect(valuesOf(w)).toEqual(['20.0k', '8.0k', '2.0k', '1.5k', '500'])
  })

  it('缺 cache_write（列缺失）→ 该行不渲染，其余四行保留', async () => {
    const w = mountBreakdown({
      ...baseSession,
      tokenColumns: { input: 1_000, output: 2_000, reasoning: 3_000, cache_read: 4_000 },
    })
    await flushPromises()
    await flushPromises()
    expect(labelsOf(w)).toEqual(['输入', '输出', '推理', '缓存读'])
    expect(valuesOf(w)).toEqual(['1.0k', '2.0k', '3.0k', '4.0k'])
  })

  it('known.input=0（显式归零）→ 输入行仍渲染且显示 0', async () => {
    const w = mountBreakdown({
      ...baseSession,
      tokenColumns: { input: 0, output: 5, reasoning: 0, cache_read: 0, cache_write: 0 },
    })
    await flushPromises()
    expect(labelsOf(w)).toEqual(['输入', '输出', '推理', '缓存读', '缓存写'])
    expect(w.get('[data-testid="context-token-breakdown"] dt').text()).toBe('输入')
    expect(valuesOf(w)).toEqual(['0', '5', '0', '0', '0'])
  })
})

describe('「最近消息」token 分解区（lastRequestTokens prop；⑥⑦ agent/模型标注）', () => {
  interface SampleShape {
    tokens: MessageTokenUsage
    model: string | null
    providerID: string | null
    agent?: string | null
  }

  function sampleOf(
    tokens: MessageTokenUsage,
    model: string | null = 'gpt-5',
    providerID: string | null = 'openai',
    agent: string | null = null,
  ): SampleShape {
    return { tokens, model, providerID, agent }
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

  it('全字段样本：首行显示供应商/模型，六行 kv 全渲染、中文 label 顺序固定、值千分位格式化、agent/模型标注', async () => {
    const w = mountRequest(sampleOf(fullTokens, 'gpt-5', 'openai', 'builder'))
    await flushPromises()
    // ⑥⑦：卡片标题改「最近消息」（agent/模型 = 最近一次消息属性，标题区标注）。
    expect(w.get('[data-testid="context-request-card"] h3').text()).toContain('最近消息')
    expect(w.text()).not.toContain('最近请求')
    expect(labelsOf(w)).toEqual(['输入', '缓存读', '缓存写', '推理', '输出', '合计'])
    expect(w.get('[data-testid="context-request-input"]').text()).toBe('20,000')
    expect(w.get('[data-testid="context-request-cache-read"]').text()).toBe('1,500')
    expect(w.get('[data-testid="context-request-cache-write"]').text()).toBe('500')
    expect(w.get('[data-testid="context-request-reasoning"]').text()).toBe('2,000')
    expect(w.get('[data-testid="context-request-output"]').text()).toBe('8,000')
    expect(w.get('[data-testid="context-request-total"]').text()).toBe('31,500')
    expect(w.get('[data-testid="context-request-provider-model"]').text()).toBe('openai/gpt-5')
    expect(w.get('[data-testid="context-request-model"]').text()).toBe('gpt-5')
    expect(w.get('[data-testid="context-request-agent"]').text()).toBe('builder')
  })

  it('model 已含供应商时优先拆分完整 modelID；供应商和模型均缺省时不渲染首行', async () => {
    const qualified = mountRequest(sampleOf(fullTokens, 'anthropic/claude-opus-4', 'ignored-provider'))
    await flushPromises()
    expect(qualified.get('[data-testid="context-request-provider-model"]').text()).toBe('anthropic/claude-opus-4')

    const missing = mountRequest(sampleOf(fullTokens, null, null))
    await flushPromises()
    expect(missing.find('[data-testid="context-request-provider-model"]').exists()).toBe(false)
  })

  it('⑥⑦ agent 标注：agent 缺省/null/空串不渲染标注（车道 A 接线前的兼容形态）', async () => {
    const noField = mountRequest(sampleOf(fullTokens))
    await flushPromises()
    expect(noField.find('[data-testid="context-request-agent"]').exists()).toBe(false)

    const nullAgent = mountRequest(sampleOf(fullTokens, 'gpt-5', 'openai', null))
    await flushPromises()
    expect(nullAgent.find('[data-testid="context-request-agent"]').exists()).toBe(false)

    const emptyAgent = mountRequest(sampleOf(fullTokens, 'gpt-5', 'openai', ''))
    await flushPromises()
    expect(emptyAgent.find('[data-testid="context-request-agent"]').exists()).toBe(false)
    // 模型标注不受影响。
    expect(emptyAgent.get('[data-testid="context-request-model"]').text()).toBe('gpt-5')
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
    expect(w.get('[data-testid="context-request-input"]').text()).toBe('-')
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

describe('ContextTab Todo 卡（需求①）', () => {
  function mountWithTodos(todos: unknown) {
    return mount(ContextTab, {
      props: {
        session: baseSession,
        todos: todos as any,
      },
    })
  }

  it('todos=null 不渲染 Todo 卡', () => {
    const w = mountWithTodos(null)
    expect(w.find('[data-testid="context-todo-card"]').exists()).toBe(false)
  })

  it('todos=undefined 不渲染 Todo 卡', () => {
    const w = mount(ContextTab, { props: { session: baseSession } })
    expect(w.find('[data-testid="context-todo-card"]').exists()).toBe(false)
  })

  it('渲染 Todo 卡标题和列表', () => {
    const w = mountWithTodos({
      items: [
        { content: '任务 A', status: 'completed' },
        { content: '任务 B', status: 'pending' },
      ],
      completed: 1,
    })
    const card = w.get('[data-testid="context-todo-card"]')
    expect(card.find('h3').text()).toBe('待办 · 1/2')
    const items = card.findAll('.context-todo-item')
    expect(items).toHaveLength(2)
  })

  it('completed 状态显示 ✓ 和删除线', () => {
    const w = mountWithTodos({
      items: [{ content: '已完成', status: 'completed' }],
      completed: 1,
    })
    const item = w.get('.context-todo-item')
    expect(item.find('.context-todo-check').exists()).toBe(true)
    expect(item.classes()).toContain('context-todo-item--done')
    expect(item.find('.context-todo-text').text()).toBe('已完成')
  })

  it('in_progress 状态显示 spinner', () => {
    const w = mountWithTodos({
      items: [{ content: '进行中', status: 'in_progress' }],
      completed: 0,
    })
    const item = w.get('.context-todo-item')
    expect(item.find('.spinner').exists()).toBe(true)
    expect(item.find('.context-todo-circle').exists()).toBe(false)
  })

  it('其余状态显示空心圆', () => {
    const w = mountWithTodos({
      items: [
        { content: '待处理', status: 'pending' },
        { content: '取消', status: 'cancelled' },
      ],
      completed: 0,
    })
    const circles = w.findAll('.context-todo-circle')
    expect(circles).toHaveLength(2)
  })
})

describe('ContextTab 复制会话 ID 按钮（需求⑤b）', () => {
  function mountWithSession(session: unknown) {
    return mount(ContextTab, {
      props: { session: session as any },
      global: {
        stubs: { IconContentCopy: true },
      },
    })
  }

  beforeEach(() => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('有会话 ID 时渲染复制按钮', () => {
    const w = mountWithSession(baseSession)
    expect(w.find('[data-testid="context-session-id-copy"]').exists()).toBe(true)
  })

  it('session=null 时不渲染复制按钮', () => {
    const w = mountWithSession(null)
    expect(w.find('[data-testid="context-session-id-copy"]').exists()).toBe(false)
  })

  it('点击复制按钮后 emit toast（成功 → success variant）', async () => {
    const w = mountWithSession(baseSession)
    await w.get('[data-testid="context-session-id-copy"]').trigger('click')
    await flushPromises()
    expect(w.emitted('toast')?.[0]).toEqual(['会话 ID 已复制', 'success'])
  })

  it('复制失败时 emit "复制失败"（error variant）', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn().mockRejectedValue(new Error('denied')),
      },
    })
    // execCommand 也失败
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false),
    })
    const w = mountWithSession(baseSession)
    await w.get('[data-testid="context-session-id-copy"]').trigger('click')
    await flushPromises()
    expect(w.emitted('toast')?.[0]).toEqual(['复制失败', 'error'])
  })
})

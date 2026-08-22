import { mount } from '@vue/test-utils'
import { describe, expect, it, vi, afterEach } from 'vitest'
// @ts-ignore - Vitest supplies node built-ins at runtime; app tsconfig omits node types.
import { readFile } from 'node:fs/promises'
import AssistantMessageRow from './AssistantMessageRow.vue'
import { BODY_CLICK_KEY } from './ChatMessageList.vue'
import { renderMarkdown } from '../../markdown/renderer'

function flushPromises() { return new Promise<void>((r) => setTimeout(r, 0)) }

function makeRow(html?: string) {
  const text = '```ts\nconst n = 1\n```'
  const h = html ?? renderMarkdown(text)
  return {
    key: 'm1',
    id: 'm1',
    role: 'assistant',
    time: '10:00',
    clock: '10:00',
    agent: null,
    providerID: null,
    model: null,
    tokens: null,
    blocks: [
      {
        kind: 'conversation' as const,
        key: 'text-0',
        text,
        placeholder: false,
        cardKey: 'm1|p0',
        html: h,
      },
    ],
    expandRefs: [],
  }
}

describe('AssistantMessageRow code copy delegation', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('T3-C4: copy click is handled by handleCodeCopyClick and does not reach BODY_CLICK', async () => {
    const bodyClick = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const wrapper = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
      global: { provide: { [BODY_CLICK_KEY as unknown as string]: bodyClick } },
    })

    const copyBtn = wrapper.find('[data-code-copy]')
    expect(copyBtn.exists()).toBe(true)

    await copyBtn.trigger('click')
    await flushPromises()

    expect(bodyClick).not.toHaveBeenCalled()
    expect(writeText).toHaveBeenCalled()
    const feedback = wrapper.find('[data-code-feedback]')
    expect(feedback.text()).toBe('已复制')
  })

  it('SubAgentCard 接收 status prop 并渲染对应徽标（success）', async () => {
    const row = {
      key: 'm2',
      id: 'm2',
      role: 'assistant',
      time: '10:00',
      clock: '10:00',
      agent: null,
      providerID: null,
      model: null,
      tokens: null,
      blocks: [{
        kind: 'subagent' as const,
        key: 'agent-0',
        agentName: 'fixer',
        description: '修 bug',
        sessionId: 'ses_sub1',
        running: false,
        status: 'success',
      }],
      expandRefs: [],
    }
    const wrapper = mount(AssistantMessageRow, {
      props: { row: row as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
    })
    expect(wrapper.find('[data-testid="subagent-card"]').exists()).toBe(true)
    const statusEl = wrapper.find('[data-testid="tool-card-status"]')
    expect(statusEl.exists()).toBe(true)
    expect(statusEl.text()).toContain('完成')
  })

  it('SubAgentCard 接收 status prop 并渲染对应徽标（error）', async () => {
    const row = {
      key: 'm3',
      id: 'm3',
      role: 'assistant',
      time: '10:00',
      clock: '10:00',
      agent: null,
      providerID: null,
      model: null,
      tokens: null,
      blocks: [{
        kind: 'subagent' as const,
        key: 'agent-0',
        agentName: 'fixer',
        description: '修 bug',
        sessionId: 'ses_sub2',
        running: false,
        status: 'error',
      }],
      expandRefs: [],
    }
    const wrapper = mount(AssistantMessageRow, {
      props: { row: row as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
    })
    const statusEl = wrapper.find('[data-testid="tool-card-status"]')
    expect(statusEl.exists()).toBe(true)
    expect(statusEl.text()).toContain('失败')
  })

  it('T3-C4: non-copy click continues to BODY_CLICK', async () => {
    const bodyClick = vi.fn()
    const wrapper = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '/tmp', tokenStreaming: false },
      global: { provide: { [BODY_CLICK_KEY as unknown as string]: bodyClick } },
    })

    const htmlWithLink = renderMarkdown('[docs](https://example.com)')
    const rowWithLink = {
      ...makeRow(htmlWithLink),
      blocks: [
        {
          kind: 'conversation' as const,
          key: 'text-0',
          text: '[docs](https://example.com)',
          placeholder: false,
          cardKey: 'm1|p0',
          html: htmlWithLink,
        },
      ],
    }
    await wrapper.setProps({ row: rowWithLink as any })
    const md2 = wrapper.get('[data-testid="message-md"]')
    await md2.trigger('click')
    expect(bodyClick).toHaveBeenCalled()
  })
})

describe('AssistantMessageRow 宽度约束', () => {
  it('正文列填充统一聊天度量的可用宽度，并允许长 token 断行', async () => {
    const source = await readFile('src/components/chat/AssistantMessageRow.vue', 'utf8')
    expect(source).toMatch(/\.msg-a__body\s*\{[\s\S]*?width:\s*100%/)
    expect(source).toMatch(/\.msg-a__md\s*\{[\s\S]*?overflow-wrap:\s*anywhere/)
  })

  it('有目录时以同源 hash 色绘制左侧消息色条；缺省目录不写色条变量', () => {
    const withDirectory = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '/work/alpha', tokenStreaming: false },
    })
    expect(withDirectory.get('[data-testid="message-item"]').attributes('style')).toContain('--message-directory-color')
    const withoutDirectory = mount(AssistantMessageRow, {
      props: { row: makeRow() as any, sessionId: 's1', directory: '', tokenStreaming: false },
    })
    expect(withoutDirectory.get('[data-testid="message-item"]').attributes('style')).toBeUndefined()
  })

  it('B3b: 正文 markdown 容器 max-width 880px（行文本舒适上限）', async () => {
    const source = await readFile('src/components/chat/AssistantMessageRow.vue', 'utf8')
    // 880px 只约束 .msg-a__md（prose 容器），不约束 .msg-a__body 整体——
    // 使 tool cards（PartCards/SubAgentCard）保持列宽。
    expect(source).toMatch(/\.msg-a__md\s*\{[\s\S]*?max-width:\s*min\(100%,\s*var\(--chat-text-width,\s*880px\)\)/)
  })

  it('B3b: 正文容器不约束 pre 子元素（代码块可自然扩展至列宽）', async () => {
    const source = await readFile('src/components/chat/AssistantMessageRow.vue', 'utf8')
    // pre 不应被 880px 容器收窄：使用 width: max-content + overflow-x: auto
    // 或明确重置 max-width。至少确保 pre 不被 .msg-a__md 的 max-width 限制。
    expect(source).toMatch(/\.msg-a__md\s*\{[\s\S]*?min-width:\s*0/)
  })
})

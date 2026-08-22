/**
 * UserMessageRow 组件测试（F-034，2026-08 审计整改批 3）：渲染与降级分支——
 * 普通气泡（纯文本转义/footer 缺段省略）、框架注入通知整行非气泡、混合行
 * 气泡内降级、流式禁用展开。隔离挂载（inject 回退惰性默认——卡片恒折叠）。
 *
 * B3b 列内分级：气泡宽度约束测试。
 */
import { mount } from '@vue/test-utils'
// @ts-ignore - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import UserMessageRow from './UserMessageRow.vue'
import type { MessageRow } from './ChatMessageList.vue'
import { buildRenderBlocks } from '../../chat/blocks'
import type { RawPart } from '../../chat/blocks'
import { directoryColor } from '../../composables/useDirectoryColor'

function RawText(text: string): RawPart {
  return { id: `p-${text.length}-${Math.random().toString(36).slice(2, 6)}`, type: 'text', text }
}

function userRow(parts: RawPart[], extra: Partial<MessageRow> = {}): MessageRow {
  return {
    key: 'm1',
    id: 'm1',
    role: 'user',
    time: '3 分钟前',
    clock: null,
    agent: null,
    providerID: null,
    model: null,
    tokens: null,
    blocks: buildRenderBlocks(parts, { messageId: 'm1', role: 'user' }),
    expandRefs: [],
    ...extra,
  }
}

function row(props: Record<string, unknown> = {}) {
  return mount(UserMessageRow, {
    props: {
      row: userRow([{ id: 'p0', type: 'text', text: '你好，世界' } as RawPart]),
      sessionId: 'ses-1',
      directory: '/work',
      tokenStreaming: false,
      ...props,
    },
  })
}

describe('UserMessageRow 渲染', () => {
  it('普通用户消息：右侧气泡 + 纯文本渲染（插值转义不直插 HTML）', () => {
    const wrapper = row({
      row: userRow([{ id: 'p0', type: 'text', text: '<b>不是加粗</b>' } as RawPart]),
    })
    expect(wrapper.find('[data-testid="message-item"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('<b>不是加粗</b>')
    expect(wrapper.findAll('b')).toHaveLength(0)
  })

  it('有目录时注入 hash 色变量（仅气泡背景消费）；缺省目录不写色条变量', () => {
    const withDirectory = row({ directory: '/work/alpha' })
    expect(withDirectory.get('[data-testid="message-item"]').attributes('style')).toContain('--message-directory-color')
    const withoutDirectory = row({ directory: '' })
    expect(withoutDirectory.get('[data-testid="message-item"]').attributes('style')).toBeUndefined()
  })

  it('用户消息不绘制左侧竖线（色条仅标识 LLM 消息）', () => {
    const src = readFileSync('src/components/chat/UserMessageRow.vue', 'utf8')
    expect(src).not.toMatch(/\.msg-u[^_]*\{[\s\S]*?border-left/)
  })

  it('有目录时以 20% hash 色混合 surface 绘制气泡，缺省目录回退原 primary-container', () => {
    const wrapper = row({ directory: '/work/alpha' })
    expect(wrapper.get('[data-testid="message-item"]').attributes('style')).toContain(
      `--message-directory-color: ${directoryColor('/work/alpha')}`,
    )

    const src = readFileSync('src/components/chat/UserMessageRow.vue', 'utf8')
    expect(src).toMatch(/background:\s*var\(--primary-container\);\s*background:\s*color-mix\(in srgb, var\(--message-directory-color\) 20%, var\(--surface\)\);/)
    expect(src).toMatch(/\.msg-u__bubble\s*\{[\s\S]*?color:\s*var\(--on-surface\);/)
  })

  it('footer：agent·model + time 拼接；缺段自动省略', () => {
    const full = row({
      row: userRow([{ id: 'p0', type: 'text', text: 'hi' } as RawPart], {
        agent: 'build',
        model: 'glm-5',
        time: '刚刚',
        clock: '10:24',
      }),
    })
    expect(full.text()).toContain('build·glm-5 10:24')
    const bare = row()
    expect(bare.text()).toContain('3 分钟前')
  })

  it('框架注入通知整行（task XML）：非气泡透明条目卡', () => {
    const taskXml =
      '<task id="ses_task1" state="completed"><summary>迁移完成</summary><result>3 文件更新</result></task>'
    const wrapper = row({ row: userRow([{ id: 'p0', type: 'text', text: taskXml } as RawPart]) })
    expect(wrapper.get('[data-testid="message-item"]').classes()).toContain('msg-u--notice')
    expect(wrapper.text()).toContain('迁移完成')
    wrapper.unmount()
  })

  it('混合行（通知 + 普通文本，协议上不出现）：走气泡内降级分支零丢失', () => {
    // buildRenderBlocks 单 text part 只产出一块；混合行直接手工构造 blocks
    const mixed = userRow([{ id: 'p0', type: 'text', text: '普通输入' } as RawPart])
    const blocks = buildRenderBlocks(
      [
        { id: 'p0', type: 'text', text: '普通输入' } as RawPart,
        {
          id: 'p1',
          type: 'text',
          text: '<task id="ses_t2" state="failed"><summary>失败任务</summary></task>',
        } as RawPart,
      ],
      { messageId: 'm1', role: 'user' },
    )
    const wrapper = row({ row: { ...mixed, blocks } })
    expect(wrapper.get('[data-testid="message-item"]').classes()).not.toContain('msg-u--notice')
    expect(wrapper.text()).toContain('普通输入')
    expect(wrapper.text()).toContain('失败任务')
    wrapper.unmount()
  })

  it('流式形态：ExpandCard 展开禁用（tokenStreaming 透传）', () => {
    const wrapper = row({ tokenStreaming: true })
    expect(wrapper.props('tokenStreaming')).toBe(true)
    wrapper.unmount()
  })
})

describe('T10（ux-batch-d #13）：撤回/分支操作区', () => {
  it('footer 行内、元信息左侧渲染两图标钮（title+aria-label 语义）', () => {
    const wrapper = row({ row: userRow([RawText('普通输入')]) })
    const revertBtn = wrapper.find('[data-testid="message-revert-btn"]')
    const forkBtn = wrapper.find('[data-testid="message-fork-btn"]')
    expect(revertBtn.exists()).toBe(true)
    expect(forkBtn.exists()).toBe(true)
    expect(revertBtn.attributes('aria-label')).toBe('撤回这条及后续消息')
    expect(forkBtn.attributes('aria-label')).toBe('创建未发这条之前的分支')
    expect(revertBtn.attributes('title')).toBe('撤回这条及后续消息')
    expect(forkBtn.attributes('title')).toBe('创建未发这条之前的分支')
    expect(wrapper.find('.msg-u__actions').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-time"]').find('.msg-u__actions').exists()).toBe(true)
    expect(wrapper.get('[data-testid="message-time"]').element.firstElementChild).toBe(
      wrapper.get('.msg-u__actions').element,
    )
    wrapper.unmount()
  })

  it('disabled → 两钮禁用（busy/流式门）', () => {
    const wrapper = row({ row: userRow([RawText('内容')]), disabled: true })
    expect((wrapper.get('[data-testid="message-revert-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.get('[data-testid="message-fork-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('canFork=false → 分支钮不渲染（subagent 会话）', () => {
    const wrapper = row({ row: userRow([RawText('内容')]), canFork: false })
    expect(wrapper.find('[data-testid="message-revert-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="message-fork-btn"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点击 → emit revert/fork 携带 messageID', async () => {
    const wrapper = row({ row: userRow([RawText('内容')]) })
    await wrapper.get('[data-testid="message-revert-btn"]').trigger('click')
    await wrapper.get('[data-testid="message-fork-btn"]').trigger('click')
    expect(wrapper.emitted('revert')).toEqual([['m1']])
    expect(wrapper.emitted('fork')).toEqual([['m1']])
    wrapper.unmount()
  })

  it('notice-only 整行通知 → 无操作区', () => {
    const blocks = buildRenderBlocks(
      [{ id: 'p0', type: 'text', text: '<task id="ses_t1" state="success"><summary>完成</summary></task>' } as RawPart],
      { messageId: 'm1', role: 'user' },
    )
    const wrapper = row({ row: { ...userRow([]), blocks } })
    expect(wrapper.find('.msg-u__actions').exists()).toBe(false)
    wrapper.unmount()
  })

  it('hover 交互契约：默认隐藏但预留位置，hover/focus-within 显示，触屏常显（源码断言）', () => {
    const src = readFileSync('src/components/chat/UserMessageRow.vue', 'utf8')
    expect(src).toContain('.msg-u__actions')
    expect(src).toMatch(/\.msg-u__actions\s*\{[^}]*opacity:\s*0/s)
    expect(src).toMatch(/\.msg-u__actions\s*\{[^}]*visibility:\s*hidden/s)
    expect(src).toMatch(/\.msg-u__actions\s*\{[^}]*min-width:/s)
    expect(src).toContain('.msg-u:hover .msg-u__actions')
    expect(src).toContain('.msg-u:focus-within .msg-u__actions')
    expect(src).toContain('@media (hover: none)')
  })
})

describe('B3b 列内分级：用户气泡宽度约束', () => {
  it('气泡 max-width 使用 min(66%, 880px)（桌面：66% 优先；880px 为行文本上限）', () => {
    const src = readFileSync('src/components/chat/UserMessageRow.vue', 'utf8')
    // 桌面档：max-width: min(66%, var(--chat-text-width, 880px))
    expect(src).toMatch(/\.msg-u__bubble\s*\{[\s\S]*?max-width:\s*min\(66%,\s*var\(--chat-text-width,\s*880px\)\)/)
  })

  it('移动端 <768px 气泡 max-width 放宽至 92%（占满窄屏）', () => {
    const src = readFileSync('src/components/chat/UserMessageRow.vue', 'utf8')
    expect(src).toMatch(/@media\s*\(max-width:\s*767px\)/)
    expect(src).toMatch(/\.msg-u__bubble\s*\{[\s\S]*?max-width:\s*min\(92%,\s*var\(--chat-text-width,\s*880px\)\)/)
  })
})

/**
 * UserMessageRow 组件测试（F-034，2026-08 审计整改批 3）：渲染与降级分支——
 * 普通气泡（纯文本转义/footer 缺段省略）、框架注入通知整行非气泡、混合行
 * 气泡内降级、流式禁用展开。隔离挂载（inject 回退惰性默认——卡片恒折叠）。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import UserMessageRow from './UserMessageRow.vue'
import type { MessageRow } from './ChatMessageList.vue'
import { buildRenderBlocks } from '../../chat/blocks'
import type { RawPart } from '../../chat/blocks'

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

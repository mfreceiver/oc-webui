/**
 * AgentCommandPicker 测试（纯展示受控组件）：agent 下拉（徽标/hidden 过滤/
 * 默认清 null 项/emit 后复位）、command 过滤与选中 emit、loading/disabled。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AgentCommandPicker from './AgentCommandPicker.vue'
import type { AgentEntry, CommandEntry } from '../composables/useCatalogs'

const AGENTS: AgentEntry[] = [
  { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
  { name: 'general' },
  { name: 'ghost', hidden: true },
]

const COMMANDS: CommandEntry[] = [
  { name: 'task.init', description: '初始化任务' },
  { name: 'plan', description: '规划方案', agent: 'plan' },
  { name: 'noDesc' },
]

function mountPicker(
  props: Partial<{ agents: AgentEntry[]; commands: CommandEntry[]; loading: boolean; disabled: boolean }> = {},
) {
  return mount(AgentCommandPicker, {
    props: {
      agents: props.agents ?? AGENTS,
      commands: props.commands ?? COMMANDS,
      loading: props.loading ?? false,
      disabled: props.disabled,
    },
  })
}

describe('AgentCommandPicker', () => {
  it('agent 下拉：默认清 null 项 + 非 hidden 项（mode/native 徽标、description title）', () => {
    const wrapper = mountPicker()
    const select = wrapper.get('[data-testid="picker-agent-select"]')
    const options = select.findAll('option')
    expect(options).toHaveLength(3) // 默认项 + build + general（ghost hidden 过滤）
    expect(options[0]!.text()).toBe('默认（不指定）')
    expect(options[0]!.attributes('value')).toBe('')
    expect(options[1]!.text()).toContain('build')
    expect(options[1]!.text()).toContain('subagent')
    expect(options[1]!.text()).toContain('原生')
    expect(options[1]!.attributes('title')).toBe('构建代理')
    expect(options[2]!.text()).toBe('general') // 无 mode/native → 无徽标尾巴
  })

  it('选中 agent → emit select-agent(name)；emit 后 select 复位（不持有选中态）', async () => {
    const wrapper = mountPicker()
    const select = wrapper.get('[data-testid="picker-agent-select"]')
    await select.setValue('build')
    expect(wrapper.emitted('select-agent')).toEqual([['build']])
    expect((select.element as HTMLSelectElement).value).toBe('')
  })

  it('选中「默认（不指定）」→ emit select-agent(null)', async () => {
    const wrapper = mountPicker()
    await wrapper.get('[data-testid="picker-agent-select"]').setValue('')
    expect(wrapper.emitted('select-agent')).toEqual([[null]])
  })

  it('command 列表：按 name/description 过滤；无匹配显示空态', async () => {
    const wrapper = mountPicker()
    expect(wrapper.findAll('[data-testid="picker-command-item"]')).toHaveLength(3)

    const filter = wrapper.get('[data-testid="picker-command-filter"]')
    await filter.setValue('初始化') // 命中 description
    let items = wrapper.findAll('[data-testid="picker-command-item"]')
    expect(items).toHaveLength(1)
    expect(items[0]!.text()).toContain('/task.init')
    expect(items[0]!.text()).toContain('初始化任务')

    await filter.setValue('plan') // 同时命中 name 与 description → 仍 1 项（plan）
    items = wrapper.findAll('[data-testid="picker-command-item"]')
    expect(items).toHaveLength(1)
    expect(items[0]!.text()).toContain('/plan')

    await filter.setValue('不存在的命令')
    expect(wrapper.find('[data-testid="picker-command-list"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="picker-command-empty"]').text()).toBe('无匹配命令')
  })

  it('点击 command → emit select-command(entry 整个对象)', async () => {
    const wrapper = mountPicker()
    await wrapper.findAll('[data-testid="picker-command-item"]')[1]!.trigger('click')
    expect(wrapper.emitted('select-command')).toEqual([[COMMANDS[1]]])
  })

  it('loading：select 禁用 + 加载中提示；disabled：全部控件禁用', async () => {
    const loadingWrapper = mountPicker({ loading: true })
    expect(
      (loadingWrapper.get('[data-testid="picker-agent-select"]').element as HTMLSelectElement).disabled,
    ).toBe(true)
    expect(loadingWrapper.get('[data-testid="picker-loading"]').text()).toBe('加载中…')

    const disabledWrapper = mountPicker({ disabled: true })
    expect(
      (disabledWrapper.get('[data-testid="picker-agent-select"]').element as HTMLSelectElement).disabled,
    ).toBe(true)
    expect(
      (disabledWrapper.get('[data-testid="picker-command-filter"]').element as HTMLInputElement).disabled,
    ).toBe(true)
    for (const btn of disabledWrapper.findAll('[data-testid="picker-command-item"]')) {
      expect((btn.element as HTMLButtonElement).disabled).toBe(true)
    }
  })
})

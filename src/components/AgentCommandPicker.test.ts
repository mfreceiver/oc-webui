/**
 * AgentCommandPicker 测试（纯展示受控组件）：agent 下拉（徽标/hidden 过滤/
 * 默认清 null 项/emit 后复位）、loading/disabled。M5 起 command 清单已移除。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import AgentCommandPicker from './AgentCommandPicker.vue'
import type { AgentEntry } from '../composables/useCatalogs'

const AGENTS: AgentEntry[] = [
  { name: 'build', mode: 'subagent', native: true, description: '构建代理' },
  { name: 'general' },
  { name: 'ghost', hidden: true },
]

function mountPicker(
  props: Partial<{ agents: AgentEntry[]; loading: boolean; disabled: boolean }> = {},
) {
  return mount(AgentCommandPicker, {
    props: {
      agents: props.agents ?? AGENTS,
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

  it('M5：不再渲染 command 过滤框/列表（组件仅 agent 下拉）', () => {
    const wrapper = mountPicker()
    expect(wrapper.find('[data-testid="picker-command-filter"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="picker-command-list"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="picker-command-item"]').exists()).toBe(false)
  })

  it('loading：select 禁用 + 加载中提示；disabled：select 禁用', async () => {
    const loadingWrapper = mountPicker({ loading: true })
    expect(
      (loadingWrapper.get('[data-testid="picker-agent-select"]').element as HTMLSelectElement).disabled,
    ).toBe(true)
    expect(loadingWrapper.get('[data-testid="picker-loading"]').text()).toBe('加载中…')

    const disabledWrapper = mountPicker({ disabled: true })
    expect(
      (disabledWrapper.get('[data-testid="picker-agent-select"]').element as HTMLSelectElement).disabled,
    ).toBe(true)
  })
})
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DirectorySwitcher from './DirectorySwitcher.vue'
import type { DirectoryEntry } from '../api/protocol'

const dirs: DirectoryEntry[] = [
  { directory: '/home/mar/proj/alpha', title: 'Alpha 项目', rootSessionCount: 3 },
  { directory: '/home/mar/proj/beta', rootSessionCount: 0 }, // 无 title
  { directory: '/a/b/c/long/path/gamma', title: 'Gamma', rootSessionCount: 12 },
]

function selectAt(index: number) {
  return async (wrapper: ReturnType<typeof mount>) => {
    const select = wrapper.find('select')
    ;(select.element as HTMLSelectElement).selectedIndex = index
    await select.trigger('change')
  }
}

describe('DirectorySwitcher', () => {
  it('renders the default option plus one option per directory (title + 缩略 + count)', () => {
    const wrapper = mount(DirectorySwitcher, {
      props: { directories: dirs, modelValue: null },
    })
    const options = wrapper.findAll('option')
    expect(options).toHaveLength(4) // 默认 + 3 目录
    expect(options[0].text()).toContain('默认目录')
    expect(options[1].text()).toContain('Alpha 项目')
    expect(options[1].text()).toContain('3 会话')
    // 长路径缩略只留最后两段
    expect(options[3].text()).toContain('…/path/gamma')
    // 选中项为 null（默认目录）时下方不显示 current 行
    expect(wrapper.find('.dir-switcher__current').exists()).toBe(false)
  })

  it('shows the selected directory detail line when modelValue matches', () => {
    const wrapper = mount(DirectorySwitcher, {
      props: { directories: dirs, modelValue: '/home/mar/proj/alpha' },
    })
    expect(wrapper.find('select').element).toBeTruthy()
    const current = wrapper.find('.dir-switcher__current')
    expect(current.exists()).toBe(true)
    expect(current.text()).toContain('/home/mar/proj/alpha')
    expect(current.text()).toContain('根会话 3')
  })

  it('emits update:modelValue with the directory string when switching', async () => {
    const wrapper = mount(DirectorySwitcher, {
      props: { directories: dirs, modelValue: null },
    })
    await selectAt(1)(wrapper)
    expect(wrapper.emitted('update:modelValue')).toEqual([['/home/mar/proj/alpha']])
  })

  it('emits update:modelValue with null when switching back to the default', async () => {
    const wrapper = mount(DirectorySwitcher, {
      props: { directories: dirs, modelValue: '/home/mar/proj/beta' },
    })
    await selectAt(0)(wrapper)
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('disables the select and shows an empty state when no directories', () => {
    const wrapper = mount(DirectorySwitcher, {
      props: { directories: [], modelValue: null },
    })
    expect((wrapper.find('select').element as HTMLSelectElement).disabled).toBe(true)
    expect(wrapper.text()).toContain('目录数据不可用')
  })
})

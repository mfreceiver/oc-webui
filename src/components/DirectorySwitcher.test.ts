import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DirectorySwitcher from './DirectorySwitcher.vue'
import type { DirectoryEntry } from '../api/protocol'

const dirs: DirectoryEntry[] = [
  { directory: '/home/mar/proj/alpha', title: 'Alpha 项目', rootSessionCount: 3 },
  { directory: '/home/mar/proj/beta', rootSessionCount: 0 }, // 无 title → basename 兜底
  { directory: '/a/b/c/long/path/gamma', title: 'Gamma', rootSessionCount: 12 },
]

const favKeys = new Set(['home/mar/proj/beta'])

function mountSwitcher(modelValue: string | null = null) {
  return mount(DirectorySwitcher, {
    props: { directories: dirs, modelValue, favoriteKeys: favKeys },
  })
}

async function openMenu(w: ReturnType<typeof mountSwitcher>) {
  await w.get('[data-testid="dir-switcher-toggle"]').trigger('click')
}

describe('DirectorySwitcher（M4A：行式菜单 + 收藏星标）', () => {
  it('默认收起；展开后渲染默认目录 + 各目录行（title/basename + 缩略 + 会话数）', async () => {
    const w = mountSwitcher()
    expect(w.findAll('[data-testid="dir-option"]')).toHaveLength(0) // 收起
    await openMenu(w)
    const options = w.findAll('[data-testid="dir-option"]')
    expect(options).toHaveLength(4) // 默认 + 3 目录
    expect(options[0].text()).toContain('默认目录（sidecar）')
    expect(options[1].text()).toContain('Alpha 项目')
    expect(options[1].text()).toContain('3 会话')
    // 无 title → basename 兜底；长路径缩略只留最后两段
    expect(options[2].text()).toContain('beta')
    expect(options[3].text()).toContain('…/path/gamma')
  })

  it('切换按钮显示当前目录；modelValue 匹配的目录行标 is-current', async () => {
    const w = mountSwitcher('/home/mar/proj/alpha')
    expect(w.get('[data-testid="dir-switcher-toggle"]').text()).toContain('Alpha 项目')
    await openMenu(w)
    const current = w.findAll('[data-testid="dir-option"]')[1]
    expect(current.classes()).toContain('is-current')
    expect(w.find('.dir-switcher__current').exists()).toBe(true)
    expect(w.get('.dir-switcher__current').text()).toContain('/home/mar/proj/alpha')
    expect(w.get('.dir-switcher__current').text()).toContain('根会话 3')
  })

  it('目录项选择 → emit update:modelValue（目录串）并收起菜单', async () => {
    const w = await (async () => mountSwitcher())()
    await openMenu(w)
    await w.findAll('[data-testid="dir-option"]')[1].trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([['/home/mar/proj/alpha']])
    expect(w.find('[data-testid="dir-option"]').exists()).toBe(false) // 收起
  })

  it('默认目录项 → emit update:modelValue(null)', async () => {
    const w = mountSwitcher('/home/mar/proj/beta')
    await openMenu(w)
    await w.findAll('[data-testid="dir-option"]')[0].trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([[null]])
  })

  it('星标点击 → emit toggleFavorite 且不切换目录、不收起菜单；已收藏显示 ★', async () => {
    const w = mountSwitcher()
    await openMenu(w)
    const stars = w.findAll('[data-testid="dir-star"]')
    expect(stars).toHaveLength(3)
    // beta 已收藏 → ★ + aria-pressed
    expect(stars[1].text()).toBe('★')
    expect(stars[1].attributes('aria-pressed')).toBe('true')
    expect(stars[0].text()).toBe('☆')

    await stars[0].trigger('click')
    expect(w.emitted('toggleFavorite')).toEqual([['/home/mar/proj/alpha']])
    expect(w.emitted('update:modelValue')).toBeUndefined() // 不切换
    expect(w.find('[data-testid="dir-option"]').exists()).toBe(true) // 不收起
  })

  it('无目录：切换按钮禁用 + 空态，不渲染菜单行', async () => {
    const w = mount(DirectorySwitcher, {
      props: { directories: [], modelValue: null, favoriteKeys: new Set<string>() },
    })
    const toggle = w.get('[data-testid="dir-switcher-toggle"]')
    expect((toggle.element as HTMLButtonElement).disabled).toBe(true)
    await toggle.trigger('click')
    expect(w.findAll('[data-testid="dir-option"]')).toHaveLength(0)
    expect(w.text()).toContain('目录数据不可用')
  })
})

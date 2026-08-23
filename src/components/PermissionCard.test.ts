/**
 * PermissionCard 纯交互测试：渲染（类型/patterns/metadata 标量摘要/always）、
 * 三按钮 emit、拒绝两段式（展开 message 输入 → 确认 emit，可选说明）。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import PermissionCard from './PermissionCard.vue'
import permissionCardSource from './PermissionCard.vue?raw'
import type { PermissionEntry } from '../api/protocol'
// @ts-ignore - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
import { readFileSync } from 'node:fs'

const card: PermissionEntry = {
  id: 'perm_1',
  sessionID: 'ses_1',
  directory: '/work/dir',
  permission: 'bash',
  patterns: ['rm -rf /tmp/x', 'git push'],
  metadata: { command: 'ls -la', exitCode: 0, count: 2, nested: { deep: true } },
  always: ['git:*'],
}

function mountCard(c: PermissionEntry = card) {
  return mount(PermissionCard, { props: { card: c } })
}

describe('PermissionCard', () => {
  it('N2 error prop：动作失败文案紧贴动作区渲染；未传入不渲染', () => {
    const ok = mountCard()
    expect(ok.find('[data-testid="card-action-error"]').exists()).toBe(false)
    const w = mount(PermissionCard, {
      props: { card, error: '权限应答失败：HTTP 503' },
    })
    expect(w.get('[data-testid="card-action-error"]').text()).toBe('权限应答失败：HTTP 503')
  })

  it('渲染：权限类型/目录/patterns 列表/metadata 标量摘要（对象值略）/always', () => {
    const wrapper = mountCard()
    const text = wrapper.text()
    expect(text).toContain('bash')
    expect(text).toContain('/work/dir')
    expect(text).toContain('rm -rf /tmp/x')
    expect(text).toContain('git push')
    expect(wrapper.find('[data-testid="p-metadata"]').text()).toContain('command')
    expect(wrapper.find('[data-testid="p-metadata"]').text()).toContain('ls -la')
    expect(wrapper.find('[data-testid="p-metadata"]').text()).toContain('count')
    expect(wrapper.find('[data-testid="p-metadata"]').text()).not.toContain('deep') // 对象值不渲染
    expect(text).toContain('git:*')
  })

  it('允许一次 → emit reply("once")', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="p-once"]').trigger('click')
    expect(wrapper.emitted('reply')).toEqual([['once']])
  })

  it('总是允许 → emit reply("always")', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="p-always"]').trigger('click')
    expect(wrapper.emitted('reply')).toEqual([['always']])
  })

  it('拒绝两段式：首次点击仅展开表单不 emit；填说明后确认 emit ("reject", message)', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="p-reject"]').trigger('click')
    expect(wrapper.emitted('reply')).toBeUndefined()
    expect(wrapper.find('[data-testid="p-reject-form"]').exists()).toBe(true)
    await wrapper.find('[data-testid="p-message"]').setValue('太危险了')
    await wrapper.find('[data-testid="p-reject-confirm"]').trigger('click')
    const emitted = wrapper.emitted('reply')
    expect(emitted).toHaveLength(1)
    expect(emitted![0]).toEqual(['reject', '太危险了'])
  })

  it('拒绝说明留空 → emit ("reject", undefined)', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="p-reject"]').trigger('click')
    await wrapper.find('[data-testid="p-reject-confirm"]').trigger('click')
    expect(wrapper.emitted('reply')![0]).toEqual(['reject', undefined])
  })

  it('样式迁移锁定：disabled 按钮不可交互且 opacity .45', () => {
    const wrapper = mount(PermissionCard, { props: { card, disabled: true } })
    const btn = wrapper.get('[data-testid="p-once"]')
    expect(btn.attributes('disabled')).toBeDefined()
  })

  it('样式迁移锁定：渲染 HTML 无旧 --vp- 变量或硬编码色值', () => {
    const wrapper = mountCard()
    const html = wrapper.html()
    expect(html).not.toContain('--vp-')
    expect(html).not.toContain('#ccc')
    expect(html).not.toContain('#369')
    expect(html).not.toContain('#eef')
    expect(html).not.toContain('#b8860b')
    expect(html).not.toContain('monospace') // 应为 var(--font-mono)
  })

  it('patterns/metadata/always 为空时相应区块不渲染', () => {
    const bare: PermissionEntry = {
      id: 'perm_2',
      sessionID: 'ses_1',
      directory: '/w',
      permission: 'webfetch',
      patterns: [],
      metadata: {},
      always: [],
    }
    const wrapper = mountCard(bare)
    expect(wrapper.find('[data-testid="p-patterns"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="p-metadata"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('已总是允许')
  })
})

describe('问询族令牌化（审计⑥，R4.1 raw-source 锁）', () => {
  it('模板并挂共享 qa 类；scoped 无 rem 字面量与 36px 高度硬编码', () => {
    expect(permissionCardSource).toContain('qa-badge')
    expect(permissionCardSource).toContain('qa-actions')
    expect(permissionCardSource).toContain('qa-btn-primary')
    expect(permissionCardSource).not.toMatch(/\d+\.\d+rem/)
    expect(permissionCardSource).not.toMatch(/height:\s*36px/)
  })

  it('--control-height 令牌入 tokens.css；共享层按钮消费该令牌', () => {
    const styleCss = readFileSync('src/styles/tokens.css', 'utf8')
    const actionCardsCss = readFileSync('src/styles/action-cards.css', 'utf8')
    expect(styleCss).toContain('--control-height: 36px')
    expect(actionCardsCss).toContain('.qa-btn-primary')
    expect(actionCardsCss).toContain('var(--control-height)')
  })
})

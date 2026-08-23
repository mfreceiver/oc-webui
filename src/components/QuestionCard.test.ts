/**
 * QuestionCard 纯交互测试：渲染转义、单/多选本地状态、提交门闩（全部子问题
 * 至少一项）、reply/reject emit 载荷（answers: string[][]）。
 *
 * 批次 A2（2026-08-20）：custom 选项化行为改造——独立 customSelected 状态模型、
 * 单选互斥、输入即选中、trim 全场、同名去重、disabled 全控件传播。
 * 规格见 docs/archive/design-audit.md §五「追加需求」。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import QuestionCard from './QuestionCard.vue'
import questionCardSource from './QuestionCard.vue?raw'
import type { QuestionEntry } from '../api/protocol'
import { directoryColor } from '../composables/useDirectoryColor'
// @ts-ignore - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
import { readFileSync } from 'node:fs'

const card: QuestionEntry = {
  id: 'q_1',
  sessionID: 'ses_1',
  directory: '/work/dir',
  questions: [
    { question: '选语言？', header: '语言', options: [{ label: 'TS' }, { label: 'JS', description: '动态' }] },
    { question: '选框架？', header: '框架', options: [{ label: 'Vue' }, { label: 'React' }, { label: 'Svelte' }], multiple: true },
  ],
}

function mountCard(c: QuestionEntry = card) {
  return mount(QuestionCard, { props: { card: c } })
}

/**
 * 默认卡片 input 布局：
 *   q0（单选）: 0=TS, 1=JS, 2=custom-radio, 3=custom-text
 *   q1（多选）: 4=Vue, 5=React, 6=Svelte, 7=custom-checkbox, 8=custom-text
 */
function inputs(wrapper: ReturnType<typeof mountCard>) {
  return wrapper.findAll('input')
}

/** 便捷获取指定子问题的 custom 文本输入。 */
function customInput(wrapper: ReturnType<typeof mountCard>, qi: number) {
  return wrapper.find(`[data-testid="q-custom-${qi}"]`)
}

describe('QuestionCard', () => {
  it('默认展开；折叠后只保留标题与首行预览，点击恢复 body 和 aria 状态', async () => {
    const wrapper = mountCard()
    const toggle = wrapper.get('[data-testid="question-collapse-toggle"]')
    expect(toggle.attributes('aria-label')).toBe('折叠提问框')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-testid="question-card-body"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="question-collapsed-bar"]').exists()).toBe(false)

    await toggle.trigger('click')
    expect(wrapper.find('[data-testid="question-card-body"]').exists()).toBe(false)
    const collapsed = wrapper.get('[data-testid="question-collapsed-bar"]')
    expect(collapsed.text()).toContain('语言')
    expect(collapsed.text()).toContain('选语言？')
    expect(wrapper.get('[data-testid="question-collapse-toggle"]').attributes('aria-label')).toBe(
      '展开提问框',
    )
    expect(wrapper.get('[data-testid="question-collapse-toggle"]').attributes('aria-expanded')).toBe(
      'false',
    )

    await wrapper.get('[data-testid="question-collapse-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="question-card-body"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="question-collapse-toggle"]').attributes('aria-expanded')).toBe(
      'true',
    )
  })

  it('目录存在时以同源 hash 色注入提问卡边框变量；空目录回退 outline', () => {
    const colored = mountCard()
    expect(colored.get('[data-testid="question-card"]').attributes('style')).toContain(
      `--question-accent: ${directoryColor(card.directory)}`,
    )

    const plain = mountCard({ ...card, directory: '' })
    expect(plain.get('[data-testid="question-card"]').attributes('style')).toBeUndefined()
    expect(questionCardSource).toMatch(
      /border:\s*1px solid var\(--question-accent, var\(--outline\)\)/,
    )
  })

  it('折叠过渡不超过 200ms，减少动态效果用户禁用动画', () => {
    expect(questionCardSource).toMatch(
      /\.qcard__body\s*\{[\s\S]*?transition:\s*max-height var\(--dur-mid\) ease, opacity var\(--dur-mid\) ease/,
    )
    expect(questionCardSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.qcard__body\s*\{[\s\S]*?transition:\s*none/,
    )
  })

  it('N2 error prop：动作失败文案紧贴动作区渲染；未传入不渲染', () => {
    const ok = mountCard()
    expect(ok.find('[data-testid="card-action-error"]').exists()).toBe(false)
    const w = mount(QuestionCard, {
      props: { card, error: '提交回答失败：HTTP 500' },
    })
    expect(w.get('[data-testid="card-action-error"]').text()).toBe('提交回答失败：HTTP 500')
  })

  it('渲染：header/问题文本/选项 label/description/目录；纯文本插值转义', () => {
    const wrapper = mountCard()
    const text = wrapper.text()
    expect(text).toContain('语言')
    expect(text).toContain('选语言？')
    expect(text).toContain('TS')
    expect(text).toContain('动态')
    expect(text).toContain('/work/dir')
    // q0: TS, JS, 自定义 = 3; q1: Vue, React, Svelte, 自定义 = 4 → 总计 7
    const labels = wrapper.findAll('.qcard-opt-label')
    expect(labels).toHaveLength(7)
  })

  it('渲染 input 类型与数量（含 custom 选项行）', () => {
    const wrapper = mountCard()
    const all = inputs(wrapper)
    // 默认卡片：2 listed radio + 1 custom radio + 1 custom text (q0)
    //          3 listed checkbox + 1 custom checkbox + 1 custom text (q1) = 9
    expect(all).toHaveLength(9)
    const radios = all.filter((i) => i.attributes('type') === 'radio')
    const checkboxes = all.filter((i) => i.attributes('type') === 'checkbox')
    const texts = all.filter((i) => i.attributes('type') === 'text')
    expect(radios).toHaveLength(3) // TS, JS, custom
    expect(checkboxes).toHaveLength(4) // Vue, React, Svelte, custom
    expect(texts).toHaveLength(2) // q0 custom text, q1 custom text
    // name 同组
    expect(radios[0].attributes('name')).toBe('q_1-0')
    expect(checkboxes[0].attributes('name')).toBe('q_1-1')
  })

  it('未答完禁用提交；部分作答（单选组完成、多选组未选）仍禁用', async () => {
    const wrapper = mountCard()
    const submit = wrapper.find('[data-testid="q-submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    await inputs(wrapper)[0].trigger('change') // 选 TS
    expect(submit.attributes('disabled')).toBeDefined()
  })

  it('答完启用；提交 emit answers=string[][]（子问题顺序、选中顺序）', async () => {
    const wrapper = mountCard()
    const all = inputs(wrapper)
    // 布局：0=TS radio, 1=JS radio, 2=custom radio, 3=custom text (q0)
    //       4=Vue checkbox, 5=React checkbox, 6=Svelte checkbox, 7=custom checkbox, 8=custom text (q1)
    await all[0].trigger('change') // TS（单选）
    await all[4].trigger('change') // Vue（多选）
    await all[6].trigger('change') // Svelte（多选）
    const submit = wrapper.find('[data-testid="q-submit"]')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    const replyCalls = wrapper.emitted('reply')!
    expect(replyCalls).toHaveLength(1)
    const [answers] = replyCalls[0]
    expect(answers).toEqual([['TS'], ['Vue', 'Svelte']])
  })

  it('单选替换：同组二选一切换后仅保留最新', async () => {
    const single: QuestionEntry = {
      ...card,
      questions: [card.questions[0]],
    }
    const wrapper = mountCard(single)
    const all = inputs(wrapper)
    await all[0].trigger('change') // TS
    await all[1].trigger('change') // JS → 替换
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['JS']])
  })

  it('多选可取消：同项二次 change → 移出 answers', async () => {
    const multi: QuestionEntry = {
      ...card,
      questions: [card.questions[1]],
    }
    const wrapper = mountCard(multi)
    const all = inputs(wrapper)
    await all[0].trigger('change')
    await all[1].trigger('change')
    await all[1].trigger('change') // 取消 React
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['Vue']])
  })

  it('拒绝按钮 emit reject（无载荷）；拒绝不影响 reply', async () => {
    const wrapper = mountCard()
    await wrapper.find('[data-testid="q-reject"]').trigger('click')
    expect(wrapper.emitted('reject')).toHaveLength(1)
    expect(wrapper.emitted('reject')![0]).toEqual([])
    expect(wrapper.emitted('reply')).toBeUndefined()
  })

  it('样式迁移锁定：选中态不再使用 #eef 背景', async () => {
    const wrapper = mountCard()
    await inputs(wrapper)[0].trigger('change') // 选 TS → 选中态
    const html = wrapper.html()
    expect(html).not.toContain('#eef')
  })

  it('样式迁移锁定：渲染 HTML 无旧 --vp- 变量或硬编码色值', () => {
    const wrapper = mountCard()
    const html = wrapper.html()
    expect(html).not.toContain('--vp-')
    expect(html).not.toContain('#ccc')
    expect(html).not.toContain('#369')
    expect(html).not.toContain('#b8860b')
  })

  it('卡片切换（id 变化）清空本地选择状态（selected + customSelected + customText）', async () => {
    const wrapper = mountCard()
    const all = inputs(wrapper)
    await all[0].trigger('change') // 选 TS
    await customInput(wrapper, 1).setValue('自定义框架') // 在 q1 custom 输入文本
    const next: QuestionEntry = { ...card, id: 'q_2', questions: [card.questions[0]] }
    await wrapper.setProps({ card: next })
    const fresh = inputs(wrapper)
    expect(fresh[0].element.checked).toBe(false)
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
  })
})

const customCard: QuestionEntry = {
  id: 'q_c',
  sessionID: 'ses_1',
  directory: '/work/dir',
  questions: [
    { question: '格式？', options: [{ label: 'JSON' }, { label: 'YAML' }], custom: true },
    { question: '确认？', options: [{ label: 'Yes' }], custom: false },
  ],
}

describe('QuestionCard custom 选项化行为（批次 A2）', () => {
  // ── 渲染与可见性 ──

  it('custom=true/缺省 渲染选项行（含 radio/checkbox + 文本输入）；显式 false 不渲染', () => {
    const wrapper = mountCard(customCard)
    // custom:true → 有 custom 行（radio + text）
    expect(customInput(wrapper, 0).exists()).toBe(true)
    // custom:false → 无 custom 行
    expect(customInput(wrapper, 1).exists()).toBe(false)
    // custom radio 为 radio 类型（单选），含 Yes 共 4 radio
    expect(wrapper.findAll('input[type="radio"]')).toHaveLength(4) // JSON, YAML, custom, Yes
    // 缺省（undefined）= default true → 渲染
    const defCard: QuestionEntry = {
      ...customCard,
      id: 'q_d',
      questions: [{ question: '缺省？', options: [{ label: 'a' }] }],
    }
    expect(mountCard(defCard).find('[data-testid="q-custom-0"]').exists()).toBe(true)
  })

  // ── 单选互斥 ──

  it('单选互斥：选 custom 清空 listed 选中', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    // 布局：0=JSON, 1=YAML, 2=custom-radio, 3=custom-text (q0), 4=Yes (q1)
    await all[0].trigger('change') // 选 JSON
    expect(all[0].element.checked).toBe(true)
    // 勾 custom radio
    await all[2].trigger('change')
    // JSON 应被清掉
    expect(all[0].element.checked).toBe(false)
    // custom 勾选应生效
    expect(all[2].element.checked).toBe(true)
  })

  it('单选互斥：选 listed 取消 custom 勾选并清空文本', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    // 先勾 custom 并输入文本
    await all[2].trigger('change')
    await customInput(wrapper, 0).setValue('extra')
    // 再选 listed
    await all[0].trigger('change') // JSON
    // custom 应取消勾选
    expect(all[2].element.checked).toBe(false)
    // 文本应清空
    expect((customInput(wrapper, 0).element as HTMLInputElement).value).toBe('')
    // 提交应只含 JSON
    await all[4].trigger('change') // Yes
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['JSON'], ['Yes']])
  })

  // ── 多选独立 ──

  it('多选独立：custom checkbox 独立切换，不影响 listed', async () => {
    const wrapper = mountCard()
    const all = inputs(wrapper)
    // q1（多选）：选中 Vue + React
    await all[4].trigger('change') // Vue
    await all[5].trigger('change') // React
    // 勾 custom checkbox
    await all[7].trigger('change')
    // listed 不受影响
    expect(all[4].element.checked).toBe(true)
    expect(all[5].element.checked).toBe(true)
    // 取消 custom
    await all[7].trigger('change')
    expect(all[7].element.checked).toBe(false)
    // listed 仍不变
    expect(all[4].element.checked).toBe(true)
    // 勾 q0（单选）custom 不干扰 q1
    await all[2].trigger('change') // q0 custom radio
    expect(all[4].element.checked).toBe(true)
  })

  // ── 输入即选中 ──

  it('输入自动勾选 custom（input 事件触发）', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    expect(all[2].element.checked).toBe(false) // custom 初始未勾
    // 在 custom 文本输入框中输入
    await customInput(wrapper, 0).setValue('my format')
    // custom radio 应自动勾选
    expect(all[2].element.checked).toBe(true)
  })

  it('输入自动勾选时，单选下互斥清 listed', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    await all[0].trigger('change') // 选 JSON
    expect(all[0].element.checked).toBe(true)
    // 输入 custom 文本 → 自动勾选 custom → 单选互斥清 listed
    await customInput(wrapper, 0).setValue('other')
    expect(all[0].element.checked).toBe(false)
    expect(all[2].element.checked).toBe(true)
  })

  // ── 取消勾选清文本 ──

  it('取消勾选 custom 清空文本', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    await customInput(wrapper, 0).setValue('some text')
    expect(all[2].element.checked).toBe(true)
    // 取消勾选
    await all[2].trigger('change')
    expect(all[2].element.checked).toBe(false)
    expect((customInput(wrapper, 0).element as HTMLInputElement).value).toBe('')
  })

  // ── 编辑替换语义 ──

  it('编辑替换语义：改文本旧值不进 payload', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    await customInput(wrapper, 0).setValue('old text')
    await customInput(wrapper, 0).setValue('new text')
    // 只提交新文本
    await all[4].trigger('change') // Yes
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['new text'], ['Yes']])
  })

  // ── canSubmit 三态（已去重：保留一个“仅勾 custom 空 → 不可提交”）──

  it('canSubmit：仅勾 custom 空 → 不可提交', async () => {
    const single: QuestionEntry = {
      ...customCard,
      questions: [customCard.questions[0]],
    }
    const wrapper = mountCard(single)
    const submit = wrapper.find('[data-testid="q-submit"]')
    await inputs(wrapper)[2].trigger('change') // 勾 custom radio（无文本）
    expect(submit.attributes('disabled')).toBeDefined()
  })

  it('canSubmit：listed 已选 + custom 勾选但空 → 可提交，空 custom 不进 payload', async () => {
    // 使用多选场景来测试 listed+customEmpty 组合
    const multi: QuestionEntry = {
      ...card,
      questions: [card.questions[1]], // 多选
    }
    const wrapper = mountCard(multi)
    const all = inputs(wrapper)
    const submit = wrapper.find('[data-testid="q-submit"]')
    await all[0].trigger('change') // Vue
    await all[3].trigger('change') // 勾 custom checkbox（无文本）
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['Vue']]) // 空 custom 不进 payload
  })

  // ── 提交组装 trim ──

  it('提交组装含 trim 文本；未勾选不含 custom', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    // q0: 选 JSON + 输入带空格的 custom 文本
    await all[0].trigger('change') // JSON
    await customInput(wrapper, 0).setValue('  extra  ')
    await all[4].trigger('change') // Yes
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    // 单选互斥：选 custom 文本时已清 JSON，所以答案是 [['extra'], ['Yes']]
    expect(answers).toEqual([['extra'], ['Yes']])
  })

  it('custom 文本 trim 后提交（纯空白不算作答）', async () => {
    const single: QuestionEntry = { ...customCard, questions: [customCard.questions[0]] }
    const wrapper = mountCard(single)
    const submit = wrapper.find('[data-testid="q-submit"]')
    await customInput(wrapper, 0).setValue('   ')
    expect(submit.attributes('disabled')).toBeDefined()
    await customInput(wrapper, 0).setValue('  hi  ')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['hi']])
  })

  // ── disabled 全控件 ──

  it('disabled 全控件锁定：selector/文本框/提交/拒绝均 disabled；点击不改状态', async () => {
    const wrapper = mount(QuestionCard, {
      props: { card: customCard, disabled: true },
    })
    const all = inputs(wrapper)
    all.forEach((inp) => {
      expect(inp.attributes('disabled')).toBeDefined()
    })
    const submit = wrapper.find('[data-testid="q-submit"]')
    expect(submit.attributes('disabled')).toBeDefined()
    const reject = wrapper.find('[data-testid="q-reject"]')
    expect(reject.attributes('disabled')).toBeDefined()
    // disabled 下点击 radio 不改选中
    await all[0].trigger('change') // 点 JSON
    expect(all[0].element.checked).toBe(false)
    // disabled 下勾 custom checkbox 不生效
    await all[2].trigger('change')
    expect(all[2].element.checked).toBe(false)
    // disabled 下输入不更新受控文本，也不自动勾选 customSelected
    const ci = customInput(wrapper, 0)
    await ci.setValue('should not check')
    // customSelected 应仍为 false → custom radio 未勾选
    expect(all[2].element.checked).toBe(false)
    // disabled 下点击提交不发射
    await submit.trigger('click')
    expect(wrapper.emitted('reply')).toBeUndefined()
    await reject.trigger('click')
    expect(wrapper.emitted('reject')).toBeUndefined()
  })

  // ── card.id 切换重置 ──

  it('card.id 变化重置 custom 三态（selected + customSelected + customText）', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    // 设置状态
    await all[0].trigger('change') // 选 JSON
    await customInput(wrapper, 0).setValue('draft')
    // 切换卡片
    await wrapper.setProps({ card: { ...customCard, id: 'q_c2' } })
    const fresh = inputs(wrapper)
    expect(fresh[0].element.checked).toBe(false)
    expect((customInput(wrapper, 0).element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
  })

  // ── 单选同时提交 label+custom（旧测试迁移，按新语义更新） ──

  it('单选下 custom 与 listed 互斥，不能同时提交', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    // 选 JSON（listed）
    await all[0].trigger('change')
    // 输入 custom 文本 → 自动勾 custom → 单选互斥清 JSON
    await customInput(wrapper, 0).setValue('extra')
    // 勾 Yes
    await all[4].trigger('change')
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    // 按新语义：custom 替代 JSON（单选互斥）
    expect(answers).toEqual([['extra'], ['Yes']])
  })
})

// ── 第二轮阻塞回归：disabled 受控输入 + 整行点击 ──
describe('QuestionCard 第二轮阻塞', () => {
  it('disabled 输入泄漏回归：disabled:true 时 input/setValue 不得泄漏，切换后勾选仍为空且不可提交', async () => {
    const single: QuestionEntry = {
      id: 'q_leak',
      sessionID: 'ses_1',
      directory: '/work/dir',
      questions: [{ question: 'Q?', options: [{ label: 'A' }], custom: true }],
    }
    const wrapper = mount(QuestionCard, { props: { card: single, disabled: true } })
    const ti = wrapper.find('[data-testid="q-custom-0"]')
    // 程序触发 input while disabled：原生 dispatch 绕过 test-utils 对 disabled 的拦截，确保事件达组件
    ;(ti.element as HTMLInputElement).value = 'leaked'
    ti.element.dispatchEvent(new Event('input', { bubbles: true }))
    await wrapper.vm.$nextTick()
    // 亦尝试 setValue 路径（双重覆盖，test-utils 可能会被 disabled 拦截，故再原生一次）
    ;(ti.element as HTMLInputElement).value = 'leaked2'
    ti.element.dispatchEvent(new Event('input', { bubbles: true }))
    await wrapper.vm.$nextTick()
    // 切换为可用
    await wrapper.setProps({ disabled: false })
    await wrapper.vm.$nextTick()
    // 重新获取元素（避免 stale）
    const ti2 = wrapper.find('[data-testid="q-custom-0"]')
    // 此时文本应仍为空（受控 :value 未被泄漏）
    expect((ti2.element as HTMLInputElement).value).toBe('')
    // 勾 custom
    const customCheck = wrapper.find(`input[id="q-custom-check-${single.id}-0"]`)
    await customCheck.trigger('change')
    await wrapper.vm.$nextTick()
    expect((customCheck.element as HTMLInputElement).checked).toBe(true)
    // 仍不可提交（空文本不算作答），payload 不得包含 leaked
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    expect(wrapper.emitted('reply')).toBeUndefined()
    // 若泄漏，canSubmit 会为 true 且 payload 含 leaked/leaked2
  })

  it('custom 整行空白区域 click 激活 custom（非输入/非 label）', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    expect(all[2].element.checked).toBe(false)
    const text = customInput(wrapper, 0)
    const rowEl = text.element.closest('.qcard-opt') as HTMLElement
    expect(rowEl).not.toBeNull()
    // 通过 row 元素直接触发 click（target 为 row 本身，模拟 padding/gap 空白）
    const rowWrapper = wrapper.findAll('.qcard-opt').filter((w) => w.element === rowEl)[0]
    expect(rowWrapper.exists()).toBe(true)
    await rowWrapper.trigger('click')
    await wrapper.vm.$nextTick()
    expect(all[2].element.checked).toBe(true)
  })

  it('disabled 下整行 click 不激活', async () => {
    const wrapper = mount(QuestionCard, { props: { card: customCard, disabled: true } })
    const all = inputs(wrapper)
    const text = customInput(wrapper, 0)
    const rowEl = text.element.closest('.qcard-opt') as HTMLElement
    const rowWrapper = wrapper.findAll('.qcard-opt').filter((w) => w.element === rowEl)[0]
    await rowWrapper.trigger('click')
    await wrapper.vm.$nextTick()
    expect(all[2].element.checked).toBe(false)
  })

  it('multiple custom checkbox 已勾选时点击 selector 取消并清文本，不被行 click 回弹', async () => {
    const multi: QuestionEntry = {
      id: 'q_m2',
      sessionID: 'ses_1',
      directory: '/work/dir',
      questions: [{ question: '多选？', options: [{ label: 'X' }], multiple: true, custom: true }],
    }
    const wrapper = mount(QuestionCard, { props: { card: multi } })
    const check = wrapper.find(`input[id="q-custom-check-${multi.id}-0"]`)
    const ti = wrapper.find('[data-testid="q-custom-0"]')
    // 勾选 custom
    await check.trigger('change')
    await wrapper.vm.$nextTick()
    await ti.setValue('hello')
    await wrapper.vm.$nextTick()
    expect((check.element as HTMLInputElement).checked).toBe(true)
    expect((ti.element as HTMLInputElement).value).toBe('hello')
    // 再次点击 selector 取消
    await check.trigger('change')
    await wrapper.vm.$nextTick()
    expect((check.element as HTMLInputElement).checked).toBe(false)
    expect((ti.element as HTMLInputElement).value).toBe('')
    // 行 click 不应立即重新勾回（已验证取消后仍为 false）
  })
})

// ── 缺陷2 补强：定制行 id/for 分离、指针 click 激活、focus不激活、同 card.id 保留、多选同名去重 ──
describe('QuestionCard 缺陷2 补强', () => {
  it('custom 行用显式稳定 id/for 分离 selector label（非嵌套双控件）', () => {
    const wrapper = mountCard(customCard)
    // custom selector 应有 id，且对应 label 有 for
    const customSelector = wrapper.find('input[type="radio"][id]')
    expect(customSelector.exists()).toBe(true)
    const id = customSelector.attributes('id')
    expect(id).toContain('q_c')
    // label for 指向该 id
    const label = wrapper.find(`label[for="${id}"]`)
    expect(label.exists()).toBe(true)
    // 文本输入不应被嵌套在 label 内（分离结构）
    const customText = customInput(wrapper, 0)
    const parentTag = customText.element.parentElement?.tagName.toLowerCase()
    expect(parentTag).not.toBe('label')
    // 且 id 稳定：card.id 相同则 id 相同
    expect(id).toBe(`q-custom-check-${customCard.id}-0`)
  })

  it('点击文本框即选中 custom（指针 click）', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    expect(all[2].element.checked).toBe(false)
    const text = customInput(wrapper, 0)
    await text.trigger('click')
    // 指针 click 应激活 custom
    expect(all[2].element.checked).toBe(true)
  })

  it('disabled 下点击文本框不激活 custom', async () => {
    const wrapper = mount(QuestionCard, { props: { card: customCard, disabled: true } })
    const all = inputs(wrapper)
    const text = customInput(wrapper, 0)
    await text.trigger('click')
    expect(all[2].element.checked).toBe(false)
  })

  it('focus/Tab 路径不选中 custom（仅指针 click/input 激活）', async () => {
    const wrapper = mountCard(customCard)
    const all = inputs(wrapper)
    const text = customInput(wrapper, 0)
    expect(all[2].element.checked).toBe(false)
    await text.trigger('focus')
    expect(all[2].element.checked).toBe(false)
    // 模拟 Tab 聚焦后未输入也不应选中
    ;(text.element as HTMLInputElement).focus()
    await wrapper.vm.$nextTick()
    expect(all[2].element.checked).toBe(false)
  })

  it('同名去重必须在 multiple:true 下同时选择 listed JSON 与 custom JSON 去重', async () => {
    const multiCustom: QuestionEntry = {
      id: 'q_m',
      sessionID: 'ses_1',
      directory: '/work/dir',
      questions: [{ question: '格式？', options: [{ label: 'JSON' }, { label: 'YAML' }], multiple: true, custom: true }],
    }
    const wrapper = mount(QuestionCard, { props: { card: multiCustom } })
    const all = inputs(wrapper)
    // 布局：0=JSON checkbox, 1=YAML checkbox, 2=custom checkbox, 3=custom text
    await all[0].trigger('change') // 选中 listed JSON
    expect(all[0].element.checked).toBe(true)
    await all[2].trigger('change') // 勾 custom checkbox
    expect(all[2].element.checked).toBe(true)
    await customInput(wrapper, 0).setValue('JSON') // custom 文本同名
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    // multiple 下两者可共存，但同名去重后不应重复
    expect(answers).toEqual([['JSON']])
  })

  it('同 card.id options 刷新保留状态', async () => {
    const wrapper = mountCard(card)
    const all = inputs(wrapper)
    await all[0].trigger('change') // 选 TS
    await all[4].trigger('change') // 选 Vue
    // 同 id 但 options 变化（新增一个选项）
    const refreshed: QuestionEntry = {
      ...card,
      questions: [
        { ...card.questions[0], options: [...card.questions[0].options, { label: 'Go' }] },
        card.questions[1],
      ],
    }
    await wrapper.setProps({ card: refreshed })
    // 刷新后应保留已选状态，且新增选项未选中 — 通过 value 定位而非固定下标（下标会随 options 增删偏移）
    const findByValue = (val: string) => wrapper.find(`input[value="${val}"]`)
    expect((findByValue('TS').element as HTMLInputElement).checked).toBe(true) // TS 仍选中
    expect((findByValue('Vue').element as HTMLInputElement).checked).toBe(true) // Vue 仍选中
    expect((findByValue('Go').element as HTMLInputElement).checked).toBe(false) // 新增 Go 未选中
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeUndefined() // 仍可提交
  })
})

describe('问询族令牌化（审计⑥，R4.1 raw-source 锁）', () => {
  it('模板并挂共享 qa 类；scoped 无 rem 字面量与 36px 高度硬编码', () => {
    expect(questionCardSource).toContain('qa-badge')
    expect(questionCardSource).toContain('qa-actions')
    expect(questionCardSource).toContain('qa-btn-primary')
    expect(questionCardSource).not.toMatch(/\d+\.\d+rem/)
    expect(questionCardSource).not.toMatch(/height:\s*36px/)
  })

  it('--control-height 令牌入 tokens.css；共享层按钮消费该令牌', () => {
    const styleCss = readFileSync('src/styles/tokens.css', 'utf8')
    const actionCardsCss = readFileSync('src/styles/action-cards.css', 'utf8')
    expect(styleCss).toContain('--control-height: 36px')
    expect(actionCardsCss).toContain('.qa-btn-primary')
    expect(actionCardsCss).toContain('var(--control-height)')
  })
})

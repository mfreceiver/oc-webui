/**
 * QuestionCard 纯交互测试：渲染转义、单/多选本地状态、提交门闩（全部子问题
 * 至少一项）、reply/reject emit 载荷（answers: string[][]）。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import QuestionCard from './QuestionCard.vue'
import type { QuestionEntry } from '../api/protocol'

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

describe('QuestionCard', () => {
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
    const labels = wrapper.findAll('.qcard-opt-label')
    expect(labels).toHaveLength(5)
  })

  it('单选 radio（name 分组）/ 多选 checkbox 按 multiple 语义分型', () => {
    const wrapper = mountCard()
    // custom 缺省 default:true → 每子问题各渲染 1 个 text 输入（5 选项 + 2 custom = 7）
    const inputs = wrapper.findAll('input')
    expect(inputs).toHaveLength(7)
    const radios = inputs.filter((i) => i.attributes('type') === 'radio')
    const checkboxes = inputs.filter((i) => i.attributes('type') === 'checkbox')
    const texts = inputs.filter((i) => i.attributes('type') === 'text')
    expect(radios).toHaveLength(2)
    expect(checkboxes).toHaveLength(3)
    expect(texts).toHaveLength(2)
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
    // 布局：0,1=radio；2=子问题0 custom text；3,4,5=checkbox；6=子问题1 custom text
    await all[0].trigger('change') // TS（单选）
    await all[3].trigger('change') // Vue
    await all[5].trigger('change') // Svelte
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

  it('卡片切换（id 变化）清空本地选择状态', async () => {
    const wrapper = mountCard()
    const all = inputs(wrapper)
    await all[0].trigger('change')
    const next: QuestionEntry = { ...card, id: 'q_2', questions: [card.questions[0]] }
    await wrapper.setProps({ card: next })
    const fresh = inputs(wrapper)
    expect(fresh[0].element.checked).toBe(false)
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
  })
})

function inputs(wrapper: ReturnType<typeof mountCard>) {
  return wrapper.findAll('input')
}

const customCard: QuestionEntry = {
  id: 'q_c',
  sessionID: 'ses_1',
  directory: '/work/dir',
  questions: [
    { question: '格式？', options: [{ label: 'JSON' }, { label: 'YAML' }], custom: true },
    // schema question.ts:27-30：custom "default: true"——缺省会渲染文本输入，
    // 显式 false 才关闭（第二子问题用它验证关闭路径，输入索引布局与旧测试一致）。
    { question: '确认？', options: [{ label: 'Yes' }], custom: false },
  ],
}

describe('QuestionCard custom 自由文本（F5）', () => {
  it('custom=true/缺省 渲染文本输入（q-custom-N）；显式 false 不渲染', () => {
    const wrapper = mountCard(customCard)
    expect(wrapper.find('[data-testid="q-custom-0"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="q-custom-1"]').exists()).toBe(false)
    // 缺省（undefined）= default true → 渲染
    const defCard: QuestionEntry = {
      ...customCard,
      id: 'q_d',
      questions: [{ question: '缺省？', options: [{ label: 'a' }] }],
    }
    expect(mountCard(defCard).find('[data-testid="q-custom-0"]').exists()).toBe(true)
  })

  it('仅填 custom 文本即视为已作答：启用提交；文本进入该子问题 answers 条目', async () => {
    const wrapper = mountCard(customCard)
    await wrapper.find('[data-testid="q-custom-0"]').setValue('my own format')
    await wrapper.findAll('input')[3].trigger('change') // Yes（第二子问题；index 2 是 custom 文本输入）
    const submit = wrapper.find('[data-testid="q-submit"]')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    // question.ts:41-46：answers[i] = label 数组；custom 文本即数组内一个字符串条目
    expect(answers).toEqual([['my own format'], ['Yes']])
  })

  it('custom 与选项并存：选中 label 在前，自由文本追加在后', async () => {
    const wrapper = mountCard(customCard)
    await wrapper.findAll('input')[0].trigger('change') // JSON
    await wrapper.find('[data-testid="q-custom-0"]').setValue('extra')
    await wrapper.findAll('input')[3].trigger('change') // Yes（index 2 是 custom 文本输入）
    await wrapper.find('[data-testid="q-submit"]').trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['JSON', 'extra'], ['Yes']])
  })

  it('custom 纯空白不算作答；文本 trim 后提交', async () => {
    const single: QuestionEntry = { ...customCard, questions: [customCard.questions[0]] }
    const wrapper = mountCard(single)
    const submit = wrapper.find('[data-testid="q-submit"]')
    await wrapper.find('[data-testid="q-custom-0"]').setValue('   ')
    expect(submit.attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="q-custom-0"]').setValue('  hi  ')
    expect(submit.attributes('disabled')).toBeUndefined()
    await submit.trigger('click')
    const [answers] = wrapper.emitted('reply')![0]
    expect(answers).toEqual([['hi']])
  })

  it('卡片切换（id 变化）清空 custom 文本状态', async () => {
    const wrapper = mountCard(customCard)
    await wrapper.find('[data-testid="q-custom-0"]').setValue('draft')
    await wrapper.setProps({ card: { ...customCard, id: 'q_c2' } })
    expect((wrapper.find('[data-testid="q-custom-0"]').element as HTMLInputElement).value).toBe('')
    expect(wrapper.find('[data-testid="q-submit"]').attributes('disabled')).toBeDefined()
  })
})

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
    const inputs = wrapper.findAll('input')
    expect(inputs).toHaveLength(5)
    expect(inputs[0].attributes('type')).toBe('radio')
    expect(inputs[1].attributes('type')).toBe('radio')
    expect(inputs[0].attributes('name')).toBe('q_1-0')
    expect(inputs[2].attributes('type')).toBe('checkbox')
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
    await all[0].trigger('change') // TS（单选）
    await all[2].trigger('change') // Vue
    await all[4].trigger('change') // Svelte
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

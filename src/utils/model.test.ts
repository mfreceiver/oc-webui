import { describe, expect, it } from 'vitest'
import { narrowSessionModel } from './model'

describe('narrowSessionModel', () => {
  it('字符串直接返回', () => {
    expect(narrowSessionModel('glm-5.3')).toBe('glm-5.3')
  })

  it('空字符串返回 null', () => {
    expect(narrowSessionModel('')).toBe(null)
  })

  it('对象返回 id', () => {
    expect(
      narrowSessionModel({ id: 'glm-5.3', providerID: 'zhipuai-coding-plan', variant: 'default' }),
    ).toBe('glm-5.3')
  })

  it('对象无 id 时返回 modelID', () => {
    expect(narrowSessionModel({ modelID: 'gpt-5', providerID: 'openai' })).toBe('gpt-5')
  })

  it('对象无 id 也无 modelID 返回 null', () => {
    expect(narrowSessionModel({ providerID: 'zhipuai-coding-plan' })).toBe(null)
  })

  it('null 返回 null', () => {
    expect(narrowSessionModel(null)).toBe(null)
  })

  it('undefined 返回 null', () => {
    expect(narrowSessionModel(undefined)).toBe(null)
  })

  it('数字返回 null', () => {
    expect(narrowSessionModel(42)).toBe(null)
  })
})

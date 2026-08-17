import { describe, expect, it } from 'vitest'
import { dirBasename, disambiguateByParent } from './path'

describe('dirBasename', () => {
  it('最后非空段', () => {
    expect(dirBasename('/a/b/c')).toBe('c')
    expect(dirBasename('/home/mar/proj/alpha')).toBe('alpha')
    expect(dirBasename('relative/dir')).toBe('dir')
    expect(dirBasename('proj')).toBe('proj')
  })

  it('尾斜杠忽略空段', () => {
    expect(dirBasename('/a/b/')).toBe('b')
    expect(dirBasename('/a//b//')).toBe('b')
  })

  it('根（/ 与空）返回 /', () => {
    expect(dirBasename('/')).toBe('/')
    expect(dirBasename('//')).toBe('/')
    expect(dirBasename('')).toBe('/')
  })
})

describe('disambiguateByParent', () => {
  it('唯一 basename 原样返回', () => {
    expect(disambiguateByParent(['/a/proj', '/b/other', '/c/x'])).toEqual(['proj', 'other', 'x'])
  })

  it('重名项附父段', () => {
    expect(disambiguateByParent(['/a/proj', '/b/proj', '/c/other'])).toEqual([
      'a/proj',
      'b/proj',
      'other',
    ])
  })

  it('父级是根的重名项加前导斜杠区分', () => {
    expect(disambiguateByParent(['/proj', '/a/proj'])).toEqual(['/proj', 'a/proj'])
  })

  it('非重名根目录不变形', () => {
    expect(disambiguateByParent(['/only'])).toEqual(['only'])
    expect(disambiguateByParent(['/', '/a/b'])).toEqual(['/', 'b'])
  })

  it('三重以上重名逐项消歧；索引对齐', () => {
    const out = disambiguateByParent(['/x/p/app', '/y/q/app', '/z/r/app'])
    expect(out).toEqual(['p/app', 'q/app', 'r/app'])
  })

  it('空数组 → 空数组', () => {
    expect(disambiguateByParent([])).toEqual([])
  })
})

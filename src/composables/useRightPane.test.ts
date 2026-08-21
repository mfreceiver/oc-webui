// useRightPane 单测（redesign §4）：右栏跨组件联动状态（模块级单例）。
// tab 状态与 openFile 联动（切 files tab + 投递打开请求）。
// 模块级单例无复位钩子：每个用例前直接写回归基准（context / null）。
import { beforeEach, describe, expect, it } from 'vitest'
import { useRightPane } from './useRightPane'

const pane = useRightPane()

beforeEach(() => {
  pane.tab.value = 'context'
  pane.fileRequest.value = null
})

describe('useRightPane', () => {
  it('初始 tab 为 context，无待处理 fileRequest', () => {
    const { tab, fileRequest } = useRightPane()
    expect(tab.value).toBe('context')
    expect(fileRequest.value).toBeNull()
  })

  it('setTab 切换 files/diff/context', () => {
    const { tab, setTab } = useRightPane()
    setTab('files')
    expect(tab.value).toBe('files')
    setTab('diff')
    expect(tab.value).toBe('diff')
    setTab('context')
    expect(tab.value).toBe('context')
  })

  it('openFile：投递请求并联动切到 files tab', () => {
    const { tab, fileRequest, openFile } = useRightPane()
    openFile({ directory: '/work', path: 'src/main.ts' })
    expect(fileRequest.value).toEqual({ directory: '/work', path: 'src/main.ts' })
    expect(tab.value).toBe('files')
  })

  it('openFile 重复打开同一文件：新对象引用（重复点击同文件也触发 watch）', () => {
    const { fileRequest, openFile } = useRightPane()
    openFile({ directory: '/work', path: 'a.ts' })
    const first = fileRequest.value
    openFile({ directory: '/work', path: 'a.ts' })
    expect(fileRequest.value).not.toBe(first)
    expect(fileRequest.value).toEqual(first)
  })

  it('openFile 浅拷贝隔离调用方对象（不直接引用入参）', () => {
    const target = { directory: '/work', path: 'a.ts' }
    const { fileRequest, openFile } = useRightPane()
    openFile(target)
    expect(fileRequest.value).toEqual(target)
    expect(fileRequest.value).not.toBe(target)
  })

  it('模块级单例：多处 useRightPane() 共享同一份 tab / fileRequest', () => {
    const a = useRightPane()
    const b = useRightPane()
    a.setTab('diff')
    expect(b.tab.value).toBe('diff')
    b.openFile({ directory: '/w', path: 'p' })
    expect(a.fileRequest.value).toEqual({ directory: '/w', path: 'p' })
    expect(a.tab.value).toBe('files')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { basenameFromPath, triggerDownload } from './fileDownload'

/* hygiene B2：triggerDownload 机械语义在此单一锁定（objectURL → a[download]
 * click → revoke），FilesTab/ChatView 组件层仅断言「调用共享 util 且传参正确」。 */

describe('utils/fileDownload：triggerDownload', () => {
  it('blob 经 objectURL 挂临时 a[download] 同步 click 后立即 revoke', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unit')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const anchorClicks: HTMLAnchorElement[] = []
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        anchorClicks.push(this)
      })

    const blob = new Blob(['hello'], { type: 'text/plain' })
    triggerDownload(blob, 'a.txt')

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(createObjectURL.mock.calls[0]![0]).toBe(blob) // 创建 URL 的正是传入 Blob
    const anchor = anchorClicks[0]!
    expect(anchor).toBeInstanceOf(HTMLAnchorElement)
    expect(anchor.href).toContain('blob:unit') // blob href（非 data:/外链）
    expect(anchor.download).toBe('a.txt') // a[download] = 文件名
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:unit') // revoke 的是创建出的同一 URL
    // 顺序：revoke 必须发生在 anchor.click() 之后（导航尚未发生前 URL 不得回收）
    expect(anchorClick.mock.invocationCallOrder[0]!).toBeLessThan(
      revokeObjectURL.mock.invocationCallOrder[0]!,
    )

    anchorClick.mockRestore()
    createObjectURL.mockRestore()
    revokeObjectURL.mockRestore()
  })

  it('click 抛异常也经 finally revoke（不留 objectURL 泄漏窗口）', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:throw')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {
        throw new Error('click refused')
      })

    expect(() => triggerDownload(new Blob([]), 'x.bin')).toThrow('click refused')
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:throw')

    anchorClick.mockRestore()
    createObjectURL.mockRestore()
    revokeObjectURL.mockRestore()
  })
})

describe('utils/fileDownload：basenameFromPath', () => {
  it.each([
    ['src/a/b.ts', 'b.ts'],
    ['b.ts', 'b.ts'],
    ['dir/', 'dir'], // 尾斜杠：末段为空回退最末非空段
    ['a//b', 'b'], // 连续斜杠：跳过空段
    ['', 'download'], // 全空兜底
  ])('basenameFromPath(%j) → %j', (path, expected) => {
    expect(basenameFromPath(path)).toBe(expected)
  })
})

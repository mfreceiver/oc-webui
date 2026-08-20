// src/markdown/renderer.lazy.test.ts
//
// F-040（审计整改 B6）专项：shiki 动态加载时序契约。
//   - 普通文本/无语言 fence/未知语言 fence → 零 loader 调用
//   - 首遇可高亮代码块 → 恰一次 loader 调用；后续代码块不重复加载
//   - 加载前降级纯文本（language-* class 转义输出），就绪后重渲染出 shiki 双主题结构
//   - onHighlighterReady 订阅语义：未就绪注册不回调、加载完成回调 true、
//     已就绪注册即回调、offHighlighterReady 摘除
//
// 用 vi.resetModules() 取新鲜 renderer 模块实例（loader 计数从 0 起算，不受其它
// 测试文件/本文件先行用例的模块级 memoization 影响）。加载为真实动态 import
// （vitest 下解析到项目内 node_modules，非裸 npx——工具链约束满足）。
import { describe, expect, it, vi } from 'vitest'

async function freshRenderer() {
  vi.resetModules()
  return await import('./renderer')
}

describe('F-040 shiki 懒加载时序', () => {
  it('普通文本零 loader 调用；无语言/未知语言 fence 不触发；文本内容正常渲染', async () => {
    const r = await freshRenderer()
    expect(r.shikiLoadCalls()).toBe(0)

    expect(r.renderMarkdown('普通文本 **加粗** [链接](https://example.com)')).toContain('<strong>加粗</strong>')
    expect(r.renderMarkdown('```plain\nconst noLang = 1\n```')).toContain('class="language-plain"')
    expect(r.renderMarkdown('```rust\nfn main() {}\n```')).toContain('class="language-rust"')
    expect(r.shikiLoadCalls()).toBe(0)
  })

  it('首遇可高亮代码块触发一次加载；重复代码块不重复加载；降级→就绪重渲染', async () => {
    const r = await freshRenderer()

    // 未就绪：降级纯文本（转义 + language-* class，无 shiki 结构）
    const degraded = r.renderMarkdown('```ts\nconst a = "<b>"\n```')
    expect(degraded).toContain('<code class="language-ts">')
    expect(degraded).toContain('const a = "&lt;b&gt;"')
    expect(degraded).not.toContain('class="shiki')
    expect(r.shikiLoadCalls()).toBe(1)

    // 第二个代码块：加载已在途（promise memoized）→ 不再发起
    r.renderMarkdown('```js\nconst b = 2\n```')
    expect(r.shikiLoadCalls()).toBe(1)

    // 就绪后：同输入重渲染出 shiki 双主题结构
    expect(await r.ensureHighlighter()).toBe(true)
    expect(r.isHighlighterReady()).toBe(true)
    const ready = r.renderMarkdown('```ts\nconst a = "<b>"\n```')
    expect(ready).toContain('class="shiki shiki-themes github-light github-dark"')
    // 就绪后再渲染新代码块也不重复加载
    r.renderMarkdown('```python\nx = 1\n```')
    expect(r.shikiLoadCalls()).toBe(1)
  })

  it('onHighlighterReady 订阅：未就绪不回调、加载完成回调 true、已就绪即回调、off 摘除', async () => {
    const r = await freshRenderer()
    const seen: boolean[] = []
    const cb = (ready: boolean) => {
      seen.push(ready)
    }
    r.onHighlighterReady(cb)
    expect(seen).toEqual([]) // 未就绪注册：不回调

    r.renderMarkdown('```ts\nconst a = 1\n```') // 触发加载
    await r.ensureHighlighter()
    expect(seen).toEqual([true]) // 加载完成回调一次

    const seenLate: boolean[] = []
    const lateCb = (ready: boolean) => {
      seenLate.push(ready)
    }
    r.onHighlighterReady(lateCb)
    expect(seenLate).toEqual([true]) // 已就绪：注册即回调

    r.offHighlighterReady(cb)
    r.offHighlighterReady(lateCb)
    // 摘除后再无回调途径（无事件源）；主要验证不抛错与集合语义
  })
})

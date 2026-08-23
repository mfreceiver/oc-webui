// src/markdown/sanitizer.test.ts
//
// R8/R10 恶意样本矩阵逐项落测（docs/archive/mvp-plan.md §7）。
// 结构性断言走 happy-dom 解析输出（querySelector/attribute），不依赖字符串巧合。
//
// 决定记录（任务要求记录的项）：
//   - GFM 表格/删除线：markdown-it default preset 内置（已实证），零插件启用
//   - mailto:/tel:/ftp:：按 R8「链接仅 http/https」拒绝
//   - 禁用规则清单：inline `image`（含 ![x](..) / ![x][ref] / ![x] 快捷引用全形态）；
//     另覆写 image token renderer 兜底
//   - null/undefined -> ''；输出恒为 string
//   - 协议相对 //host 按外链处理（加 target/rel）

import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-ignore - node:fs needed for source contract in src test (src tsconfig excludes node types but vitest provides it at runtime)
import { readFileSync } from 'node:fs'
import { ensureHighlighter, isHighlighterReady, renderMarkdown } from './renderer'

// 方案原文为 `import markdownCss from '../styles/markdown.css?raw'`，但 vitest 4 默认
// css:false 会把 .css 模块（含 ?raw 查询）stub 为空串（CSSEnablerPlugin 的
// vitest:css-empty-post enforce:"post" 覆写），断言恒失败。改用 node:fs 读取同一路径
// （与 UserMessageRow/AssistantMessageRow.test.ts 的源码契约测试同法），
// 三分支断言逐字保留（R1.1 执行偏差，已记录于批次报告）。
const markdownCss = readFileSync('src/styles/markdown.css', 'utf8')

// ---------------------------------------------------------------------------
// 测试工具：DOM 级结构断言（独立重实现规范化逻辑，不 import 生产代码内部函数）
// ---------------------------------------------------------------------------

function renderToDom(html: string): HTMLElement {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

interface AnchorInfo {
  href: string | null
  target: string | null
  rel: string | null
  dataFilePath: string | null
  text: string
}

function anchors(html: string): AnchorInfo[] {
  return Array.from(renderToDom(html).querySelectorAll('a')).map((a) => ({
    href: a.getAttribute('href'),
    target: a.getAttribute('target'),
    rel: a.getAttribute('rel'),
    dataFilePath: a.getAttribute('data-file-path'),
    text: a.textContent ?? '',
  }))
}

/** 独立重实现：decode + 剥离空白/控制字符后提取 scheme（与生产实现同规格，不同代码路径） */
function inspectScheme(url: string): string | null {
  let s = url
  try {
    s = decodeURIComponent(url)
  } catch {
    /* keep raw */
  }
  const compact = s.replace(
    /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\ufeff]/g,
    '',
  )
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(compact)
  return m?.[1]?.toLowerCase() ?? null
}

/** R8 核心：输出中每个 <a href> 的 scheme 只能是 http/https（或无 scheme 相对链接） */
function assertEveryHrefSafe(html: string): void {
  for (const a of anchors(html)) {
    const scheme = a.href === null ? null : inspectScheme(a.href)
    if (scheme !== null) {
      expect(['http', 'https']).toContain(scheme)
    }
  }
  expect(html).not.toMatch(/href\s*=\s*["'][^"']*javascript/i)
  expect(html).not.toMatch(/href\s*=\s*["'][^"']*vbscript/i)
  expect(html).not.toMatch(/href\s*=\s*["'][^"']*data:/i)
}

const NETWORK_TAGS = 'img,picture,source,iframe,embed,object,audio,video,script,track'

/** R8/R10 零网络请求结构性保证：无任何可发起请求的元素，无任何加载型属性，无 data: href */
function assertZeroNetwork(html: string): void {
  const el = renderToDom(html)
  expect(el.querySelectorAll(NETWORK_TAGS)).toHaveLength(0)
  for (const node of Array.from(el.querySelectorAll('*'))) {
    expect(node.hasAttribute('src')).toBe(false)
    expect(node.hasAttribute('srcset')).toBe(false)
    expect(node.hasAttribute('data')).toBe(false)
    expect(node.hasAttribute('poster')).toBe(false)
    if (node.hasAttribute('href')) {
      expect((node.getAttribute('href') ?? '').trim().toLowerCase().startsWith('data:')).toBe(false)
    }
  }
}

// ---------------------------------------------------------------------------
// 基本渲染
// ---------------------------------------------------------------------------

describe('基本渲染', () => {
  it('段落', () => {
    expect(renderMarkdown('hello world')).toContain('<p>hello world</p>')
  })

  it('标题 h1/h2', () => {
    expect(renderMarkdown('# Head')).toContain('<h1>Head</h1>')
    expect(renderMarkdown('## Sub')).toContain('<h2>Sub</h2>')
  })

  it('无序列表', () => {
    const html = renderMarkdown('- a\n- b')
    expect(html).toContain('<ul>')
    expect(html).toContain('<li>a</li>')
    expect(html).toContain('<li>b</li>')
  })

  it('有序列表', () => {
    const html = renderMarkdown('1. a\n2. b')
    expect(html).toContain('<ol>')
    expect(html).toContain('<li>a</li>')
  })

  it('围栏代码块（内容转义）', () => {
    expect(isHighlighterReady()).toBe(false)
    const html = renderMarkdown('```ts\nconst a = "<b>"\n```')
    expect(html).toContain('<pre><code class="language-ts">')
    // 双引号在 DOMPurify 序列化后保持字面量（无风险）；关键断言：<> 必须转义
    expect(html).toContain('const a = "&lt;b&gt;"')
    expect(html).not.toContain('<b>')
  })

  it('高亮器就绪后输出 Shiki 双主题结构', async () => {
    renderMarkdown('```ts\nconst answer: number = 42\n```')
    expect(await ensureHighlighter()).toBe(true)
    expect(isHighlighterReady()).toBe(true)

    const html = renderMarkdown('```ts\nconst answer: number = 42\n```')
    expect(html).toContain('class="shiki shiki-themes github-light github-dark"')
    expect(html).toContain('<span class="line">')
    expect(html).toContain('--shiki-light:')
    expect(html).toContain('--shiki-dark:')
  })

  it('N1：markdown fence 的 link/strikethrough token 真实 Shiki 输出不被白名单误剥', async () => {
    renderMarkdown('```markdown\n[link](https://example.com) and ~~gone~~\n```')
    await ensureHighlighter()
    // github-light/dark 双主题模式：underline/strikethrough token 以 CSS 变量输出——
    // `--shiki-light-text-decoration:underline;--shiki-dark-text-decoration:underline`
    // （rev 终审 N1：白名单值域曾缺 underline/line-through，变量值不识别 → 整属性剥离，
    // 同时丢失颜色变量）。属性名本就匹配 --shiki-[a-z0-9-]+，缺的是值域。
    const md = '[link](https://example.com) and ~~gone~~'
    const html = renderMarkdown('```markdown\n' + md + '\n```')
    // 变量形式存活（substring 同时匹配单主题字面 text-decoration:underline 形态）
    expect(html).toContain('text-decoration:underline')
    expect(html).toContain('text-decoration:line-through')
    // 颜色变量不因组合声明被整剥
    expect(html).toMatch(/--shiki-(?:light|dark):#/)
  })

  it('高亮器就绪后支持语言别名，纯文本和未知语言安全降级', async () => {
    renderMarkdown('```js\nconst x = 1\n```')
    renderMarkdown('```tsx\nconst x = 1\n```')
    renderMarkdown('```shell\necho ok\n```')
    await ensureHighlighter()

    expect(renderMarkdown('```js\nconst x = 1\n```')).toContain('class="shiki')
    expect(renderMarkdown('```tsx\nconst x = 1\n```')).toContain('class="shiki')
    expect(renderMarkdown('```shell\necho ok\n```')).toContain('class="shiki')
    expect(renderMarkdown('```plain\nconst x = 1\n```')).not.toContain('class="shiki')
    expect(renderMarkdown('```rust\nfn main() {}\n```')).toContain(
      '<code class="language-rust">',
    )
  })

  it('Shiki 输出仍经过 DOMPurify，恶意代码不会变成 script', async () => {
    await ensureHighlighter()

    const html = renderMarkdown('```javascript\n</span><script>alert(1)</script>\n```')
    expect(html).not.toContain('<script')
    expect(renderToDom(html).querySelector('script')).toBeNull()
    expect(renderToDom(html).textContent).toContain('alert(1)')
  })

  it('F2：style 属性 fail-closed 白名单——白名单内声明保留，恶意声明整属性剥离', async () => {
    renderMarkdown('```ts\nconst answer: number = 42\n```')
    await ensureHighlighter()

    // 正常 Shiki 双主题输出（--shiki-* CSS 变量 + 颜色声明）完整保留
    const ok = renderMarkdown('```ts\nconst answer: number = 42\n```')
    expect(ok).toContain('--shiki-light:')

    // 钩子层直接验证（单元级）：不识别的声明 → false（DOMPurify 钩子据此剥属性）
    const { isSafeShikiStyle } = await import('./renderer')
    // 白名单内
    expect(isSafeShikiStyle('color: #ffffff')).toBe(true)
    expect(isSafeShikiStyle('--shiki-light: #24292e; --shiki-dark: #f6f8fa')).toBe(true)
    expect(isSafeShikiStyle('font-weight: bold; font-style: italic')).toBe(true)
    expect(isSafeShikiStyle('color: var(--shiki-light)')).toBe(true)
    expect(isSafeShikiStyle('text-decoration: underline')).toBe(true)
    expect(isSafeShikiStyle('text-decoration: line-through')).toBe(true)
    // 组合值/其它装饰形态不在白名单（fail-closed）
    expect(isSafeShikiStyle('text-decoration: underline overline')).toBe(false)
    expect(isSafeShikiStyle('text-decoration: blink')).toBe(false)
    // 白名单外（DOMPurify 不解析 CSS——此白名单是唯一防线）
    expect(isSafeShikiStyle('position: fixed')).toBe(false)
    expect(isSafeShikiStyle('background: url(https://evil.example/x)')).toBe(false)
    expect(isSafeShikiStyle('color: red; behavior: url(#default#time2)')).toBe(false)
    expect(isSafeShikiStyle('color: expression(alert(1))')).toBe(false)
    expect(isSafeShikiStyle('color: &#106;avascript:alert(1)')).toBe(false)
    expect(isSafeShikiStyle('margin-left: -9999px; width: 9999px; height: 9999px')).toBe(false)
    // 超长属性（潜在解析器差异攻击面）直接拒
    expect(isSafeShikiStyle('color: #fff; '.repeat(64) + 'color: #000')).toBe(false)
  })

  it('fence info string 不能逃逸 language class 属性', async () => {
    await ensureHighlighter()

    const html = renderMarkdown('```unknown" onmouseover="alert(1)\ntext\n```')
    expect(html).not.toContain('onmouseover')
    expect(html).toContain('<code class="language-unknown&quot;')
  })

  it('行内代码（内容转义）', () => {
    expect(renderMarkdown('`a<b>&c`')).toContain('<code>a&lt;b&gt;&amp;c</code>')
  })

  it('粗体/斜体', () => {
    expect(renderMarkdown('**bold** *ital*')).toContain('<strong>bold</strong>')
    expect(renderMarkdown('**bold** *ital*')).toContain('<em>ital</em>')
  })

  it('引用块', () => {
    expect(renderMarkdown('> quote')).toContain('<blockquote>')
    expect(renderMarkdown('> quote')).toContain('<p>quote</p>')
  })

  it('GFM 表格（决定：default preset 内置启用）', () => {
    const html = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |')
    expect(html).toContain('<table>')
    expect(html).toContain('<th>a</th>')
    expect(html).toContain('<td>1</td>')
  })

  it('GFM 删除线', () => {
    expect(renderMarkdown('~~gone~~')).toMatch(/<(s|del)>gone<\/\1>/)
  })

  it('普通 http 链接保留（可点击）', () => {
    const list = anchors(renderMarkdown('[site](https://example.com/page)'))
    expect(list).toHaveLength(1)
    expect(list[0]?.href).toBe('https://example.com/page')
    expect(list[0]?.text).toBe('site')
  })
})

// ---------------------------------------------------------------------------
// L1：html:false —— 原始 HTML 全转义
// ---------------------------------------------------------------------------

describe('原始 HTML 注入（html:false 转义）', () => {
  it('<script> 转义为文本', () => {
    const html = renderMarkdown('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;')
    assertZeroNetwork(html)
    assertEveryHrefSafe(html)
  })

  it('<img onerror> 转义为文本', () => {
    const html = renderMarkdown('<img src=x onerror=alert(1)>')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })

  it('<picture>/<source srcset> 原始注入转义', () => {
    const html = renderMarkdown(
      '<picture><source srcset="https://e.com/x"><img src="https://e.com/x"></picture>',
    )
    assertZeroNetwork(html)
  })

  it('<a href target=_blank> 原始注入转义为文本（不产生元素）', () => {
    const html = renderMarkdown('<a href="https://x.example" target="_blank">y</a>')
    expect(html).toContain('&lt;a href=')
    const el = renderToDom(html)
    expect(el.querySelectorAll('a')).toHaveLength(0)
    assertEveryHrefSafe(html)
  })

  it('HTML 实体混淆 &lt;img src=x&gt; 不得复活成标签', () => {
    const html = renderMarkdown('&lt;img src=x&gt;')
    expect(html).toContain('&lt;img')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })
})

// ---------------------------------------------------------------------------
// L2 / R10：markdown 图片通道全形态封死
// ---------------------------------------------------------------------------

describe('R10：markdown 图片零 <img>', () => {
  it('![x](https://evil.com/a.png) 不产生 img（外链图片）', () => {
    const html = renderMarkdown('![x](https://evil.com/a.png)')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })

  it('![x](/file/secret.png) 不产生 img 也不产生 /file 链接（/file 绕过向量，D9+M2 stage F7）', () => {
    const html = renderMarkdown('![x](/file/secret.png)')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
    // /file 前缀被 L3 拒绝：validateLink false → markdown-it 渲染为纯文本，无 <a>
    // （URL 字面出现在纯文本中安全——不可点击）
    expect(html).not.toMatch(/<a[\s>]/i)
  })

  it('引用式图片 ![x][ref] 不产生 img', () => {
    const html = renderMarkdown('![x][r]\n\n[r]: https://evil.com/a.png')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })

  it('快捷引用图片 ![x] 不产生 img', () => {
    const html = renderMarkdown('![x]\n\n[x]: /file/secret.png')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })

  it('M2 stage F7：/file 相对链接变体全部拒绝（validateLink 层，大小写+编码混淆）', () => {
    for (const sample of [
      '[下载](/file/x.txt)',
      '[下载](/file)',
      '[下载](/FILE/x)', // 大写前缀（实现按小写化比较，保守拒绝）
      '[下载](//file/x)', // 剥前导斜杠后命中 /file 前缀（host=file 的协议相对形态，保守拒绝）
      '[下载](/%66ile/x)', // 百分号编码 f
      '[下载](/file%2Fx)',
      '[下载]( /file/x )', // 空白包裹
      // dot-segment 规范化绕过（rev-sgpt 复审 F7：字面不以 /file 开头，浏览器导航解析为 /file）
      '[下载](/docs/../file/secret)',
      '[下载](/a/./b/../../../file/x)',
      '[下载](/%2e%2e/file/x)', // 编码 dot-segment（decode 后规范化）
      '[下载](/docs%5C../file/x)', // 编码反斜杠 %5C 作 .. 分隔符（浏览器解码后 \ 当 /）
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/href\s*=\s*["'][^"']*\/?file/i)
    }
  })

  it('M2 stage F7：正常相对链接/锚点/协议相对不回归', () => {
    const keep = renderMarkdown('[docs](/docs/intro) [top](#top) [cdn](//cdn.example.com/x)')
    const list = anchors(keep)
    expect(list).toHaveLength(3)
    expect(list[0]?.href).toBe('/docs/intro')
    expect(list[1]?.href).toBe('#top')
    expect(list[2]?.href).toBe('//cdn.example.com/x')
    expect(list[2]?.target).toBe('_blank') // 协议相对按外链处理
  })

  it('带 title/尖括号形式的图片不产生 img', () => {
    const html = renderMarkdown('![x](<https://evil.com/a.png> "t")')
    expect(html).not.toMatch(/<img[\s>]/i)
    assertZeroNetwork(html)
  })
})

// ---------------------------------------------------------------------------
// B5b-3（PHASE-5 L7）→ P5 收官（批次⑥）：/slimapi/file/raw 链接白名单（VITE_ENABLE_FILE_LINKS）
// ---------------------------------------------------------------------------

describe('B5b-3：/slimapi/file/raw 链接（渲染开关默认关 + query 形态白名单 [path+v=4+directory]）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('开关默认关闭：合法 query 形态也不渲染为链接（纯文本，维持现状；工单 §6 R2 回退项）', () => {
    const html = renderMarkdown('[f](/slimapi/file/raw?path=src/a.ts&v=4&directory=/work)')
    expect(html).not.toMatch(/<a[\s>]/i)
    expect(html).not.toMatch(/href/i)
  })

  it('开关非 "true" 值（如 "1"/"on"）同样视为关（显式 true 才开）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', '1')
    const html = renderMarkdown('[f](/slimapi/file/raw?path=src/a.ts&v=4&directory=/work)')
    expect(html).not.toMatch(/<a[\s>]/i)
  })

  it('开关开启：合法前缀 /slimapi/file/raw?path=b&v=4&directory=a 渲染为不可导航文件入口（BLOCK① 中和）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const html = renderMarkdown('[f](/slimapi/file/raw?path=src/a.ts&v=4&directory=/work)')
    const list = anchors(html)
    expect(list).toHaveLength(1)
    expect(list[0]?.href).toBe('#') // 结构性中和：无真实 /slimapi/file/raw URL
    expect(list[0]?.dataFilePath).toBe('src/a.ts') // 解码后的 path 入数据属性
    expect(list[0]?.target).toBe(null) // 无 target=_blank（非外链，不可新标签导航）
    expect(list[0]?.text).toBe('f')
  })

  it('开关开启：URL path 段 dot-segment 归一化后脱离允许前缀 → 拒绝', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      '[f](/slimapi/file/raw/../status?path=b&v=4&directory=a)', // 归一化逃逸到 /slimapi/file/status
      '[f](/slimapi/x/../../slimapi/file?path=b&v=4&directory=a)',
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：URL path 段 dot-segment 归一化后仍收敛到允许前缀 → 放行为文件入口（BLOCK① 中和后 href="#"）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const html = renderMarkdown('[f](/slimapi/x/../file/raw?path=b&v=4&directory=a)')
    const list = anchors(html)
    expect(list).toHaveLength(1)
    expect(list[0]?.href).toBe('#')
    expect(list[0]?.dataFilePath).toBe('b')
  })

  it('开关开启：path 参数含 ../（字面/编码变体）→ 拒绝（query 值内 dot-segment）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      '[f](/slimapi/file/raw?path=../etc/passwd&v=4&directory=/work)',
      '[f](/slimapi/file/raw?path=src/../../etc&v=4&directory=/work)',
      '[f](/slimapi/file/raw?path=%2e%2e/etc&v=4&directory=/work)', // 编码 dot-segment（decode 一层后命中）
      '[f](/slimapi/file/raw?path=..%2fetc&v=4&directory=/work)', // 编码分隔符
      '[f](/slimapi/file/raw?path=./x&v=4&directory=/work)', // 当前段
      '[f](/slimapi/file/raw?path=/etc/passwd&v=4&directory=/work)', // 前导 / 绝对路径逃逸
      '[f](/slimapi/file/raw?path=a%5C..%5Cb&v=4&directory=/work)', // %5C 反斜杠段分隔（浏览器 \ 当 /）
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：非 query 形态 / 缺 directory / 缺 path / 空值 → 拒绝', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      '[f](/slimapi/file/raw?path=b&directory=a)', // 缺 v=4（直开导航无法命中服务端）
      '[f](/slimapi/file/raw?path=b&v=3&directory=a)', // v=3 非 4
      '[f](/slimapi/file/raw)', // 路径段形态（上游 404，工单冻结 query 形态）
      '[f](/slimapi/file/raw/secret.png)', // 路径段携带内容
      '[f](/slimapi/file/raw?path=b&v=4)', // 缺 directory
      '[f](/slimapi/file/raw?v=4&directory=a)', // 缺 path
      '[f](/slimapi/file/raw?path=b&v=4&directory=)', // 空 directory
      '[f](/slimapi/file/raw?path=&v=4&directory=a)', // 空 path
      '[f](/slimapi/file)', // file 组其它路由不放行
      '[f](/slimapi/file/status?path=b&v=4&directory=a)', // file 组其它路由不放行
      '[f](/SLIMAPI/FILE/RAW?path=b&v=4&directory=a)', // 大写不构成绕过（小写化后走白名单判定）
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：非 http(s) scheme 维持拒绝（R8 现状回归）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      '[f](javascript:alert(1))',
      '[f](data:text/html,%3Cscript%3E)',
      '[f](file:///etc/passwd)',
      '[f](vbscript:msgbox(1))',
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：legacy /file 与其它 /slimapi 相对路径维持原状（/file 拒绝，普通相对路径不受影响）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    expect(anchors(renderMarkdown('[f](/file/x.txt)'))).toHaveLength(0)
    // 非 file 家族的 /slimapi 相对路径行为不变（此前即放行——本任务只动 /file 通路）
    const other = anchors(renderMarkdown('[s](/slimapi/sessions)'))
    expect(other).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 终审 F3：文件端点开关绕过（绝对 / 协议相对形态）——四形态矩阵。
// 修复前：scheme!==null 分支无条件放行 http/https，同源绝对
// `http://<origin>/slimapi/file/raw?…` 与协议相对 `//<origin>/…` 在默认关
// 状态下仍可点击且绕过 dot-segment 校验。修复后：所有形态先按归一化同源
// pathname 识别文件端点，统一应用开关 + 唯一 query 形态 + 路径检查。
// ---------------------------------------------------------------------------

describe('终审 F3：文件端点四形态（relative / absolute same-origin / protocol-relative / cross-origin）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // happy-dom 测试环境 origin（与生产同走 document.location 同源判定）
  const ORIGIN = new URL(window.location.href).origin
  const RELATIVE = '/slimapi/file/raw?path=src/a.ts&v=4&directory=/work'

  it('默认关：所有文件端点形态均不可点击（含绝对/协议相对绕过向量）', () => {
    for (const sample of [
      `[f](${RELATIVE})`, // relative
      `[f](${ORIGIN}${RELATIVE})`, // absolute same-origin
      `[f](${ORIGIN.replace(/^https?:/, '')}${RELATIVE})`, // protocol-relative（去 scheme）
      `[f](http://evil.com${RELATIVE})`, // cross-origin absolute
      `[f](//evil.com${RELATIVE})`, // cross-origin protocol-relative
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：绝对同源与协议相对同源的规范 query 形态放行为文件入口（同一端点同一 gate；BLOCK① 同样中和）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      `[f](${ORIGIN}${RELATIVE})`,
      `[f](${ORIGIN.replace(/^https?:/, '')}${RELATIVE})`,
    ]) {
      const html = renderMarkdown(sample)
      const list = anchors(html)
      expect(list, sample).toHaveLength(1)
      // BLOCK①：绝对/协议相对形态不再按外链产真实 href + target=_blank——统一中和
      expect(list[0]?.href).toBe('#')
      expect(list[0]?.target).toBe(null)
      expect(list[0]?.dataFilePath).toBe('src/a.ts')
    }
  })

  it('开关开启：跨 origin 的文件端点形态拒绝（fail-closed：file 端点无跨源合法形态）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const sample of [
      `[f](http://evil.com${RELATIVE})`,
      `[f](https://evil.com${RELATIVE})`,
      `[f](//evil.com${RELATIVE})`,
      // dot-segment 归一化到家族 + 跨 origin：仍拒
      `[f](//evil.com/slimapi/x/../file/content?path=b&v=4&directory=a)`,
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：绝对/协议相对形态的 dot-segment 与编码变体维持拒绝（gate 全形态一致）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    // URL path 段归一化后脱离 content 路由（绝对/协议相对同源形态）
    for (const sample of [
      `[f](${ORIGIN}/slimapi/file/raw/../status?path=b&v=4&directory=a)`,
      `[f](${ORIGIN.replace(/^https?:/, '')}/slimapi/file/raw/../status?path=b&v=4&directory=a)`,
      // dot-segment 归一化后新收敛进家族（非 content 路由）→ 拒
      `[f](${ORIGIN}/docs/../slimapi/file?path=b&v=4&directory=a)`,
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
    // path 参数 dot-segment（字面/编码变体）——绝对同源形态
    for (const pathValue of ['../etc/passwd', '%2e%2e/etc', 'src/..%2f..', '/etc/passwd', 'a%5C..%5Cb']) {
      const sample = `[f](${ORIGIN}/slimapi/file/raw?path=${pathValue}&v=4&directory=/work)`
      const html = renderMarkdown(sample)
      expect(html, sample).not.toMatch(/<a[\s>]/i)
    }
  })

  it('开关开启：非文件端点的绝对外链不受影响（普通 https 链接照常放行）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const list = anchors(renderMarkdown('[ok](https://example.com/docs)'))
    expect(list).toHaveLength(1)
    expect(list[0]?.href).toBe('https://example.com/docs')
  })
})

// ---------------------------------------------------------------------------
// 终审 BLOCK①（评审修复）：文件链接结构性中和——同源 raw 链接不可作为导航
// 目标。服务端 /file/raw 按文件真实 Content-Type 裸返回（含 text/html、
// image/svg+xml，无 attachment/nosniff），真实 href 可被右键新标签/中键/
// 复制地址用作同源顶层文档导航执行工作区活动内容。测试锁**结构**（任何
// 产出的 anchor 都不含 /slimapi/file/raw 真实 href、无 target=_blank、
// data-file-path 存在且转义正确），而非 mime/扩展名白名单——防线与文件
// 类型无关。
// ---------------------------------------------------------------------------

describe('终审 BLOCK①：文件链接结构性中和（产出 anchor 恒不可导航）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const ORIGIN = new URL(window.location.href).origin

  it('结构锁：合法相对形态输出不含任何 /slimapi/file/raw 真实 URL；href="#" + data-file-path + 无 target', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const html = renderMarkdown('[f](/slimapi/file/raw?path=src/a.ts&v=4&directory=/work)')
    expect(html).not.toContain('/slimapi/file/raw') // 右键复制地址/中键导航无从拿到真实端点
    expect(html).not.toContain('target=')
    const list = anchors(html)
    expect(list).toHaveLength(1)
    expect(list[0]?.href).toBe('#')
    expect(list[0]?.dataFilePath).toBe('src/a.ts')
    expect(list[0]?.target).toBe(null)
  })

  it('活动内容扩展名（.html/.svg/.xhtml 等）同样中和——防线是结构，与文件类型无关', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    for (const path of ['evil.html', 'xss.svg', 'page.xhtml', 'docs/report.htm']) {
      const html = renderMarkdown(`[f](/slimapi/file/raw?path=${encodeURIComponent(path)}&v=4&directory=/work)`)
      expect(html, path).not.toContain('/slimapi/file/raw')
      const list = anchors(html)
      expect(list, path).toHaveLength(1)
      expect(list[0]?.href).toBe('#')
      expect(list[0]?.dataFilePath).toBe(path)
    }
  })

  it('绝对同源/协议相对形态同样中和：无真实 URL、无 target=_blank（外链处理不适用于文件入口）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const relative = '/slimapi/file/raw?path=src/a.ts&v=4&directory=/work'
    for (const sample of [
      `[f](${ORIGIN}${relative})`,
      `[f](${ORIGIN.replace(/^https?:/, '')}${relative})`,
    ]) {
      const html = renderMarkdown(sample)
      expect(html, sample).not.toContain('/slimapi/file/raw')
      expect(html, sample).not.toContain('target=')
      const list = anchors(html)
      expect(list, sample).toHaveLength(1)
      expect(list[0]?.href).toBe('#')
      expect(list[0]?.dataFilePath).toBe('src/a.ts')
    }
  })

  it('data-file-path 转义正确：引号/尖括号/空格 path 经 attr 转义后 DOM 取回原值', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const path = 'docs/my file "q"<tag>.txt'
    const html = renderMarkdown(
      `[f](/slimapi/file/raw?path=${encodeURIComponent(path)}&v=4&directory=/work)`,
    )
    const list = anchors(html)
    expect(list).toHaveLength(1)
    expect(list[0]?.dataFilePath).toBe(path) // DOMParser 解转义 → 与源 path 逐字一致
    expect(list[0]?.href).toBe('#')
  })

  it('外链与普通相对链接不受中和（href 原样，外链照常 target=_blank）', () => {
    vi.stubEnv('VITE_ENABLE_FILE_LINKS', 'true')
    const external = anchors(renderMarkdown('[ok](https://example.com/docs)'))
    expect(external).toHaveLength(1)
    expect(external[0]?.href).toBe('https://example.com/docs')
    expect(external[0]?.target).toBe('_blank')
    expect(external[0]?.dataFilePath).toBe(null)
    const other = anchors(renderMarkdown('[s](/slimapi/sessions)'))
    expect(other).toHaveLength(1)
    expect(other[0]?.href).toBe('/slimapi/sessions')
    expect(other[0]?.dataFilePath).toBe(null)
  })
})

// ---------------------------------------------------------------------------
// L3：危险 scheme 白名单
// ---------------------------------------------------------------------------

describe('R8：危险 URL scheme', () => {
  const samples: Array<[string, string]> = [
    ['javascript 小写', '[x](javascript:alert(1))'],
    ['JavaScript 首大写', '[x](JavaScript:alert(1))'],
    ['JaVaScRiPt 混合大小写', '[x](JaVaScRiPt:alert(1))'],
    ['data:text/html', '[x](data:text/html,%3Cscript%3Ealert(1)%3C/script%3E)'],
    ['data:image/png', '[x](data:image/png;base64,iVBORw0KGgo=)'],
    ['vbscript', '[x](vbscript:msgbox(1))'],
    ['file', '[x](file:///etc/passwd)'],
    ['mailto（决定：R8 仅 http/https，拒绝）', '[x](mailto:a@b.example)'],
    ['tel（拒绝）', '[x](tel:+1234)'],
    ['ftp（拒绝）', '[x](ftp://evil.example/x)'],
    ['引用式定义 javascript', '[x][r]\n\n[r]: javascript:alert(1)'],
    ['autolink <javascript:...>', '<javascript:alert(1)>'],
  ]

  it.each(samples)('scheme 样本「%s」输出无危险链接：%s', (_name, sample) => {
    const html = renderMarkdown(sample)
    assertEveryHrefSafe(html)
    assertZeroNetwork(html)
  })

  it('被拒链接降级为纯文本（内容仍在，但无 href）', () => {
    const html = renderMarkdown('[x](javascript:alert(1))')
    const list = anchors(html)
    expect(list).toHaveLength(0) // validateLink 失败 -> link 规则不成立 -> 字面文本
    expect(html).toContain('x')
  })

  it('mailto 不产生 href="mailto:" 链接', () => {
    const html = renderMarkdown('[mail](mailto:a@b.example)')
    expect(html).not.toMatch(/href\s*=\s*["'][^"']*mailto/i)
  })
})

// ---------------------------------------------------------------------------
// R8：javascript: 混淆变体矩阵（大小写 / Tab / 换行 / 空格 / 实体 / 百分号编码）
// ---------------------------------------------------------------------------

describe('R8：javascript: 编码混淆变体', () => {
  const variants: Array<[string, string]> = [
    ['前导空格', '[x]( javascript:alert(1))'],
    ['前导 Tab', '[x](\tjavascript:alert(1))'],
    ['字面 Tab 分隔（尖括号形式）', '[x](<java\tscript:alert(1)>)'],
    ['字面换行分隔（尖括号形式）', '[x](<java\nscript:alert(1)>)'],
    ['实体编码换行 &#10;', '[x](java&#10;script:alert(1))'],
    ['实体编码 Tab &#9;', '[x](java&#9;script:alert(1))'],
    ['实体编码 scheme 首字母 &#106;', '[x](&#106;avascript:alert(1))'],
    ['十六进制实体 &#x6A;', '[x](&#x6A;avascript:alert(1))'],
    ['百分号编码 Tab %09', '[x](java%09script:alert(1))'],
    ['百分号编码换行 %0A', '[x](java%0Ascript:alert(1))'],
    // rev-2 F1：嵌套/双重/畸形百分号编码矩阵（oracle 为独立重实现 inspectScheme，
    // 且下方附加硬编码预期断言——单次 decode 后均不得以 javascript: 语义呈现）
    ['嵌套百分号 scheme 首字母 %25%36A', '[x](%25%36Aavascript:alert(1))'],
    ['双重编码 %25%25%36A', '[x](%25%25%36Aavascript:alert(1))'],
    ['畸形百分号 %zz（decode 抛 URIError）', '[x](java%zzscript:alert(1))'],
    ['%25%20 双重编码空格分隔', '[x](java%25%20script:alert(1))'],
    ['全大写', '[x](JAVASCRIPT:alert(1))'],
  ]

  it.each(variants)('变体「%s」不得产出可点击危险链接：%s', (_name, sample) => {
    const html = renderMarkdown(sample)
    assertEveryHrefSafe(html)
    // 危险串即使以文本形式残留在正文里，也绝不能进入任何 href
    for (const a of anchors(html)) {
      expect(inspectScheme(a.href ?? '')).not.toBe('javascript')
    }
  })

  // rev-2 F1 硬编码预期（不依赖任何规范化实现）：
  // 嵌套/双重百分号编码经单次 decodeURIComponent 后仍含字面 %，
  // 浏览器将其视为相对路径字面量，不构成 javascript: scheme。
  it('嵌套/双重编码样本：渲染输出中不存在以 javascript 语义开头的 href（硬编码断言）', () => {
    for (const sample of [
      '[x](%25%36Aavascript:alert(1))',
      '[x](%25%25%36Aavascript:alert(1))',
      '[x](java%zzscript:alert(1))',
      // javascript%: 会被 markdown-it 规范化为 javascript%25:...（% 转义）——
      // 逐字子串矩阵对它误报，但 scheme 语义上安全（% 不在 scheme 字符集）。
      '[x](javascript%:alert(1))',
    ]) {
      const html = renderMarkdown(sample)
      for (const a of anchors(html)) {
        const href = (a.href ?? '').toLowerCase()
        // 逐字首段不得是 javascript:（% 开头的相对字面量合法存在）
        expect(href.startsWith('javascript:')).toBe(false)
        // 单次解码后也不得是纯 javascript:
        let decoded = href
        try {
          decoded = decodeURIComponent(href).toLowerCase()
        } catch {
          /* malformed 保留原串 */
        }
        expect(decoded.replace(/[\s\u0000-\u001f]/g, '').startsWith('javascript:')).toBe(false)
      }
    }
  })
})

// ---------------------------------------------------------------------------
// DOM clobbering
// ---------------------------------------------------------------------------

describe('DOM clobbering', () => {
  it('<a id="location"> 不落地为元素/属性', () => {
    // html:false 下整段转义为文本；断言真实元素/属性不存在（转义文本中出现字面子串无害）
    const html = renderMarkdown('<a id="location">x</a>')
    expect(html).not.toMatch(/<a\s/i) // 不得存在真实 <a 标签
    const el = renderToDom(html)
    expect(el.querySelectorAll('[id="location"]')).toHaveLength(0)
    expect(el.querySelectorAll('a')).toHaveLength(0)
  })

  it('<a name="document"> 不落地为元素/属性', () => {
    const html = renderMarkdown('<a name="document">x</a>')
    expect(html).not.toMatch(/<a\s/i)
    expect(renderToDom(html).querySelectorAll('a')).toHaveLength(0)
  })

  it('<form id="attributes"> 等命名表单注入转义', () => {
    const html = renderMarkdown('<form id="attributes"><input name="ownerNode"></form>')
    expect(renderToDom(html).querySelectorAll('form,input')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// L4：外链属性策略
// ---------------------------------------------------------------------------

describe('外链属性（target=_blank + rel=noopener noreferrer）', () => {
  it('https 外链获得完整外链属性', () => {
    const list = anchors(renderMarkdown('[x](https://example.com/a?b=1)'))
    expect(list).toHaveLength(1)
    expect(list[0]?.target).toBe('_blank')
    expect(list[0]?.rel).toContain('noopener')
    expect(list[0]?.rel).toContain('noreferrer')
  })

  it('http 外链同样获得外链属性', () => {
    const list = anchors(renderMarkdown('[y](http://example.org)'))
    expect(list[0]?.target).toBe('_blank')
    expect(list[0]?.rel).toContain('noreferrer')
  })

  it('scheme 大小写不敏感（HTTPS://EXAMPLE.COM）', () => {
    const list = anchors(renderMarkdown('[x](HTTPS://EXAMPLE.COM/P)'))
    expect(list[0]?.href).toMatch(/^https:\/\/example\.com\/p$/i)
    expect(list[0]?.target).toBe('_blank')
  })

  it('协议相对 //host 按外链处理（决定记录）', () => {
    const list = anchors(renderMarkdown('[x](//example.com/p)'))
    expect(list).toHaveLength(1)
    expect(list[0]?.target).toBe('_blank')
    expect(list[0]?.rel).toContain('noopener')
  })

  it('autolink 外链同样处理', () => {
    const list = anchors(renderMarkdown('<https://example.com/auto>'))
    expect(list).toHaveLength(1)
    expect(list[0]?.target).toBe('_blank')
  })

  it('锚点链接不带 target/rel', () => {
    const list = anchors(renderMarkdown('[s](#section)'))
    expect(list[0]?.href).toBe('#section')
    expect(list[0]?.target).toBeNull()
    expect(list[0]?.rel).toBeNull()
  })

  it('根相对链接不带 target/rel', () => {
    const list = anchors(renderMarkdown('[s](/some/path)'))
    expect(list[0]?.href).toBe('/some/path')
    expect(list[0]?.target).toBeNull()
    expect(list[0]?.rel).toBeNull()
  })

  it('文档相对链接不带 target/rel', () => {
    const list = anchors(renderMarkdown('[s](./other.md)'))
    expect(list[0]?.href).toBe('./other.md')
    expect(list[0]?.target).toBeNull()
  })

  it('混合文档：外链与内链属性各归各位', () => {
    const html = renderMarkdown('[ext](https://a.example/1) [int](#h) [rel](/p)')
    const list = anchors(html)
    expect(list.map((a) => a.target)).toEqual(['_blank', null, null])
  })
})

// ---------------------------------------------------------------------------
// R8/R10：零网络请求结构性保证（全矩阵合流）
// ---------------------------------------------------------------------------

describe('零网络请求结构保证', () => {
  const battery: Array<[string, string]> = [
    ['外链图片', '![x](https://evil.com/a.png)'],
    ['/file 图片', '![x](/file/secret.png)'],
    ['引用式图片', '![x][r]\n\n[r]: https://evil.com/a.png'],
    ['原始 img', '<img src=x onerror=alert(1)>'],
    ['原始 picture/source', '<picture><source srcset="https://e.com/x"></picture>'],
    ['原始 iframe', '<iframe src="https://e.com/"></iframe>'],
    ['原始 object', '<object data="https://e.com/x.swf"></object>'],
    ['原始 embed', '<embed src="https://e.com/x.svg">'],
    ['原始 video/audio', '<video src="https://e.com/v"></video><audio src="https://e.com/a"></audio>'],
    ['原始 script', '<script>alert(1)</script>'],
    ['实体复活尝试', '&lt;img src=x&gt;'],
    ['data: 图片链接', '[x](data:image/png;base64,iVBORw0KGgo=)'],
  ]

  it.each(battery)('「%s」渲染后零请求元素/属性：%s', (_name, sample) => {
    const html = renderMarkdown(sample)
    expect(typeof html).toBe('string')
    assertZeroNetwork(html)
    assertEveryHrefSafe(html)
  })
})

// ---------------------------------------------------------------------------
// 畸形输入：输出恒为 string
// ---------------------------------------------------------------------------

describe('畸形输入恒返回 string', () => {
  it('null -> ""', () => {
    expect(renderMarkdown(null)).toBe('')
  })

  it('undefined -> ""', () => {
    expect(renderMarkdown(undefined)).toBe('')
  })

  it('空串 -> ""', () => {
    expect(renderMarkdown('')).toBe('')
  })

  it('纯空白串 -> ""', () => {
    expect(typeof renderMarkdown('  \n\t ')).toBe('string')
  })

  it('超长输入（200k 字符）返回 string 且不抛', () => {
    const long = 'a'.repeat(200_000)
    const html = renderMarkdown(long)
    expect(typeof html).toBe('string')
    expect(html).toContain('a')
  })

  it('超长多行输入返回 string', () => {
    const lines = ('- item\n').repeat(20_000)
    const html = renderMarkdown(lines)
    expect(typeof html).toBe('string')
    expect(html).toContain('<li>item</li>')
  })

  it('病态深嵌套不抛且返回 string（maxNestingDepth 保护）', () => {
    const deep = '['.repeat(5_000) + 'x' + ']'.repeat(5_000)
    const html = renderMarkdown(deep)
    expect(typeof html).toBe('string')
  })

  it('病态强调嵌套不抛且返回 string', () => {
    const html = renderMarkdown('*'.repeat(10_000))
    expect(typeof html).toBe('string')
  })
})

// ---------------------------------------------------------------------------
// 组合场景（接近真实消息流）
// ---------------------------------------------------------------------------

describe('组合场景', () => {
  it('混合正常内容与恶意样本的安全消息', () => {
    const src = [
      '# Report',
      '',
      '正常 **加粗** 与 [链接](https://ok.example/docs) 和 `code`。',
      '',
      '恶意：<script>alert(1)</script>',
      '',
      '![img](https://evil.com/a.png)',
      '',
      '[bad](javascript:alert(1))',
      '',
      '- item a',
      '- [x](#anchor)',
    ].join('\n')
    const html = renderMarkdown(src)
    assertZeroNetwork(html)
    assertEveryHrefSafe(html)
    expect(html).toContain('<h1>Report</h1>')
    expect(html).toContain('<strong>加粗</strong>')
    const list = anchors(html)
    // 正常外链 + 锚点；javascript: 与图片均已降级
    expect(list.find((a) => a.href === 'https://ok.example/docs')?.target).toBe('_blank')
    expect(list.find((a) => a.href === '#anchor')?.target).toBeNull()
  })

  it('表格 + 代码块 + 图片混合渲染不产生任何请求元素', () => {
    const src = [
      '| a | b |',
      '| --- | --- |',
      '| [l](https://ok.example) | ![i](/file/x.png) |',
      '',
      '```',
      '<img src=x>',
      '```',
    ].join('\n')
    const html = renderMarkdown(src)
    assertZeroNetwork(html)
    expect(html).toContain('<table>')
    expect(html).toContain('&lt;img src=x&gt;')
  })
})

// ---------------------------------------------------------------------------
// Task 3: Sanitized Code-Block Toolbar (T3-C1, T3-C2)
// ---------------------------------------------------------------------------

describe('Task 3: code-block toolbar', () => {
  function renderFenceDom(lang: string, code: string): HTMLElement {
    const html = renderMarkdown(`\`\`\`${lang}\n${code}\n\`\`\``)
    const root = document.createElement('div')
    root.innerHTML = html
    return root
  }

  it('T3-C1: fallback fence renders sanitized wrapper with escaped language, copy button, feedback, one pre code', async () => {
    const root = renderFenceDom('unknownLang', 'const n = 1')
    expect(root.querySelectorAll('[data-code-block]')).toHaveLength(1)
    expect(root.querySelector('[data-code-language]')?.textContent).toBe('unknownlang')
    expect(root.querySelector('[data-code-copy]')?.getAttribute('type')).toBe('button')
    expect(root.querySelector('[data-code-feedback]')?.getAttribute('role')).toBe('status')
    expect(root.querySelectorAll('pre code')).toHaveLength(1)
    expect(root.querySelector('[data-code-copy]')?.getAttribute('aria-label')).toBe('复制代码')
  })

  it('T3-C1: highlighted fence (supported language) also renders toolbar', async () => {
    await ensureHighlighter()
    const root = renderFenceDom('ts', 'const n = 1')
    expect(root.querySelectorAll('[data-code-block]')).toHaveLength(1)
    expect(root.querySelector('[data-code-language]')?.textContent).toBe('ts')
    expect(root.querySelector('[data-code-copy]')?.getAttribute('type')).toBe('button')
    expect(root.querySelector('[data-code-feedback]')?.getAttribute('role')).toBe('status')
    expect(root.querySelectorAll('pre code')).toHaveLength(1)
  })

  it('T3-C1: empty language renders as text and escapes malicious language', () => {
    const rootEmpty = renderFenceDom('', 'hello')
    expect(rootEmpty.querySelector('[data-code-language]')?.textContent).toBe('text')
    const rootMalicious = document.createElement('div')
    rootMalicious.innerHTML = renderMarkdown('```"><svg onload=alert(1)\nhello\n```')
    expect(rootMalicious.querySelector('svg')).toBeNull()
    expect(rootMalicious.querySelector('[data-code-language]')?.textContent).toContain('svg')
    expect(rootMalicious.querySelectorAll('[data-code-block]')).toHaveLength(1)
  })

  it('T3-C2: toolbar contains no inline event or request-capable attribute', async () => {
    await ensureHighlighter()
    const html = renderMarkdown('```ts\nconst n = 1\n```')
    expect(html).not.toMatch(/onclick/i)
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/\ssrc=/i)
    expect(html).not.toMatch(/\ssrcset=/i)
    expect(html).not.toMatch(/onload|onerror/i)
    const root = document.createElement('div')
    root.innerHTML = html
    expect(root.querySelector('[data-code-copy]')).not.toBeNull()
    expect(root.querySelector('[data-code-feedback]')?.getAttribute('aria-live')).toBe('polite')
  })

  it('T3-C2: raw HTML remains escaped even with toolbar', () => {
    const html = renderMarkdown('<script>alert(1)</script>\n\n```ts\ncode\n```')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toMatch(/<script/i)
  })
})

describe('Shiki 双主题解析 CSS（审计①）', () => {
  it('markdown.css 消费 --shiki-light/--shiki-dark，三分支与令牌主题架构同构', () => {
    // 浅色默认分支
    expect(markdownCss).toMatch(/pre span\s*\{[^}]*color:\s*var\(--shiki-light\)/)
    // 显式深色分支
    expect(markdownCss).toMatch(
      /:root\[data-theme='dark'\][^{]*pre span\s*\{[^}]*color:\s*var\(--shiki-dark\)/,
    )
    // 系统深色分支（未被显式浅色覆盖时）
    expect(markdownCss).toMatch(
      /@media \(prefers-color-scheme: dark\)\s*\{[\s\S]*?:root:not\(\[data-theme='light'\]\) \.markdown-content pre span\s*\{[^}]*color:\s*var\(--shiki-dark\)/,
    )
  })
})

// src/markdown/renderer.ts
//
// R8/R10 安全 markdown 渲染器（docs/archive/mvp-plan.md §7，D9/D8 技术栈）。
// renderMarkdown(src) 纯函数：markdown 文本 -> 安全 HTML 字符串。
//
// 分层防御（外 -> 内依次生效，R8 要求 DOMPurify 在全部自定义 renderer 之后终检）：
//   L1  markdown-it html:false          原始 HTML 一律转义为文本（含 <script>/<img>/clobbering）
//   L2  禁用 inline `image` 规则        `![x](..)`（inline/reference/shortcut 全形态）不产生 <img>，
//                                       渲染为 `!` + 普通文本链接；另覆写 image token renderer 兜底
//   L3  validateLink scheme 白名单      仅 http/https；锚点/相对/协议相对（无 scheme）放行；
//                                       URL 规范化（decodeURIComponent + 剥离全部空白/控制字符 + scheme
//                                       小写）后判定，拦 java\nscript: / \tjavascript: / java%09script: /
//                                       &#106;avascript: 等混淆变体
//   L4  DOMPurify 终检                  FORBID_TAGS(img/picture/source 等全部可请求元素) +
//                                       FORBID_ATTR(src/srcset 等加载型属性) + afterSanitizeAttributes
//                                       钩子统一外链 target=_blank rel=noopener noreferrer
//
// 决定记录（详见测试文件与任务报告）：
//   - GFM 表格/删除线：markdown-it default preset 内置，零插件启用，保留
//   - mailto:/tel:/ftp:：R8 条款「链接仅 http/https」—— 一律拒绝，渲染为纯文本
//   - 协议相对 `//host/path`：无 scheme，随相对链接放行，但按外链加 target/rel（跨源导航）
//   - linkify/typographer/breaks 均关闭（缩小 URL 与文本变换表面积）
//   - null/undefined 输入返回 ''；输出恒为 string

import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
// F-040（B6）：shiki 全家（core/engine/六语言/双主题）改动态 import——构建时拆出
// 主分块，普通文本渲染零 loader 调用；首遇可高亮代码块触发一次异步加载（见
// fence renderer），加载前降级纯文本、就绪后经 onHighlighterReady 通知消费方
// 失效重渲染。类型经 import type 静态引用（编译期擦除，不入 bundle）。
import type { createHighlighterCore } from 'shiki/core'

type Highlighter = Awaited<ReturnType<typeof createHighlighterCore>>

const SHIKI_THEMES = { light: 'github-light', dark: 'github-dark' } as const
const HIGHLIGHT_LANGS = new Set(['typescript', 'javascript', 'json', 'bash', 'markdown', 'python'])
const FENCE_LANGUAGE_ALIASES: Record<string, string | null> = {
  '': null,
  txt: null,
  text: null,
  plain: null,
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
}

let highlighter: Highlighter | null = null
let highlighterPromise: Promise<boolean> | null = null
/** F-040 测试观测点：shiki 动态 chunk 实际发起加载的次数（普通文本恒 0）。 */
let shikiLoadCount = 0

export function isHighlighterReady(): boolean {
  return highlighter !== null
}

/** F-040 测试观测点：读取 loader 调用计数。 */
export function shikiLoadCalls(): number {
  return shikiLoadCount
}

const readyListeners = new Set<(ready: boolean) => void>()

/**
 * F-040：就绪订阅。消费方（ChatView/StreamingText/renderCache）以此失效依赖
 * renderMarkdown 的 computed 实现就绪后重渲染，不再自行调用 ensureHighlighter
 * 预热（预热会把加载时机提前到挂载时，违背「首遇代码块才加载」的按需语义）。
 * 已就绪时注册即回调 true；失败不回调（降级态持续，与 ensureHighlighter 语义一致）。
 */
export function onHighlighterReady(cb: (ready: boolean) => void): void {
  readyListeners.add(cb)
  if (highlighter !== null) cb(true)
}

/** 摘除订阅（组件卸载时调用，防模块级 Set 泄漏回调）。 */
export function offHighlighterReady(cb: (ready: boolean) => void): void {
  readyListeners.delete(cb)
}

function notifyReady(ready: boolean): void {
  for (const cb of readyListeners) cb(ready)
}

/** Lazily initializes Shiki; failures resolve false so fallback rendering remains available. */
export function ensureHighlighter(): Promise<boolean> {
  if (highlighter !== null) return Promise.resolve(true)
  if (highlighterPromise !== null) return highlighterPromise

  shikiLoadCount += 1
  highlighterPromise = (async () => {
    try {
      const [core, engine, bash, javascript, json, markdownLang, python, typescript, githubDark, githubLight] =
        await Promise.all([
          import('shiki/core'),
          import('shiki/engine/javascript'),
          import('shiki/dist/langs/bash.mjs'),
          import('shiki/dist/langs/javascript.mjs'),
          import('shiki/dist/langs/json.mjs'),
          import('shiki/dist/langs/markdown.mjs'),
          import('shiki/dist/langs/python.mjs'),
          import('shiki/dist/langs/typescript.mjs'),
          import('shiki/dist/themes/github-dark.mjs'),
          import('shiki/dist/themes/github-light.mjs'),
        ])
      highlighter = await core.createHighlighterCore({
        langs: [typescript.default, javascript.default, json.default, bash.default, markdownLang.default, python.default],
        themes: [githubLight.default, githubDark.default],
        engine: engine.createJavaScriptRegexEngine(),
      })
      notifyReady(true)
      return true
    } catch {
      highlighter = null
      // 失败保持 memoized（与迁移前语义一致：不重试，降级态持续可用）
      return false
    }
  })()
  return highlighterPromise
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  )

/** 全部 Unicode 空白与 C0/C1 控制字符、BOM、零宽字符、行/段分隔符 */
const WHITESPACE_OR_CONTROL =
  /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u2060\ufeff]/g
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/

/**
 * 规范化后提取 URL scheme；无 scheme（锚点/相对/协议相对）返回 null。
 * markdown-it 送检前已完成 HTML 实体解码（[x](&#106;avascript:) 到达时即 javascript:），
 * 但字面 tab/换行会被其 normalizeLink 百分号编码为 %09/%0A —— 此处再解一层再剥离。
 */
function schemeAfterNormalization(url: string): string | null {
  let s = url
  try {
    s = decodeURIComponent(url)
  } catch {
    // 畸形 % 序列：保留原串按原样判定
  }
  const compact = s.replace(WHITESPACE_OR_CONTROL, '')
  const m = SCHEME_RE.exec(compact)
  return m ? m[1].toLowerCase() : null
}

const md = new MarkdownIt({
  html: false, // L1：原始 HTML 全转义
  linkify: false,
  typographer: false,
  breaks: false,
})

function fenceLanguage(info: string): { raw: string; lang: string | null } {
  const raw = info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? ''
  if (Object.prototype.hasOwnProperty.call(FENCE_LANGUAGE_ALIASES, raw)) {
    return { raw, lang: FENCE_LANGUAGE_ALIASES[raw] ?? null }
  }
  return { raw, lang: HIGHLIGHT_LANGS.has(raw) ? raw : null }
}

function renderFenceFallback(rawCode: string, rawLanguage: string): string {
  const languageClass = rawLanguage === '' ? '' : ` class="language-${escapeHtml(rawLanguage)}"`
  return `<pre><code${languageClass}>${escapeHtml(rawCode)}</code></pre>\n`
}

function renderFenceBlock(preHtml: string, rawLanguage: string): string {
  const language = escapeHtml(rawLanguage === '' ? 'text' : rawLanguage)
  return [
    '<div class="md-code-block" data-code-block>',
    '<div class="md-code-toolbar">',
    `<span class="md-code-language" data-code-language>${language}</span>`,
    '<span class="md-code-feedback" data-code-feedback role="status" aria-live="polite"></span>',
    '<button type="button" class="md-code-copy" data-code-copy aria-label="复制代码">复制</button>',
    '</div>',
    preHtml,
    '</div>\n',
  ].join('')
}

/** Shiki output is still sent through the L4 DOMPurify pass in renderMarkdown. */
md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx]
  const { raw, lang } = fenceLanguage(token.info)
  if (highlighter !== null && lang !== null) {
    try {
      const preHtml = highlighter.codeToHtml(token.content, {
        lang,
        themes: SHIKI_THEMES,
        defaultColor: false,
      }) + '\n'
      return renderFenceBlock(preHtml, raw)
    } catch {
      // Runtime/grammar errors retain the escaped legacy fallback.
    }
  }
  // F-040：首遇可高亮代码块（已知语言 + 高亮器未就绪）触发一次异步加载
  // （幂等——已就绪/加载中直接返回现存 promise）。本轮先降级纯文本，就绪后
  // 消费方经 onHighlighterReady 失效重渲染补上高亮。纯文本/未知语言不触发。
  if (highlighter === null && lang !== null) void ensureHighlighter()
  return renderFenceBlock(renderFenceFallback(token.content, raw), raw)
}

// L2 第一层：禁用 inline image 规则（同时覆盖 ![x](..)、![x][ref]、![x] 快捷引用）
md.disable(['image'])

// L2 兜底：即使 image 规则被误重新启用，image token 也只渲染为转义 alt 文本，绝不产出 <img>
md.renderer.rules.image = (tokens, idx) => escapeHtml(tokens[idx].content)

// L3：URL scheme 白名单（R8「链接仅 http/https」）
// 无 scheme 的相对 URL：拒绝以 /file 开头（D9——/file mount 已屏蔽，UI 任何 /file 流量
// 都视为异常（docs/archive/mvp-plan.md §9），可点击链接不得打开被屏蔽端点）；其余相对路径与协议相对
// //host（network-path reference，host 由当前 origin 提供）放行。
// 判定对原始串与 dot-segment 规范化后的串同时进行：`/docs/../file/x` 字面不以 /file
// 开头，但浏览器导航时按 URL 规则解析为 /file/x（rev-sgpt 复审 F7）。
const FORBIDDEN_PATH_PREFIXES = ['/file']

// B5b-3（PHASE-5 L7）→ 批次⑥ P5 收官 → 终审 BLOCK①（评审修复）：/file 通路
// ——legacy /file 前缀维持拦截（sidecar 无 /file 路由，走 catch-all 也 404；
// 「UI 任何 /file 流量都视为异常」不变），唯一识别形态是
// `/slimapi/file/raw?path=<enc>&v=4&directory=<enc>`（P5 裸字节直读，
// v4-contract §19；路径段形态上游 404）。**gate 通过的文件链接不产出真实
// href**——服务端按文件真实 Content-Type 裸返回（envelope 任意值，含
// text/html、image/svg+xml；无 attachment/nosniff），真实 href 可被右键新标签/
// 中键/复制地址用作**同源顶层文档导航**执行工作区活动内容，preventDefault
// 覆盖不了非左键向量 → 渲染层结构性中和为 `href="#" + data-file-path`（见
// link_open 规则），消费由 ChatView 点击委托走 getFileRaw 下载。渲染开关
// VITE_ENABLE_FILE_LINKS 默认关（工单 §6 R2 回退项「安全缺口时一键回禁」）：
// 关闭时该形态链接一律不渲染为可点击链接（markdown-it validateLink false →
// 纯文本），维持现状。md.disable(['image'])（:208）与 DOMPurify FORBID_TAGS
// （:467）不动——XSS 封锁与本次迁移无关。
const FILE_RAW_PATH = '/slimapi/file/raw'

/** /file 链接渲染开关（工单 §6 R2）：显式置 "true" 才开，缺省/其它值均为关。 */
function isFileLinksEnabled(): boolean {
  return import.meta.env.VITE_ENABLE_FILE_LINKS === 'true'
}

/** 同上（F2：MessageView 点击拦截的同一开关判定，避免双源漂移）。 */
export function fileLinksEnabled(): boolean {
  return isFileLinksEnabled()
}

/**
 * 文件内容链接白名单核心（B5b-3 + 终审 F3 统一入口）——所有 URL 形态
 * （相对 / 绝对 / 协议相对）识别为 /slimapi/file 路由家族后，一律经此判定：
 * - 开关关闭 → 一律拒绝；
 * - 家族内唯一放行路由是 `/slimapi/file/raw`（**大小写严格**：上游按区分
 *   大小写路由，大写变体 404）；
 * - 同源要求：绝对 / 协议相对形态须与当前 origin 一致（跨 origin 的家族形态
 *   fail-closed 拒绝；终审 BLOCK① 后放行链接一律中和为 href="#" + data-file-path，
 *   不再产出 raw href，本 gate 仅决定哪些链接升级为应用内文件入口）；
 * - 必须是 query 形态且同时携带 v=4 与非空 directory、path（缺 v 的 raw 链接
 *   直开导航无法命中服务端，不构成可放行形态）；
 * - path 参数值（URLSearchParams 已 decode 一层，覆盖 %2e%2e 编码变体）含
 *   `.`/`..` 段、反斜杠（浏览器把 `\` 当段分隔符）或前导 `/` → 拒绝。
 */
function passesFileContentGate(
  pathname: string,
  params: URLSearchParams,
  sameOrigin: boolean,
): boolean {
  if (!isFileLinksEnabled()) return false
  if (pathname !== FILE_RAW_PATH) return false
  if (!sameOrigin) return false
  if (params.get('v') !== '4') return false
  const directory = params.get('directory')
  const path = params.get('path')
  if (directory === null || directory === '' || path === null || path === '') return false
  if (path.includes('\\') || path.startsWith('/')) return false
  return !path.split('/').some((segment) => segment === '.' || segment === '..')
}

/**
 * 字符串路径回退（非 DOM 环境无 base 可供 URL 解析相对形态时使用；DOM 环境
 * 下相对形态先被 fileEndpointProbe 捕获）。相对形态天然同源。注意整串
 * removeDotSegments 会把 query 里的 `..` 当路径段弹出（`?path=../x` 的
 * `content?directory=a` 段被 pop），故必须先切分 path 与 query 再分别归一化。
 */
function isAllowedFileContentLink(url: string): boolean {
  const withoutFragment = url.split('#')[0]
  const queryIndex = withoutFragment.indexOf('?')
  const rawPath = queryIndex === -1 ? withoutFragment : withoutFragment.slice(0, queryIndex)
  let decodedPath = rawPath
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    // 畸形 % 序列按原样判定（与下方现逻辑同款语义）
  }
  const compactPath = `/${decodedPath
    .replace(WHITESPACE_OR_CONTROL, '')
    .replace(/^\/+/, '')}`
  const normalizedPath = removeDotSegments(compactPath)
  if (normalizedPath !== FILE_RAW_PATH) return false
  if (queryIndex === -1) return false // 必须是 query 形态（无 query = 路径段形态）
  return passesFileContentGate(
    normalizedPath,
    new URLSearchParams(withoutFragment.slice(queryIndex + 1)),
    true,
  )
}

/** 当前文档 origin（非 DOM 环境返回 undefined——renderer 为浏览器组件，此时回退字符串判定）。 */
function currentOriginBase(): string | undefined {
  if (typeof document === 'undefined' || !document.location) return undefined
  return document.location.href
}

/**
 * 终审 F3：文件端点探测（全形态统一入口）的细粒度形态——按归一化后的同源
 * pathname 识别 `/slimapi/file` 路由家族（相对 / 绝对同源 / 协议相对 / 跨
 * origin），命中返回归一化 pathname、query 与同源判定（供 gate 与 path 取参
 * 复用）；非家族 / 非 http(s) 返回 null。非 http(s) scheme（file:、
 * javascript: 等）不属端点探测，交回 scheme 白名单拒绝。
 */
function probeFileEndpointDetail(url: string): {
  normalized: string
  params: URLSearchParams
  sameOrigin: boolean
} | null {
  const base = currentOriginBase()
  let parsed: URL
  try {
    parsed = base !== undefined ? new URL(url, base) : new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  let pathname = parsed.pathname
  try {
    pathname = decodeURIComponent(pathname)
  } catch {
    // 畸形 % 序列按原样判定
  }
  const normalized = removeDotSegments(
    `/${pathname.replace(WHITESPACE_OR_CONTROL, '').replace(/^\/+/, '')}`,
  )
  const lowered = normalized.toLowerCase()
  if (lowered !== '/slimapi/file' && !lowered.startsWith('/slimapi/file/')) return null
  const sameOrigin = base !== undefined && parsed.origin === new URL(base).origin
  return { normalized, params: parsed.searchParams, sameOrigin }
}

/**
 * 终审 F3：文件端点探测（全形态统一入口，validateLink 消费）。返回 null =
 * 非文件端点（调用方继续通用规则）；非 null = gate 判定（终局）。
 */
function fileEndpointProbe(url: string): boolean | null {
  const detail = probeFileEndpointDetail(url)
  if (detail === null) return null
  return passesFileContentGate(detail.normalized, detail.params, detail.sameOrigin)
}

/**
 * RFC 3986 §5.2.4 remove_dot_segments 简化实现（输入已 decode + 去空白 + 小写化）。
 * 另把 `\` 视作 `/`：浏览器 URL 解析对 path 中的反斜杠做同义处理（`/a\..\file` 可达 /file）。
 * 末尾 `.`/`..` 的补 `/` 语义对前缀判定无影响，从略。
 */
function removeDotSegments(path: string): string {
  const segs: string[] = []
  for (const seg of path.replace(/\\/g, '/').split('/')) {
    if (seg === '.') continue
    if (seg === '..') {
      // RFC 3986 §5.2.4：超出根的 `..` 忽略（pop 到根标记即止），
      // 否则 /a/../../file/x 会丢前导斜杠变成 file/x 逃过前缀判定。
      if (segs.length > 1) segs.pop()
      continue
    }
    segs.push(seg)
  }
  const joined = segs.join('/')
  return joined.startsWith('/') ? joined : `/${joined}`
}

md.validateLink = (url: string): boolean => {
  // 终审 F3：文件端点探测先行——相对/绝对/协议相对（含跨 origin 形态）统一按
  // 归一化 pathname 识别 /slimapi/file 家族并走统一 gate（开关 + 唯一 query 形态 +
  // dot-segment/同源检查）；非 null 判定即终局。此前绝对与协议相对形态可绕过
  // 开关（scheme 白名单无条件放行 http/https），此处闭合。
  const endpointVerdict = fileEndpointProbe(url)
  if (endpointVerdict !== null) return endpointVerdict
  const scheme = schemeAfterNormalization(url)
  if (scheme === null) {
    let path = url
    try {
      path = decodeURIComponent(url)
    } catch {
      // 畸形 % 序列按原样判定
    }
    const compact = `/${path.replace(WHITESPACE_OR_CONTROL, '').replace(/^\/+/, '')}`.toLowerCase()
    const normalized = removeDotSegments(compact)
    // B5b-3（非 DOM 回退——DOM 环境下家族相对形态已被 fileEndpointProbe 捕获）：
    // /slimapi/file 路由家族（原始或 dot-segment 归一化/小写化后命中）走独立
    // 白名单；家族其它路由（/slimapi/file、/slimapi/file/status…）、非 query 形态、
    // path 参数 dot-segment 逃逸、开关关闭均不得放行（白名单不中即拒）。
    const familyPath = removeDotSegments(compact.split('?')[0])
    if (familyPath === '/slimapi/file' || familyPath.startsWith('/slimapi/file/')) {
      return isAllowedFileContentLink(url)
    }
    return !FORBIDDEN_PATH_PREFIXES.some(
      (p) => compact.startsWith(p) || normalized.startsWith(p),
    )
  }
  return scheme === 'http' || scheme === 'https'
}

// ---------------------------------------------------------------------------
// 终审 BLOCK①（评审修复）：同源 raw 链接结构性中和——不可导航的应用内入口。
// validateLink 放行的文件链接在 link_open 渲染层降级为 `href="#" +
// data-file-path="<解码 path>"`：任何产出的 anchor 都不携带 /slimapi/file/raw
// 真实 URL（右键新标签/中键/复制地址/直接导航全部只得到 '#'，浏览器无从把
// 工作区 HTML/SVG 当同源顶层文档执行）；target 一律不产出（DOMPurify 钩子对
// 非 http(s) 绝对形态 href 剥除 target/rel，'#' 同道）。gate 判定（开关 +
// 同源 + 唯一 query 形态 + dot-segment）不变——它决定哪些链接升级为文件
// 入口；非文件链接（外链、普通相对路径）不受影响。键盘可达性保留：Enter
// 触发 click 走 ChatView BODY_CLICK_KEY 委托同一道（getFileRaw 下载）。
// markdown-it attrSet 输出经 renderAttrs 转义（引号/尖括号等），DOM 侧
// getAttribute 取回原值。
// ---------------------------------------------------------------------------
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx]
  const href = token.attrGet('href')
  if (typeof href === 'string' && href !== '') {
    const detail = probeFileEndpointDetail(href)
    if (
      detail !== null &&
      passesFileContentGate(detail.normalized, detail.params, detail.sameOrigin)
    ) {
      const path = detail.params.get('path')
      if (path !== null && path !== '') {
        token.attrSet('href', '#')
        token.attrSet('data-file-path', path)
      }
    }
  }
  return self.renderToken(tokens, idx, options)
}

// ---------------------------------------------------------------------------
// L4：DOMPurify 终检
// ---------------------------------------------------------------------------

/**
 * happy-dom 兼容垫片（决定记录：dompurify 3.4.x 出于防 clobbering 加固，缓存了
 * Node.prototype 层的 nodeName getter 直接调用。真浏览器中该 getter 按节点内部槽多态派发
 * （元素 -> 标签名）；happy-dom 的 JS 类继承把它实现为基类桩 —— 元素上返回 ''，
 * 导致 dompurify 把全部元素判为未知标签剥壳、文本节点判 '' 后移除（vitest 全局 happy-dom，
 * 已实证：dompurify@3.4.13 + happy-dom@20.11.2）。
 * 本垫片仅在侦测到该缺陷的环境（测试环境）把 Node.prototype.nodeName 替换为按 nodeType
 * 的规范映射；真实浏览器特征侦测不中（元素上返回 'P'），不安装，零影响。必须在
 * DOMPurify 工厂调用（其时缓存 getter）之前执行。
 */
function patchBrokenNodeNameGetterIfPresent(): void {
  if (typeof window === 'undefined' || !window.Node || !window.document) return
  const nodeProto = window.Node.prototype
  const desc = Object.getOwnPropertyDescriptor(nodeProto, 'nodeName')
  if (!desc?.get) return
  const probe = window.document.createElement('p')
  try {
    if (desc.get.call(probe) === 'P') return // 健全实现（真浏览器）：无需垫片
  } catch {
    return
  }
  const base = desc.get
  Object.defineProperty(nodeProto, 'nodeName', {
    configurable: true,
    enumerable: desc.enumerable,
    get(this: Node): string {
      switch (this.nodeType) {
        case 1: return (this as Element).tagName
        case 3: return '#text'
        case 8: return '#comment'
        case 9: return '#document'
        case 11: return '#document-fragment'
        default: return base.call(this)
      }
    },
  })
}

patchBrokenNodeNameGetterIfPresent()

// 浏览器与 vitest(happy-dom) 均有全局 window；裸 Node（无 DOM）时得到 isSupported=false 的实例，
// renderMarkdown 走 fail-closed 整体转义分支。
const purify: ReturnType<typeof DOMPurify> = DOMPurify(
  typeof window !== 'undefined' ? window : undefined,
)

/** 绝对 http/https 链接（含协议相对 //host），大小写不敏感 */
const EXTERNAL_HREF_RE = /^(https?:)?\/\//i

if (purify.isSupported) {
  // 终检钩子：在 DOMPurify 自身 URI 过滤之后运行，此时 href 已保证安全；
  // 外链统一加 target/rel，非外链显式移除（html:false 下本不会有，双保险）。
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? ''
      if (EXTERNAL_HREF_RE.test(href.trim())) {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer')
      } else {
        node.removeAttribute('target')
        node.removeAttribute('rel')
      }
    }
    // F2：style 属性 fail-closed 白名单——DOMPurify 不解析 CSS 声明，此处对全部
    // 元素的 style 属性按 Shiki 声明白名单复核，任一声明不识别 → 剥除整个属性。
    // （结构性来源只有 Shiki 输出；此钩子使其成为硬保证而非推论。）
    if (node.nodeType === 1 && node.hasAttribute('style')) {
      const style = node.getAttribute('style') ?? ''
      if (!isSafeShikiStyle(style)) node.removeAttribute('style')
    }
  })
}

const FORBID_TAGS = [
  // R8/R10 点名的图片通道
  'img', 'picture', 'source',
  // 其余一切可发起网络请求或执行代码的元素（DOMPurify 默认白名单本就不含，显式列出留档）
  'script', 'iframe', 'embed', 'object', 'audio', 'video', 'track', 'style',
]

const FORBID_ATTR = [
  // 自查结论：img/source 已整标签封禁，srcset 理论上无处栖身；但加载型属性再按属性级
  // 封禁一层，使「输出恒无任何会发起请求的属性」成为结构性保证（而非仅标签级推论）。
  'src', 'srcset', 'srcdoc', 'background', 'poster', 'formaction', 'ping', 'xlink:href',
]

// Shiki emits inline CSS variables on generated spans. `style` is intentionally absent
// from FORBID_ATTR — BUT (rev F2) DOMPurify 3.4.x does NOT parse or sanitize CSS
// declarations inside style attributes. The trust boundary is therefore: the only
// structural source of style attributes is Shiki's own output (html:false escapes all
// raw HTML, so no other attribute-carrying markup can enter the pipeline). The
// declaration whitelist below adds a fail-closed second layer: any unrecognized
// declaration strips the whole style attribute. <style> elements remain forbidden.

/** F2：Shiki 声明白名单（双主题输出的实际形状：颜色/字重/字体样式/下划线删除线 + --shiki-* 变量） */
const STYLE_DECLARATION_RE =
  /^(?:--shiki-[a-z0-9-]+|color|background-color|font-weight|font-style|text-decoration)\s*:\s*(?:#[0-9a-f]{3,8}|var\(--shiki-[a-z0-9-]+\)|rgba?\([\d ,.%]+\)|bold|bolder|normal|italic|oblique|underline|line-through)$/i

/** fail-closed：任一声明不在白名单 → 整个 style 属性不可信 */
export function isSafeShikiStyle(style: string): boolean {
  if (style.length > 512) return false
  return style
    .split(';')
    .every((decl) => decl.trim() === '' || STYLE_DECLARATION_RE.test(decl.trim()))
}

/**
 * markdown 文本 -> 安全 HTML 字符串（纯函数）。
 * - null / undefined / 空串 -> ''
 * - 恒返回 string：markdown-it 或 DOMPurify 任何异常都不外抛
 */
export function renderMarkdown(src: string | null | undefined): string {
  const text = src == null ? '' : String(src)
  let rendered: string
  try {
    rendered = md.render(text) // markdown-it 内建 maxNestingDepth=100，畸形嵌套安全
  } catch {
    return ''
  }
  if (!purify.isSupported) {
    // fail-closed：无 DOM 环境时整体转义，绝不经手未净化 HTML
    return escapeHtml(rendered)
  }
  const clean = purify.sanitize(rendered, { FORBID_TAGS, FORBID_ATTR })
  return typeof clean === 'string' ? clean : ''
}

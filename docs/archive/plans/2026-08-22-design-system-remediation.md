> **[ARCHIVED @ 2026-08-23]** 设计体系整改实施方案（6 批次已落地）。原路径 docs/ocmar/plans/2026-08-22-design-system-remediation.md。
# 设计体系整改实施方案（Design System Remediation）

> **For agentic workers:** REQUIRED SUB-SKILL: Use ocmar-subagent-driven-development (recommended) or ocmar-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 消除 2026-08-22 设计体系审计（`docs/archive/design-audit-2026-08-22.md`）确认的全部 12 项问题（①-⑫，其中 ⑫ 渐进收敛项部分豁免），按 6 个批次落地。

**Architecture:** 纯 CSS 令牌层修补（R1）→ 主题切换器激活既有三块令牌架构（R2）→ 目录色板浅色前景变体 + composer 可及性（R3）→ 问询卡族令牌化与共享层（R4）→ locale 统一 zh-CN（R5）→ 全局工具类与散装收敛（R6）。不引入任何运行时依赖，不动 v4 协议层。

**Tech Stack:** Vue 3 SFC + scoped CSS、Vite、vitest（happy-dom）。无新库。

## Global Constraints

- 每个任务完成后 `pnpm test` 必须全绿、`pnpm build` 必须通过（build 即部署，AGENTS.md 约定）。
- CSP 约束：禁止新增 inline `<script>`/`<style>` 元素；`:style` 绑定与 CSSOM 写入（`el.style.x = y`）不受限。
- 主题架构不变式：显式块 `[data-theme='dark']` 恒压 media 块；三块 49 个颜色令牌名逐行对齐。
- 禁止引入第二套色板/字号/间距刻度；一切新值先入 `src/style.css` 令牌。
- 本方案执行期间不 commit（除非用户显式要求）。
- 所有行号均已按 2026-08-22 工作区核对；后续提交若造成漂移，必须用本方案给出的 selector、函数签名或声明字面量精确定位，禁止凭相邻行号猜改。

## oracle 美学护栏（裁决 B1-B8，执行批次必须遵守）

1. **密度取向：宁松勿挤**——令牌取整一律向松（6.4→8 而非 →4）；呼吸感优先于信息密度。
2. **动效边界**：transition 属性仅限 `color/background-color/border-color/transform/opacity`；时长 ≤`--dur-slow`(300ms)；keyframes 全库仅 `spin`/`menu-enter`，新增入场动画需单独立项；`:active` 缩放仅 composer 圆钮一处，禁止扩散。
3. **色彩克制**：语义色只表达状态；目录 16 色只以 accent/glyph/≤20% 混合底三种形态出现，永不大面积实底；hover/active 对比度只允许变好。
4. **焦点唯一形态**：一切可交互元素焦点 = `box-shadow: 0 0 0 2px var(--focus-ring-color)`；不得私造 outline 样式。
5. **层级靠表面不靠阴影**：常规分层用 `--surface-c-*` + 1px outline-variant；阴影保留给「浮起/浮层」两档。
6. **中文排版纪律**：数字/时间/ID 新组件强制 tabular-nums；紧凑槽短单位、正文全称；不再追加第三套字体渲染规则。
7. **令牌先行、组件零字面量**：新视觉值（含 `--composer-accent-default`、`--pane-child-indent`）先入 style.css 令牌区并写语义注释；scoped 出现 px/rem 字面量即回归。
8. **三态 parity 冒烟**：凡触碰颜色/表面的任务，冒烟覆盖 light / dark / auto+系统深色三态，不接受「双主题」口径。

## 批次依赖

- R1 完全独立，可立即执行；R1.1 的手动三主题冒烟可在 R2 完成后使用 UI 切换器执行，也可先用 DevTools 精确设置 `data-theme`。
- R2 内部严格 `R2.1 → R2.2`；R2 不依赖 R1。
- R3 内部先执行 R3.1，再执行 R3.2/R3.3；R3 的浅/深色视觉验收放在 R2.2 后。
- R4.1 在 R3.3 后执行（两者都改 `ChatComposer.vue`），避免并行冲突。
- R5 与 R1-R4 逻辑独立；但 R5.2 必须先于 R6.1（两者都改 `ProviderErrorCard.vue`）。
- R6 按任务号串行执行；启动 R6 前须完成 R3.2、R4.1、R5.2，确保 ContextTab/SessionRow、QuestionCard/ChatComposer、ProviderErrorCard 的前序改动已落盘。

---

## 批次 R1 — 立即修复（P0/P2/P5 快改）

### Task R1.1: Shiki 双主题解析 CSS（审计①，P0 功能性缺陷）

**Files:**
- Modify: `src/styles/markdown.css`（文件末尾追加）
- Test: `src/markdown/renderer.test.ts`（追加源码正则断言）

**背景:** `src/markdown/renderer.ts:35` 定义 `SHIKI_THEMES = { light: 'github-light', dark: 'github-dark' }`，`:193-194` 将它传给 `codeToHtml()` 且设置 `defaultColor: false`；`:486-488` 已允许 `--shiki-light*` / `--shiki-dark*` style 属性。Shiki 因此只输出主题 CSS 变量、不输出固定 `color`，而当前 `src/styles/markdown.css:1-136` 没有消费规则，导致两种主题下代码高亮退化为继承单色。未定义变量使声明无效并回退继承，降级安全。

**Acceptance Criteria:**
- `R1.1-C1`: renderer.test.ts 新增测试通过：markdown.css 源码同时包含 `--shiki-light` 与 `--shiki-dark` 消费规则、`[data-theme='dark']` 分支、`prefers-color-scheme: dark` 分支。
- `R1.1-C2`: `pnpm test` 全绿；`pnpm build` 通过。
- `R1.1-C3`（手动冒烟）: build 后分别在浅色/深色/系统深色下查看任意代码块消息，token 着色可见且随主题切换。若深色代码块整体发闷（oracle 风险 C3：github-dark 调色板按 #0d1117 深底调校，落在 #2c2c2c 系中性灰底上暗红/暗橙类 token 偏弱），正确修法是调消费端背景令牌（.md-code-block pre 背景），**禁止**消费 `--shiki-dark-bg` 把 GitHub 底色引入表面体系。

- [ ] **Step 1: 写失败测试**（`src/markdown/renderer.test.ts` 追加）

```ts
import markdownCss from '../styles/markdown.css?raw'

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
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm vitest run src/markdown/renderer.test.ts`
Expected: FAIL（markdown.css 无 `--shiki` 消费）

- [ ] **Step 3: markdown.css 末尾追加解析规则**

```css
/* ---- Shiki 双主题解析（审计①）--------------------------------------------
 * renderer.ts defaultColor:false → token 颜色只输出 --shiki-light/--shiki-dark
 * 变量。此处补齐消费端：浅色=默认；显式深色=[data-theme='dark']；
 * 系统深色=media（未被显式浅色覆盖）。未定义变量 → 声明无效 → 继承，安全。
 * pre 背景保持本文件既有 token（surface 系），不消费 --shiki-*-bg（设计决策：
 * 代码块背景随应用表面而非 GitHub 主题原色）。 */
.markdown-content pre span {
  color: var(--shiki-light);
  font-style: var(--shiki-light-font-style);
  font-weight: var(--shiki-light-font-weight);
}
:root[data-theme='dark'] .markdown-content pre span {
  color: var(--shiki-dark);
  font-style: var(--shiki-dark-font-style);
  font-weight: var(--shiki-dark-font-weight);
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) .markdown-content pre span {
    color: var(--shiki-dark);
    font-style: var(--shiki-dark-font-style);
    font-weight: var(--shiki-dark-font-weight);
  }
}
```

- [ ] **Step 4: 运行确认通过 + 全量验证**

Run: `pnpm vitest run src/markdown/renderer.test.ts && pnpm test && pnpm build`
Expected: 全部 PASS/BUILD 成功

- [ ] **Step 5: 记录 diff（不 commit）**

```bash
git rev-parse HEAD
git diff --stat
```

### Task R1.2: pending 状态与面包屑色改 --on-surface-variant（审计④）

**Files:**
- Modify: `src/components/chat/ToolCardShell.vue:205`
- Modify: `src/components/panes/FilesTab.vue:315`

**背景:** `--outline`(#808080) 是边框令牌；`ToolCardShell.vue:205` `.tool-card__status--pending { color: var(--outline) }` 浅色 CR 3.40/深色 2.75 < 4.5（11px caption）。`FilesTab.vue:315` `.files-breadcrumbs { color: var(--outline) }` 同病。同场景其他状态均用 `--on-surface-variant`（浅 6.4/深 8.1 达标）。

**Acceptance Criteria:**
- `R1.2-C1`: `rg -n "color:\s*var\(--outline\)" src/` → 0 命中。
- `R1.2-C2`: `pnpm test && pnpm build` 全绿。

- [ ] **Step 1:** ToolCardShell.vue:205 `color: var(--outline);` → `color: var(--on-surface-variant);`
- [ ] **Step 2:** FilesTab.vue:315 `.files-breadcrumbs` 内 `color: var(--outline);` → `color: var(--on-surface-variant);`
- [ ] **Step 3:** Run: `rg -n "color:\s*var\(--outline\)" src/ ; pnpm test && pnpm build` → 0 命中、全绿
- [ ] **Step 4:** 记录 diff

### Task R1.3: 同值硬编码字号走令牌（审计⑧部分/⑩）

**Files:**
- Modify: `src/style.css:392`（`code,pre` 规则）
- Modify: `src/styles/markdown.css:45`（行内 code）

**Acceptance Criteria:**
- `R1.3-C1`: 两个声明统一改为 `var(--fs-code)`（oracle 裁决 7：消除无排版学依据的 1px 差，`--fs-code` 成为 mono 字号唯一语义源，12px 档回归 caption/small 语义；行内 13px 与正文 14px 在 CJK 混排中协调）。
- `R1.3-C2`: `rg -n "font-size:\s*(12|13)px" src --glob '*.{css,vue}'` → 0 命中。
- `R1.3-C3`: `pnpm test && pnpm build` 通过。

- [ ] **Step 1:** style.css 389-393 `code,pre` 块内 `font-size: 13px;` → `font-size: var(--fs-code);`（--fs-code 定义于 style.css:278，值 13px）
- [ ] **Step 2:** markdown.css:45 行内 code `font-size: 12px;` → `font-size: var(--fs-code);`（oracle 裁决 7：统一 13px）
- [ ] **Step 3:** Run: `pnpm test && pnpm build` → 全绿。记录 diff

### Task R1.4: 删除 6 个死令牌（审计⑧）

**Files:**
- Modify: `src/style.css`（三块中的下列行）

**删除清单（基线行号）:** `--z-sticky`(:289)、`--opacity-muted`(:286)、`--state-slim-fg`(:61/117/189)、`--inverse-surface` 与 `--inverse-primary`(:68-69/128-129/200-201)、`--diff-untracked-fg`(:66/122/194)。

**Acceptance Criteria:**
- `R1.4-C1`: `rg -n "z-sticky|state-slim-fg|inverse-surface|inverse-primary|opacity-muted|diff-untracked-fg" src/` → 0 命中（若测试文件出现引用，一并更新断言）。
- `R1.4-C2`: 三块颜色主题中其余令牌名仍逐行对齐；`pnpm test && pnpm build` 全绿。

- [ ] **Step 1:** 按 Step 0 预检定位：`rg -n "z-sticky|state-slim-fg|inverse-surface|inverse-primary|opacity-muted|diff-untracked-fg" src/` → 预期仅 style.css 命中（若 .test.ts 有引用，记录待同步）
- [ ] **Step 2:** 删除三块中的 6 个令牌声明（注意整行删除，保持块内其余行序不变）
- [ ] **Step 3:** 复跑 Step 1 命令 → 0 命中；`pnpm test && pnpm build` → 全绿。记录 diff

### Task R1.5: 抗锯齿矛盾消除（审计⑪，兑现 B2 意图）

**Files:**
- Modify: `src/style.css:347-350`

**Acceptance Criteria:**
- `R1.5-C1`: `html` 基础块不再声明 `-webkit-font-smoothing`，`:root[data-theme='dark'] body` 与系统暗色 media 内的 `body` 各保留一条现有 `antialiased`；浅色恢复浏览器默认渲染。
- `R1.5-C2`: `rg -c "\-webkit-font-smoothing" src/style.css` → 恰好 2；`pnpm test && pnpm build` 通过。

- [ ] **Step 1:** 从 `src/style.css:347-350` 的 `html` 块删除 `-webkit-font-smoothing: antialiased;` 一行，保留 `text-size-adjust: 100%`；`src/style.css:139-146` 的 `:root[data-theme='dark'] body` 与 `@media (prefers-color-scheme: dark) { body }` 两条现有 `-webkit-font-smoothing: antialiased` 保持原值，成为暗色模式唯一生效规则
- [ ] **Step 2:** Run: `rg -c "\-webkit-font-smoothing" src/style.css` → 恰好 2（两条暗色 body 规则）；`pnpm test && pnpm build` → 全绿。记录 diff

---

## 批次 R2 — 主题切换器（审计②「全面整理」）

### Task R2.1: useTheme composable + 启动期应用

**Files:**
- Create: `src/composables/useTheme.ts`
- Create: `src/composables/useTheme.test.ts`
- Modify: `src/main.ts`

**Interfaces:**
- Produces: `type ThemePreference = 'auto' | 'light' | 'dark'`；`initTheme(): void`；`useTheme(): { preference: Ref<ThemePreference>; set(p: ThemePreference): void; toggle(): void }`（toggle 循环 auto→light→dark→auto）
- 行为契约：显式 light/dark → `document.documentElement.dataset.theme`；auto → data-theme 写入**解析值**（light/dark），`matchMedia` change 时自动重应用；持久化 `localStorage['oc-webui:theme']`（对齐 `src/composables/clientIdentity.ts:16` 的 `oc-webui:` 前缀）；localStorage 不可用（隐私模式）→ 内存态降级不崩溃；`initTheme()` 可重复调用但只注册一个系统主题监听器，并且每次都从持久化值重置模块单例，保证测试与启动一致。

**Acceptance Criteria:**
- `R2.1-C1`: `useTheme.test.ts` 覆盖默认 auto、显式 dark、非法持久化值、三态循环、系统主题 change、localStorage 写异常六条路径并通过。
- `R2.1-C2`: `src/main.ts` 在 `createApp(App)` 前同步调用 `initTheme()`，首个 Vue 组件挂载前 `<html>` 已有解析后的 `data-theme` 与 `color-scheme`。
- `R2.1-C3`: `pnpm vitest run src/composables/useTheme.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 1: 写失败测试** `src/composables/useTheme.test.ts`

```ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initTheme, useTheme } from './useTheme'

const KEY = 'oc-webui:theme'
let systemDark = false
const systemListeners = new Set<(event: MediaQueryListEvent) => void>()
const systemQuery = {
  get matches() { return systemDark },
  media: '(prefers-color-scheme: dark)',
  onchange: null,
  addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
    systemListeners.add(listener)
  }),
  removeEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
    systemListeners.delete(listener)
  }),
  addListener: vi.fn(),
  removeListener: vi.fn(),
  dispatchEvent: vi.fn(() => true),
} as unknown as MediaQueryList

vi.stubGlobal('matchMedia', vi.fn(() => systemQuery))

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.style.removeProperty('color-scheme')
  systemDark = false
  initTheme()
})

describe('useTheme（审计②：激活显式深色块）', () => {
  it('默认 auto：data-theme=解析值（系统浅色→light）', () => {
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('set("dark")：写 data-theme=dark 并持久化', () => {
    const { set } = useTheme()
    set('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem(KEY)).toBe('dark')
  })

  it('auto+系统深色：解析为 dark', () => {
    systemDark = true
    for (const listener of systemListeners) {
      listener({ matches: true } as MediaQueryListEvent)
    }
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('持久化值非法 → 回退 auto', () => {
    localStorage.setItem(KEY, 'blue')
    initTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('toggle 循环 auto→light→dark→auto', () => {
    const { preference, toggle } = useTheme()
    expect(preference.value).toBe('auto')
    toggle(); expect(preference.value).toBe('light')
    toggle(); expect(preference.value).toBe('dark')
    toggle(); expect(preference.value).toBe('auto')
  })

  it('set 时 localStorage 抛异常不崩溃（隐私模式）', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error() })
    const { set } = useTheme()
    expect(() => set('dark')).not.toThrow()
    expect(document.documentElement.dataset.theme).toBe('dark')
    spy.mockRestore()
  })
})
```

- [ ] **Step 2:** Run: `pnpm vitest run src/composables/useTheme.test.ts` → FAIL（模块不存在）

- [ ] **Step 3: 实现** `src/composables/useTheme.ts`

```ts
import { ref, type Ref } from 'vue'

/**
 * 主题偏好（审计②「全面整理」）：激活 style.css 既有三块令牌架构中的显式块。
 * - auto（默认）= 跟随系统；light/dark = 显式覆盖（[data-theme] 恒压 media 块）
 * - 持久化 localStorage['oc-webui:theme']（oc-webui: 前缀约定）
 * - localStorage 不可用（隐私模式等）→ 仅会话内生效，不崩溃
 * 已知取舍：CSP 禁 inline script → 首帧空白页背景色可能闪一次
 *（initTheme 在 mount 前同步执行，闪屏仅限空页面背景，内容渲染后无切换）。
 */
export type ThemePreference = 'auto' | 'light' | 'dark'

const STORAGE_KEY = 'oc-webui:theme'
let systemQuery: MediaQueryList | null = null

function readPreference(): ThemePreference {
  try {
    const v = globalThis.localStorage?.getItem(STORAGE_KEY)
    return v === 'light' || v === 'dark' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

const preference: Ref<ThemePreference> = ref('auto')

function getSystemQuery(): MediaQueryList | null {
  if (systemQuery) return systemQuery
  if (typeof globalThis.matchMedia !== 'function') return null
  systemQuery = globalThis.matchMedia('(prefers-color-scheme: dark)')
  systemQuery.addEventListener('change', () => {
    if (preference.value === 'auto') apply()
  })
  return systemQuery
}

function resolvedTheme(): 'light' | 'dark' {
  if (preference.value !== 'auto') return preference.value
  return getSystemQuery()?.matches ? 'dark' : 'light'
}

function apply(): void {
  const resolved = resolvedTheme()
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
}

/** main.ts 挂载前调用一次。 */
export function initTheme(): void {
  preference.value = readPreference()
  apply()
}

export function useTheme(): {
  preference: Ref<ThemePreference>
  set(p: ThemePreference): void
  toggle(): void
} {
  function set(p: ThemePreference): void {
    preference.value = p
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, p)
    } catch {
      /* 隐私模式：仅会话内生效 */
    }
    apply()
  }
  return {
    preference,
    set,
    toggle: () =>
      set(preference.value === 'auto' ? 'light' : preference.value === 'light' ? 'dark' : 'auto'),
  }
}
```

- [ ] **Step 4:** Run: `pnpm vitest run src/composables/useTheme.test.ts` → PASS

- [ ] **Step 5: main.ts 接入**

```ts
import { createApp } from 'vue'
import './style.css'
import './styles/markdown.css'
import App from './App.vue'
import router from './router'
import { initTheme } from './composables/useTheme'
import { APP_VERSION } from './version'

// 主题偏好先于挂载应用（审计②）：写 data-theme，避免内容渲染后主题跳变
initTheme()

// 版本单一来源（SF4）：页面标题随发版自动跟随，杜绝 index.html 手改漂移
document.title = `OC-WebUI v${APP_VERSION}`

const app = createApp(App)
app.use(router)
app.mount('#app')
```

- [ ] **Step 6:** `pnpm test && pnpm build` 全绿；记录 diff

### Task R2.2: LeftPane 主题切换按钮

**Files:**
- Modify: `src/components/chat/icons.ts`（追加图标）
- Modify: `src/components/panes/LeftPane.vue`（头部 + 样式）
- Test: `src/components/panes/LeftPane.test.ts`（更新头部锁定测试 + 新增切换测试）

**背景:** 头部现有结构 LeftPane.vue:148-163：`left-pane__sse-dot`（DNS 连接入口按钮）+ `left-pane__wordmark`。**oracle 裁决 1（已定稿）**：单按钮三态循环、位置留 LeftPane 头部右端（`margin-left: auto`；主题是应用级 chrome 控制，不放 ChatTopBar 以免混淆会话级/应用级语义）；**图标随偏好轮换**——auto=contrast（半圆对比）/ light=sun / dark=moon，当前状态一目了然，title/aria-label 同步变化。

**Acceptance Criteria:**
- `R2.2-C1`: `LeftPane.test.ts:113-119` 的头部锁定测试改为同时断言 DNS SVG、wordmark、`[data-testid='theme-toggle']` SVG 存在，并继续断言旧 actions 入口与 logo 不存在。
- `R2.2-C2`: 新测试用既有 `mountPane()` 验证三次点击依次写入 `light`、`dark`、`auto`，同时校验 `data-theme` 与 `localStorage['oc-webui:theme']`。
- `R2.2-C3`: `pnpm vitest run src/components/panes/LeftPane.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 1: `src/components/chat/icons.ts:10-12` 的 `materialIcon()` 工厂后追加三枚主题图标**（Material Symbols 官方 path，960 坐标系，必须传 `'0 -960 960 960'` 由工厂统一缩放，与 IconChat/IconSmartToy 同款）：

```ts
/** 主题切换（审计②，oracle 裁决 1）：图标随偏好轮换——auto/light/dark。 */
export const IconThemeAuto = materialIcon(
  'M480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm40-83q119-15 199.5-104.5T800-480q0-123-80.5-212.5T520-797v634Z',
  '0 -960 960 960',
)
export const IconThemeLight = materialIcon(
  'M480-280q-83 0-141.5-58.5T280-480q0-83 58.5-141.5T480-680q83 0 141.5 58.5T680-480q0 83-58.5 141.5T480-280ZM80-440q-17 0-28.5-11.5T40-480q0-17 11.5-28.5T80-520h80q17 0 28.5 11.5T200-480q0 17-11.5 28.5T160-440H80Zm720 0q-17 0-28.5-11.5T760-480q0-17 11.5-28.5T800-520h80q17 0 28.5 11.5T920-480q0 17-11.5 28.5T880-440h-80ZM480-760q-17 0-28.5-11.5T440-800v-80q0-17 11.5-28.5T480-920q17 0 28.5 11.5T520-880v80q0 17-11.5 28.5T480-760Zm0 720q-17 0-28.5-11.5T440-80v-80q0-17 11.5-28.5T480-200q17 0 28.5 11.5T520-160v80q0 17-11.5 28.5T480-40ZM226-678l-43-42q-12-11-11.5-28t11.5-29q12-12 29-12t28 12l42 43q11 12 11 28t-11 28q-11 12-27.5 11.5T226-678Zm494 495-42-43q-11-12-11-28.5t11-27.5q11-12 27.5-11.5T734-282l43 42q12 11 11.5 28T777-183q-12 12-29 12t-28-12Zm-42-495q-12-11-11.5-27.5T678-734l42-43q11-12 28-11.5t29 11.5q12 12 12 29t-12 28l-43 42q-12 11-28 11t-28-11ZM183-183q-12-12-12-29t12-28l43-42q12-11 28.5-11t27.5 11q12 11 11.5 27.5T282-226l-42 43q-11 12-28 11.5T183-183Z',
  '0 -960 960 960',
)
export const IconThemeDark = materialIcon(
  'M480-120q-151 0-255.5-104.5T120-480q0-138 90-239.5T440-838q13-2 23 3.5t16 14.5q6 9 6.5 21t-7.5 23q-17 26-25.5 55t-8.5 61q0 90 63 153t153 63q31 0 61.5-9t54.5-25q11-7 22.5-6.5T819-479q10 5 15.5 15t3.5 24q-14 138-117.5 229T480-120Z',
  '0 -960 960 960',
)
```

- [ ] **Step 2: `LeftPane.vue:2` 已导入 `computed`，不得重复导入；仅在现有 import 区增加以下两行，并在 `defineProps` 之前增加状态代码**

```ts
import { useTheme, type ThemePreference } from '../../composables/useTheme'
import { IconThemeAuto, IconThemeDark, IconThemeLight } from '../chat/icons'

const { preference, toggle } = useTheme()
const THEME_LABELS: Record<ThemePreference, string> = {
  auto: '主题：跟随系统（点击切换浅色）',
  light: '主题：浅色（点击切换深色）',
  dark: '主题：深色（点击恢复跟随系统）',
}
const themeLabel = computed(() => THEME_LABELS[preference.value])
/* oracle 裁决 1：图标随偏好轮换（auto=contrast / light=sun / dark=moon） */
const THEME_ICONS: Record<ThemePreference, typeof IconThemeAuto> = {
  auto: IconThemeAuto,
  light: IconThemeLight,
  dark: IconThemeDark,
}
const themeIcon = computed(() => THEME_ICONS[preference.value])
```

- [ ] **Step 3: 模板 `LeftPane.vue:161` wordmark 之后、`:162` header 结束标签之前追加**

```vue
      <span class="left-pane__wordmark">{{ APP_DISPLAY_NAME }}</span>
      <button
        type="button"
        class="left-pane__theme-toggle"
        :title="themeLabel"
        :aria-label="themeLabel"
        data-testid="theme-toggle"
        @click="toggle"
      >
        <component :is="themeIcon" :size="18" />
      </button>
```

- [ ] **Step 4: 样式追加**（复用 qcard-collapse-toggle 交互模式）

```css
.left-pane__theme-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--icon-sm);
  height: var(--icon-sm);
  margin-left: auto;
  color: var(--on-surface-variant);
  border: none;
  background: transparent;
  border-radius: var(--r-pill);
}
.left-pane__theme-toggle:hover {
  color: var(--on-surface);
  background: var(--surface-c-high);
}
.left-pane__theme-toggle:focus-visible {
  box-shadow: 0 0 0 2px var(--focus-ring-color);
}
```

- [ ] **Step 5: 更新 `LeftPane.test.ts:113-119` 头部锁定测试**——标题改为「头部含 DNS 连接入口、wordmark 与主题切换按钮，不渲染旧 logo/actions 双入口」，在原三条结构断言中增加 `expect(header.get('[data-testid="theme-toggle"]').find('svg').exists()).toBe(true)`；再使用该文件 `:10-46` 的既有 `mountPane()` helper 新增：

```ts
it('主题切换：点击循环 auto→light→dark→auto，data-theme 与 localStorage 同步', async () => {
  useTheme().set('auto')
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  const w = mountPane()
  const btn = w.get('[data-testid="theme-toggle"]')
  expect(btn.attributes('aria-label')).toContain('跟随系统')
  await btn.trigger('click')
  expect(document.documentElement.dataset.theme).toBe('light')
  expect(localStorage.getItem('oc-webui:theme')).toBe('light')
  await btn.trigger('click')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(localStorage.getItem('oc-webui:theme')).toBe('dark')
  await btn.trigger('click')
  expect(localStorage.getItem('oc-webui:theme')).toBe('auto')
  expect(document.documentElement.dataset.theme).toBe(
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  )
  expect(btn.attributes('aria-label')).toContain('跟随系统')
})
```

`LeftPane.test.ts` import 区新增 `import { useTheme } from '../../composables/useTheme'`。该测试文件已有 `beforeEach(() => localStorage.clear())`（`:48-50`），将其扩为同时执行 `document.documentElement.removeAttribute('data-theme')`；主题测试仍须按上方顺序先 `useTheme().set('auto')` 重置模块单例、再清除该调用写入的 localStorage，确保用例不依赖执行顺序。

- [ ] **Step 6:** `pnpm test && pnpm build` 全绿；记录 diff。手动冒烟：点击三态循环（图标随 contrast→sun→moon 轮换、title 同步）+ 刷新页面保持 + 系统深色下 auto 表现正确。

---

## 批次 R3 — 色板浅色前景与 composer 可及性（审计③⑤）

### Task R3.1: darken() + paletteForegroundColor()（审计③）

**Files:**
- Modify: `src/composables/useDirectoryColor.ts`
- Test: `src/composables/useDirectoryColor.test.ts`（追加）

**背景:** 16 色板浅深共用；浅色主题作前景时 16/16 文字 CR 1.77-3.68 全败。方案：迭代混黑直到对 #fafafa 达标（复用文件内既有 WCAG 工具函数；#fafafa 是浅色表面最亮常客）。**oracle 裁决 8：分档压暗**——文字档 targetCr=4.6（默认），图标档 targetCr=3.05（图形件 3:1 底线 + 0.05 余量；#F4B942 压到 4.6 必然浊橄榄，图标无需陪绑，分档后色相保留度最大化）。

**Acceptance Criteria:**
- `R3.1-C1`: `DIRECTORY_PALETTE` 16 色经 `paletteForegroundColor()`（默认 4.6 档）后全部对 `#fafafa` 达到 CR≥4.6；经 `paletteForegroundColor(c, 3.05)`（图标档）后全部 CR≥3；且 16 个输出仍为 16 个唯一值。
- `R3.1-C2`: `contrastRatio` 从现有私有函数变为命名导出，旧的独立测试辅助函数保留；`darken` 与 `paletteForegroundColor` 均为命名导出。
- `R3.1-C3`: `pnpm vitest run src/composables/useDirectoryColor.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 1: 失败测试**

```ts
describe('paletteForegroundColor（审计③：浅色前景变体，oracle 裁决 8 分档）', () => {
  it('文字档（默认 4.6）：16 色全部对 #fafafa CR ≥ 4.6', () => {
    for (const c of DIRECTORY_PALETTE) {
      const fg = paletteForegroundColor(c)
      expect(contrastRatio(fg, '#fafafa')).toBeGreaterThanOrEqual(4.6)
    }
  })
  it('图标档（3.05）：16 色全部对 #fafafa CR ≥ 3', () => {
    for (const c of DIRECTORY_PALETTE) {
      const fg = paletteForegroundColor(c, 3.05)
      expect(contrastRatio(fg, '#fafafa')).toBeGreaterThanOrEqual(3)
    }
  })
  it('保持 16 个可区分输出（未坍缩为同一深色）', () => {
    expect(new Set(DIRECTORY_PALETTE.map(paletteForegroundColor)).size).toBe(16)
  })
})
```

将 `useDirectoryColor.test.ts:3-9` 的 import 明确扩为 `DIRECTORY_PALETTE, accentForeground, contrastRatio, darken, directoryColor, djb2, paletteForegroundColor, useDirectoryColor`；保留该测试 `:84-105` 现有的独立 `contrast()`，避免削弱既有 `accentForeground` 交叉验证。

- [ ] **Step 2:** Run → FAIL。**Step 3: 实现**（useDirectoryColor.ts 追加）

```ts
/** 通道级混黑：keep 为保留比例（0.6 = 40% 黑）。 */
export function darken(hex: string, keep: number): string {
  const [r, g, b] = channels(hex)
  const part = (ch: number) =>
    Math.round(ch * keep)
      .toString(16)
      .padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

/**
 * 浅色主题作前景的目录色变体（审计③，oracle 裁决 8）：迭代混黑直至对浅色表面
 * CR 达到 targetCr。文字档默认 4.6；图标档传 3.05（图形件 3:1 + 余量，色相保留
 * 最大化）。keep 下限 0.3 兜底（极端亮色也强制压暗）。深色主题直接用原色。
 */
export function paletteForegroundColor(hex: string, targetCr = 4.6): string {
  for (let keep = 0.9; keep >= 0.3; keep -= 0.05) {
    const candidate = darken(hex, keep)
    if (contrastRatio(candidate, '#fafafa') >= targetCr) return candidate
  }
  return darken(hex, 0.3)
}
```

`channels` 的真实定义是 `useDirectoryColor.ts:46-53`；直接复用。把 `useDirectoryColor.ts:66` 的 `function contrastRatio(a: string, b: string): number` 改为 `export function contrastRatio(a: string, b: string): number`，其函数体不改。

- [ ] **Step 4:** Run → PASS。**Step 5:** `pnpm test && pnpm build`；记录 diff

### Task R3.2: 消费点接入（ContextTab ✓ 文字 / SessionRow 图标）

**Files:**
- Modify: `src/components/panes/ContextTab.vue`（:51-52 注入、:486-490 消费）
- Modify: `src/components/panes/SessionRow.vue`（:171 模板、样式块新增）
- Test: 既有测试源码断言同步

**方案:** 双变量注入（原色 + 浅色变体），CSS 三分支选择——主题响应零 JS 重渲染，与令牌架构同构：

**Acceptance Criteria:**
- `R3.2-C1`: ContextTab 根节点同时注入原色 `--todo-accent` 和浅色前景 `--todo-accent-light`；显式 light 与无属性的系统 light 分支消费后者，dark 分支仍消费原色。
- `R3.2-C2`: SessionRow glyph 不再注入裸 `color`，而是注入 `--session-glyph`/`--session-glyph-light`；浅色分支选择浅色前景变量，深色视觉不变；选中底色改用 `color-mix(... 18%, transparent)`，不再拼接 `${hash}2E`。
- `R3.2-C3`: `pnpm vitest run src/components/panes/ContextTab.test.ts src/components/panes/SessionRow.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 1: `ContextTab.vue:8` import 增加 `paletteForegroundColor`；把 `:47-53` 的 `hashStyle` 替换为**

```ts
const hash = directoryColor(dir)
const todoAccentLight = paletteForegroundColor(hash)
return { '--spin-tint': hash, '--todo-accent': hash, '--todo-accent-light': todoAccentLight }
```

CSS（486-490 替换为）：

```css
.context-todo-check {
  color: var(--todo-accent, var(--state-success-fg));
  font-size: var(--fs-body);
  font-weight: var(--fw-bold);
}
/* 审计③：浅色下色板原色作 14px 文字 CR 1.77-3.68 全败 → 用混黑变体 */
:global(:root[data-theme='light']) .context-todo-check {
  color: var(--todo-accent-light, var(--todo-accent, var(--state-success-fg)));
}
@media (prefers-color-scheme: light) {
  :global(:root:not([data-theme='dark'])) .context-todo-check {
    color: var(--todo-accent-light, var(--todo-accent, var(--state-success-fg)));
  }
}
```

- [ ] **Step 2: `SessionRow.vue:5` import 增加 `paletteForegroundColor`；`:171` 模板 `:style="{ color }"` → `:style="glyphStyle"`；在 `:80` 的 `color` computed 后增加：

```ts
const glyphStyle = computed(() => ({
  '--session-glyph': color.value,
  /* oracle 裁决 8：图标档 3.05，色相保留优先于陪绑文字档压暗 */
  '--session-glyph-light': paletteForegroundColor(color.value, 3.05),
}))
```

并把 `hashStyle` 中的 ``--session-selected: ${directoryColor(...)}2E`` 改为 ``--session-selected: color-mix(in srgb, ${color.value} 18%, transparent)``（`2E/255≈18%`，透明度视觉保持，消除审计⑫指出的 hex alpha 字符串拼接）。

样式块追加：

```css
.session-row__glyph {
  color: var(--session-glyph);
}
/* 审计③：浅色下 11/16 色图标 <3:1 */
:global(:root[data-theme='light']) .session-row__glyph {
  color: var(--session-glyph-light, var(--session-glyph));
}
@media (prefers-color-scheme: light) {
  :global(:root:not([data-theme='dark'])) .session-row__glyph {
    color: var(--session-glyph-light, var(--session-glyph));
  }
}
```

- [ ] **Step 3: 精确补测试。** `ContextTab.test.ts:1-6` 增加 `directoryColor, paletteForegroundColor` import，并在 `ContextTab.test.ts:465-531` 的 Todo describe 中新增：用既有 `mountWithTodos({ items: [{ content: '已完成', status: 'completed' }], completed: 1 })`，读取 `w.get('.context-tab').attributes('style')`，断言分别包含 `--todo-accent: ${directoryColor('/work')}` 与 `--todo-accent-light: ${paletteForegroundColor(directoryColor('/work'))}`。`SessionRow.test.ts:5` import 增加 `paletteForegroundColor`，新增用 `mount(SessionRow, { props: { session: makeSession() } })` 获取 `.session-row__glyph` 的测试，断言 style 含 `--session-glyph: ${directoryColor(makeSession().directory)}` 与 `--session-glyph-light: ${paletteForegroundColor(directoryColor(makeSession().directory), 3.05)}`（oracle 裁决 8 图标档）且 `not.toMatch(/(?:^|;)\s*color\s*:/)`；同一 wrapper 的 `.session-row` style 断言包含 `--session-selected: color-mix(in srgb, ${directoryColor(makeSession().directory)} 18%, transparent)`，并在既有 `sessionRowSource` 上断言 `not.toMatch(/\$\{directoryColor\([^)]*\)\}2E/)`。最后运行 `pnpm vitest run src/components/panes/ContextTab.test.ts src/components/panes/SessionRow.test.ts` → PASS；再跑全量测试/构建。冒烟：浅色下 todo ✓ 与会话图标明显变深、深色不变；**oracle 风险 C1**：浅色选中行「鲜色 18% 底 + 压暗图标」须目检色相漂移是否刺眼（分档压暗后已减小；若刺眼备选=图标也用 4.6 档）。

### Task R3.3: ChatComposer hover/active 接入 accentForeground（审计⑤）

**Files:**
- Modify: `src/components/chat/ChatComposer.vue`（:78-83 composerStyle、:955-963 hover/active、基础态 background fallback）
- Modify: `src/style.css`（三主题块新增 `--composer-accent-default`，oracle 裁决 2）
- Test: `src/components/chat/ChatComposer.test.ts`（:349-400 场景②③④断言更新）

**决策记录:** 图标本体恒白（用户产品决策，commit 9fe5d8b）——仅 hover/active 换 WCAG 择优前景，缓解亮黄/亮青系 <3:1。**oracle 裁决 2（用户已批准采纳）**：深色默认态底色从亮蓝 #8fa3f8 换混黑 60% 深蓝变体（白图标 CR 2.40→≈6.0），经新令牌 `--composer-accent-default` 落地；目录色路径不受影响。

**Acceptance Criteria:**
- `R3.3-C1`: 有目录色时仅新增 `--composer-on-accent-hover`；无目录时仍不生成内联 style；基础态继续使用主题 `--composer-on-accent`。
- `R3.3-C2`: hover/active 背景与 TypeScript 计算都采用 85% accent + 15% black，两个状态消费同一 WCAG 择优前景变量。
- `R3.3-C3`: `pnpm vitest run src/components/chat/ChatComposer.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 0: `--composer-accent-default` 令牌（oracle 裁决 2，用户已批准）。** style.css 三主题块在 `--composer-on-accent` 附近各加一行：
  - 浅色块（`:root, :root[data-theme='light']`）：`--composer-accent-default: var(--primary);`
  - 显式深色块（`:root[data-theme='dark']`）与系统深色块（media 内）：`--composer-accent-default: color-mix(in srgb, var(--primary) 60%, black);`（#8fa3f8 → ≈#566295，白图标 CR≈6.0）

- [ ] **Step 1: composerStyle（78-83）替换为**

```ts
const composerStyle = computed(() => {
  const directory = props.directory?.trim()
  if (!directory) return undefined
  const accent = directoryColor(directory)
  return {
    '--composer-accent': accent,
    // 审计⑤：hover/active 背景=mix(accent 85%, black)（与 CSS color-mix 同式），
    // 前景按 WCAG 择优（accentForeground 现成零消费者）；本体仍恒白。
    '--composer-on-accent-hover': accentForeground(darken(accent, 0.85)),
  }
})
```

（import 行追加 `accentForeground, darken`。）

- [ ] **Step 2: CSS 955-963** hover/active 各追加一行 `color`：

```css
.composer__btn--send:not(:disabled):hover {
  background: color-mix(in srgb, var(--composer-accent, var(--composer-accent-default)) 85%, black);
  color: var(--composer-on-accent-hover, var(--composer-on-accent));
}

/* :active 背景=hover 背景（不再额外压暗），仅以缩放反馈按压（B1）。 */
.composer__btn--send:not(:disabled):active {
  background: color-mix(in srgb, var(--composer-accent, var(--composer-accent-default)) 85%, black);
  color: var(--composer-on-accent-hover, var(--composer-on-accent));
  transform: scale(0.92);
}
```

基础态（约 :947-950）的 `background: var(--composer-accent, var(--primary))` 同步把 fallback 换为 `var(--composer-accent, var(--composer-accent-default))`——深色默认发送钮呈深蓝（oracle 裁决 2），浅色默认不变（token 值即 var(--primary)）。

- [ ] **Step 3: 测试更新**（注意子串陷阱：`--composer-on-accent-hover` 包含 `--composer-on-accent`，断言必须带结尾冒号）

  - :362-368 hover 正则追加 `color:\s*var\(--composer-on-accent-hover` 匹配；
  - :388 场景②：`coloredStyle` 断言含 `--composer-accent:` 与 `--composer-on-accent-hover:`；
  - `ChatComposer.test.ts:18` import 精确扩为 `accentForeground, darken, directoryColor`；`:390-391` 场景④把原 `not.toContain('--composer-on-accent')` 改为 `not.toMatch(/(?:^|;)\s*--composer-on-accent\s*:/)`（禁止**裸** on-accent 注入、允许 hover 变体），并断言 `coloredStyle` 包含 `--composer-on-accent-hover: ${accentForeground(darken(expectedColor, 0.85))}`；
  - :394-400 场景③：默认路径 `color: var(--composer-on-accent)` 不变，正则维持。

- [ ] **Step 4:** `pnpm vitest run src/components/chat/ChatComposer.test.ts` → PASS；`pnpm test && pnpm build`；记录 diff。冒烟：目录色为亮黄时 hover 图标转深色且清晰。

---

## 批次 R4 — 问询卡族清扫（审计⑥）

### Task R4.1: --control-height 令牌 + action-cards.css 共享层 + 两卡令牌化

**Files:**
- Modify: `src/style.css`（5.2 非颜色令牌区新增 1 令牌）
- Create: `src/styles/action-cards.css`
- Modify: `src/main.ts`（import 追加）
- Modify: `src/components/PermissionCard.vue`（模板类名 + style 块重写）
- Modify: `src/components/QuestionCard.vue`（同上）
- Modify: `src/components/chat/ChatComposer.vue`（36px → 令牌，本任务必须完成）

**Acceptance Criteria:**
- `R4.1-C1`: 两卡所有 rem 间距均改为既有 spacing token/calc，重复 badge/dir/meta/actions/error/button 样式进入 `action-cards.css`，卡片特异样式仍留在各 scoped 块。
- `R4.1-C2`: QuestionCard 的三组 ellipsis 与 180ms collapse transition 本任务保持原样，分别由 R6.2、R6.3 唯一负责；不存在跨任务重复修改。
- `R4.1-C3`: PermissionCard、QuestionCard 与 ChatComposer 内不再出现 36px 高度硬编码；对应 raw-source 测试锁定 `--control-height` 与共享 qa 类。
- `R4.1-C4`: `pnpm vitest run src/components/PermissionCard.test.ts src/components/QuestionCard.test.ts src/components/chat/ChatComposer.test.ts && pnpm test && pnpm build` 全部通过。

**rem → 令牌映射表（就近取整，执行时逐条对号）：**

| 原值 | px | 新令牌 |
|---|---|---|
| 0.1rem / 0.15rem | 1.6/2.4 | `var(--sp-0)` |
| 0.2rem / 0.25rem | 3.2/4 | `var(--sp-1)` |
| 0.4rem | 6.4 | `var(--sp-2)`（8，就近） |
| 0.5rem | 8 | `var(--sp-2)` |
| 0.75rem | 12 | `var(--sp-3)` |
| 1rem | 16 | `var(--sp-4)` |
| 1.2rem（列表缩进） | 19.2 | `calc(var(--sp-4) + var(--sp-1))`（20px） |
| `height: 36px` 按钮 | — | `var(--control-height)` |
| 文字 `opacity: .7/.75/.8` | — | `color: var(--on-surface-variant)` |
| disabled `opacity: .45` | — | `var(--opacity-disabled)` |

- [ ] **Step 1: `style.css:288-290` 的 z-index 群之后新增**

```css
  /* 控件统一高度：问询卡动作钮与 composer 圆钮同源（审计⑥）。
   * oracle 裁决 5：本轮单令牌不成族；第二个真实高度出现（≥3 消费点）时再重构为 sm/md 系列。 */
  --control-height: 36px;
```

- [ ] **Step 2: 新建 `src/styles/action-cards.css`**（PermissionCard/QuestionCard 的同构层；接壳 ToolCardShell 属更大重构，留待后续批次）

```css
/* 问询族卡片共享层（审计⑥）：PermissionCard / QuestionCard 成对复制的同构样式收敛。
 * 卡片特异性（border-left 主色条 / --question-accent / 折叠等）留在各 SFC scoped。 */
.qa-badge {
  font-size: var(--fs-caption);
  padding: var(--sp-0) var(--sp-2);
  border-radius: var(--r-pill);
  background: var(--primary-container);
  color: var(--on-primary-container);
}
.qa-dir {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
}
.qa-meta {
  font-size: var(--fs-small);
}
.qa-actions {
  display: flex;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
.qa-error {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-small);
  color: var(--state-warning-fg);
  white-space: pre-wrap;
}
.qa-btn-primary {
  background: var(--primary);
  color: var(--on-primary);
  border: none;
  border-radius: var(--r-md);
  height: var(--control-height);
  padding: 0 var(--sp-4);
  cursor: pointer;
}
.qa-btn-danger {
  background: var(--error);
  color: var(--on-error);
  border: none;
  border-radius: var(--r-md);
  height: var(--control-height);
  padding: 0 var(--sp-4);
  cursor: pointer;
}
.qa-btn-primary:disabled,
.qa-btn-danger:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}
```

- [ ] **Step 3: main.ts** `import './styles/action-cards.css'`（markdown.css 之后）

- [ ] **Step 4: `PermissionCard.vue:50-123` 模板**——`pcard-badge` 保留并并挂 `qa-badge`，`pcard-dir`/`pcard-meta`/`pcard-actions`/`pcard-error` 同理并挂对应 qa-*；`:78/:87` 的 `.btn-primary` 替换为 `qa-btn-primary`，`:96/:115` 的 `.btn-danger` 替换为 `qa-btn-danger`。`:126-224` style 块按映射表重写全部 rem 值，删除共享层已覆盖的 badge/dir/actions/error/button/按钮 disabled 声明，保留卡片特异性：

```css
.pcard {
  border: 1px solid var(--outline-variant);
  border-left: 3px solid var(--primary);
  border-radius: var(--r-md);
  padding: var(--sp-3);
  margin: var(--sp-2) 0;
  background: inherit;
}
.pcard-head {
  display: flex;
  gap: var(--sp-2);
  align-items: center;
  flex-wrap: wrap;
}
.pcard-type {
  font-weight: var(--fw-semibold);
}
.pcard-patterns {
  margin: var(--sp-2) 0;
  padding-left: calc(var(--sp-4) + var(--sp-1));
  font-family: var(--font-mono);
  font-size: var(--fs-small);
}
.pcard-meta {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: var(--sp-0) var(--sp-3);
  margin: var(--sp-2) 0;
}
.pcard-meta dt {
  color: var(--on-surface-variant);
}
.pcard-always {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
}
.pcard-reject {
  margin-top: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.pcard-reject textarea {
  resize: vertical;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  padding: var(--sp-2);
  background: inherit;
  color: inherit;
}
.pcard-reject textarea:disabled {
  opacity: var(--opacity-disabled);
  cursor: not-allowed;
}
```

- [ ] **Step 5: `QuestionCard.vue:184-285` 模板及 `:288-451` 样式精确改写。** 模板中 `qcard-badge`、`qcard-dir`、`qcard-actions`、`qcard-error` 分别并挂 `qa-badge`、`qa-dir`、`qa-actions`、`qa-error`；`:266` 的 `btn-primary` 改为 `qa-btn-primary`，`:275` 的 `btn-danger` 改为 `qa-btn-danger`。scoped CSS 逐项执行：`.qcard` padding/margin → `var(--sp-3)` / `var(--sp-2) 0`；`.qcard-head` gap/margin-bottom → `var(--sp-2)`；`.qcard-field` margin → `var(--sp-2) 0`；`.qcard-question` margin → `var(--sp-1) 0 var(--sp-2)`；`.qcard-opt` gap/padding → `var(--sp-2)` / `var(--sp-1) var(--sp-2)`；`.qcard-custom-inline` padding → `var(--sp-0) var(--sp-2)`；`.qcard-dir` 与 `.qcard-opt-desc` 删除 opacity，并在后者增加 `color: var(--on-surface-variant)`（前者由 `qa-dir` 提供）。完整删除 `.qcard-badge`、`.qcard-actions`、`.qcard-error`、`.btn-primary`、`.btn-danger` 及其 disabled 块中的共享声明；仅保留独立的 `.qcard-custom-inline:disabled { opacity: var(--opacity-disabled); cursor: not-allowed; }`。`.qcard-title/.qcard-dir/.qcard-collapsed-bar` 的现有省略号声明**留待 R6.2**，`.qcard__body` 的 180ms transition 与 reduced-motion 块**原样留待 R6.3**。

- [ ] **Step 6: `ChatComposer.vue:899/:916-917`** `.composer__textarea` 的 `min-height: 36px`、`.composer__btn` 的 `width/height: 36px` 全部替换为 `var(--control-height)`。

- [ ] **Step 7: raw-source 回归锁。** `PermissionCard.test.ts:1-5` 增加 `import permissionCardSource from './PermissionCard.vue?raw'`；两卡测试分别断言源码含 `qa-badge`、`qa-actions`、`qa-btn-primary`、`var(--control-height)`，且 `not.toMatch(/\d+\.\d+rem/)`、`not.toMatch(/height:\s*36px/)`。QuestionCard 继续保留 `QuestionCard.test.ts:72-91` 的 180ms/reduced-motion 原断言，直到 R6.3 再同步。
- [ ] **Step 8:** 验收：`rg -n "\d+\.\d+rem" src/components/PermissionCard.vue src/components/QuestionCard.vue` → 0 命中；`rg -n "(?:min-)?(?:width|height):\s*36px" src/components/PermissionCard.vue src/components/QuestionCard.vue src/components/chat/ChatComposer.vue` → 0 命中。运行任务单测、全量测试与构建；冒烟确认两卡仅有 ≤1.6px 的令牌取整位移，无布局破坏。

---

## 批次 R5 — locale 统一 zh-CN（审计⑦a）

### Task R5.1: formatCompactRelative 中文化

**Files:**
- Modify: `src/utils/time.ts:63-78`（`formatCompactRelative`）
- Test: `src/utils/time.test.ts`

**Acceptance Criteria:**
- `R5.1-C1`: `time.test.ts:18-41` 的 12 个紧凑值逐一变为 `59秒/1秒/1秒/1分/6分/59分/1时/9时/23时/1天/3天/6天`；无效值 `-` 与 `:46-47` 的两个绝对日期不变。
- `R5.1-C2`: `formatCompactRelative` 的四个紧凑返回分支不再出现英文 `s/m/h/d` 单位；函数签名与 7 天后绝对日期分支不变。
- `R5.1-C3`: `pnpm vitest run src/utils/time.test.ts && pnpm test && pnpm build` 通过。

> 注：R5.1 中文紧凑时间单位曾实现（cbe0c95），后于 v4.13.0（commit 4324184）有意回退为英文 sec/min/hr/day（见 src/utils/time.ts），本文状态描述为归档时点记录。

- [ ] **Step 1: 测试期望更新**（'59s'→'59秒'、'1s'→'1秒'（含未来时间 clamp '1秒'）、'1m'→'1分'、'6m'→'6分'、'59m'→'59分'、'1h'→'1时'、'9h'→'9时'、'23h'→'23时'、'1d'→'1天'、'3d'→'3天'、'6d'→'6天'；'-' 与绝对日期 '2026-8-9'/'2025-12-31' 不变）

- [ ] **Step 2: Run → FAIL。Step 3: 实现替换**（保持函数签名与分支结构，仅单位字面量）：

```ts
  if (diff < 60_000) return `${Math.max(1, Math.floor(Math.max(diff, 0) / 1000))}秒`
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}时`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}天`
```

（docstring 同步注明：中文紧凑单位，消除同屏中英混排，审计⑦。）

- [ ] **Step 4:** 运行 `rg -n "formatCompactRelative" src --glob '!**/time*'`。当前源码核对结果为 0 命中；整改后该命令仍须为 0，若出现新调用方则本任务必须为其补齐中文单位断言后方可通过。运行 `pnpm vitest run src/utils/time.test.ts`、`pnpm test && pnpm build`；记录 diff。

### Task R5.2: Intl 与字段名统一

**Files:**
- Modify: `src/components/panes/ContextTab.vue:44`、`src/components/panes/UsageRing.vue:34`
- Modify: `src/components/chat/ProviderErrorCard.vue:84`
- Test: `src/components/chat/ProviderErrorCard.test.ts`

**Acceptance Criteria:**
- `R5.2-C1`: `ContextTab.vue:44` 与 `UsageRing.vue:34` 均且仅使用 `new Intl.NumberFormat('zh-CN')`；`rg -n "Intl.NumberFormat\\('en-US'\\)" src/components/panes/ContextTab.vue src/components/panes/UsageRing.vue` → 0 命中。
- `R5.2-C2`: 展开结构化 provider 错误详情后，字段名显示「提供商」「模型」，且详情的 `dt` 列表不出现独立字段名 `Provider`。
- `R5.2-C3`: `pnpm vitest run src/components/chat/ProviderErrorCard.test.ts src/components/panes/ContextTab.test.ts src/components/panes/UsageRing.test.ts && pnpm test && pnpm build` 通过。

- [ ] **Step 1:** 两处 `new Intl.NumberFormat('en-US')` → `new Intl.NumberFormat('zh-CN')`（千分位视觉相同，语义统一）
- [ ] **Step 2:** `<dt>Provider</dt>` → `<dt>提供商</dt>`（与相邻「模型/限额重置」同语言）。`ProviderErrorCard.test.ts:36` 后新增用例：挂载 `{ error: { code: 'provider_rate_limited', provider: 'anthropic', model: 'claude' } }`，点击 `[data-testid="provider-error-details-toggle"]`，断言详情含 `提供商`、`模型`、`anthropic`、`claude`，并用 `expect(details.findAll('dt').map((node) => node.text())).toEqual(['提供商', '模型'])` 锁定字段名，不对 provider 值中的英文作误判。
- [ ] **Step 3:** 运行 `pnpm vitest run src/components/chat/ProviderErrorCard.test.ts src/components/panes/ContextTab.test.ts src/components/panes/UsageRing.test.ts`、`pnpm test && pnpm build`；记录 diff。

---

## 批次 R6 — 全局工具类与散装收敛（审计⑨⑩）

### Task R6.1: `.banner-error` / `.btn-mini` 全局类

**Files:**
- Modify: `src/style.css`（全局 `.spinner` 后追加）
- Modify: `src/components/chat/ProviderErrorCard.vue:69-97`
- Modify: `src/components/chat/StatusSlot.vue:158-163,214-230`
- Modify: `src/components/chat/ChatMessageList.vue:387-405,509-537`
- Modify: `src/views/MainShell.vue:1343-1345,1441-1447`
- Test: `src/components/chat/ProviderErrorCard.test.ts`、`src/components/chat/StatusSlot.test.ts`、`src/components/chat/ChatMessageList.test.ts`、`src/views/MainShell.test.ts`

**Acceptance Criteria:**
- `R6.1-C1`: 四种错误横幅根节点均并挂 `.banner-error`，原 scoped 中五属性同构块全部删除；warning/recovering 横幅不误挂错误语义类。
- `R6.1-C2`: ProviderErrorCard 两个动作按钮、StatusSlot retry、ChatMessageList 三个 retry/force-retry 按钮均并挂 `.btn-mini`；StatusSlot stale 下划线按钮与 MainShell `.startup__recheck` 保持原样。
- `R6.1-C3`: 四个组件测试分别锁定共享类；`pnpm vitest run src/components/chat/ProviderErrorCard.test.ts src/components/chat/StatusSlot.test.ts src/components/chat/ChatMessageList.test.ts src/views/MainShell.test.ts && pnpm test && pnpm build` 全部通过。

- [ ] **Step 1: `style.css` 在 `.spinner` 后追加：**

```css
/* 错误横幅（审计⑨）：ProviderErrorCard / StatusSlot / ChatMessageList / startup。 */
.banner-error {
  padding: var(--sp-2) var(--sp-3);
  font-size: var(--fs-small);
  color: var(--on-error-container);
  background: var(--error-container);
  border-radius: var(--r-md);
}

/* 横幅内紧凑动作按钮（oracle 裁决 11：补最小交互三态；banner-error 保持纯静态容器）。 */
.btn-mini {
  margin-left: var(--sp-2);
  padding: var(--sp-0) var(--sp-2);
  font-size: var(--fs-caption);
  color: var(--on-surface);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-sm);
  background: var(--surface);
  transition: background-color var(--dur-fast) var(--ease-out);
}
/* 透明黑混合：btn-mini 常坐 error-container 粉底，灰档 hover 在粉底上显脏；任何底色上中性。 */
.btn-mini:hover {
  background: color-mix(in srgb, var(--on-surface) 6%, var(--surface));
}
.btn-mini:active {
  background: color-mix(in srgb, var(--on-surface) 12%, var(--surface));
}
/* focus-visible 由全局焦点规则兜底；:active 不缩放（scale 仅 composer 圆钮专属语言）。 */
```

- [ ] **Step 2: 精确消费共享类。** `ProviderErrorCard.vue:69` 根节点改为 `class="provider-error banner-error"`，`:77/:82` 两按钮各追加 `btn-mini`，删除 `:92` 与 `:94` 的同构声明；`StatusSlot.vue:158` 根节点追加 `banner-error`、`:160` retry 追加 `btn-mini`，删除 `:214-230` 对应声明，`:209-212` stale 下划线按钮不改；`ChatMessageList.vue:390/:399/:405` 三按钮追加 `btn-mini`，`:397/:403` 两个 `.chat-list__banner` 追加 `banner-error`，删除 `:514-523` 与 `:531-537`，`:387` recovering 仍只保留 warning 样式；`MainShell.vue:1343` 追加 `banner-error` 并删除 `:1441-1447`。
- [ ] **Step 3: 补共享类测试（逐个落到现有 fixture）。**
  - `ProviderErrorCard.test.ts` 新增用例，挂载 `error: { code: 'provider_rate_limited', provider: 'anthropic' }, resend: true`；断言默认根 `[data-testid="provider-error-banner"]` 含 `banner-error`，details-toggle 与 `[data-testid="status-resend"]` 均含 `btn-mini`。
  - `StatusSlot.test.ts:96-109` 的字符串 LastError 用例，对 `err` 增加 `banner-error` 断言、对 resend 增加 `btn-mini` 断言；`:180-191` stale 用例断言 `stale-dismiss` 不含 `btn-mini`。
  - `ChatMessageList.test.ts:397-421` 的既有综合用例：`message-recovering` 不含 `banner-error`、`message-force-retry` 含 `btn-mini`；两个 error banner 均含 `banner-error`，两个 retry 均含 `btn-mini`。
  - `MainShell.test.ts:426-436` 的 fail 用例增加 `expect(w.get('.startup__error').classes()).toContain('banner-error')`。
- [ ] **Step 4:** 运行 `pnpm vitest run src/components/chat/ProviderErrorCard.test.ts src/components/chat/StatusSlot.test.ts src/components/chat/ChatMessageList.test.ts src/views/MainShell.test.ts`、`pnpm test && pnpm build`；记录 diff。

### Task R6.2: `.truncate-single` 工具类清扫（23 声明/14 文件）

**Files:**
- Modify: `src/style.css`（utility 区追加类）
- Modify: `src/components/QuestionCard.vue`（`.qcard-title/.qcard-dir/.qcard-collapsed-bar`）
- Modify: `src/components/chat/ChatTopBar.vue`（`.chat-topbar__title`）
- Modify: `src/components/panes/FolderPickerDialog.vue`（`.folder-picker__location code/.folder-picker__entry-name`）
- Modify: `src/components/chat/ChatView.vue`（`.chat-view__directory-watermark-text/.chat-view__pending-revert-text`）
- Modify: `src/components/panes/RecentSessionsSection.vue`（`.recent__child-title`）
- Modify: `src/components/chat/ChatComposer.vue`（`.composer__commands-desc`）
- Modify: `src/components/panes/ActionsMenu.vue`（`.actions-menu__item-desc`）
- Modify: `src/components/chat/ToolCardShell.vue`（`.tool-card__title/.tool-card__subtitle`）
- Modify: `src/components/panes/LinkedProjectsSection.vue`（`.project-row__name/.project-row__dir/.project-session__title/.project-session__id`）
- Modify: `src/components/panes/ContextTab.vue`（`.context-todo-text`）
- Modify: `src/components/panes/ConnectionDiagnostics.vue`（8 个 grid `<strong>`）
- Modify: `src/components/panes/SessionRow.vue`（`.session-row__title/.session-row__subtitle/.session-row__subtitle-text`）
- Modify: `src/components/panes/DiffTab.vue`（`.diff-tab__file-name`）
- Modify: `src/components/panes/LinkProjectDialog.vue`（`.dialog__path`）

**Acceptance Criteria:**
- `R6.2-C1`: `src/style.css` 只有一个 `.truncate-single` 定义，包含 `min-width:0/overflow:hidden/text-overflow:ellipsis/white-space:nowrap` 四项。
- `R6.2-C2`: 上述 23 个 scoped 声明全部删除且对应 DOM 均并挂共享类；`LinkedProjectsSection` 的 title/id 两个 DOM 与 `ConnectionDiagnostics` 的 8 个 `<strong>` 均不得漏挂。
- `R6.2-C3`: `rg -n "text-overflow:\s*ellipsis" src/components --glob '*.vue'` → 0 命中；且 `rg -n -U "white-space:\s*nowrap" src/components --glob '*.vue'` 逐条核对仅剩非截断场景合法使用（oracle 风险 C5：防「删两条留一条」半迁移态）；`pnpm test && pnpm build` 通过。

- [ ] **Step 1: `style.css` utility 区追加：**

```css
/* 单行截断：min-width:0 允许 flex/grid 子项实际收缩。 */
.truncate-single {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

- [ ] **Step 2: 按 Files 清单逐项迁移。** 每个模板元素并挂 `truncate-single`，从 scoped 规则删除三件套（若原规则已有 `min-width:0` 一并删除），保留同块中的 `font-family/color/flex` 等非截断声明。`FolderPickerDialog.vue:176/:180` 的单行规则拆开保留非截断属性；`LinkedProjectsSection.vue:457-461` 的 grouped selector 对应 title/id 两个模板节点都加类；`ConnectionDiagnostics.vue:23-67` 的 8 个 `<strong>` 全部加类并保留已有 `status-bad`/`mono` 动态类。
- [ ] **Step 3:** 运行 `rg -n "text-overflow:\s*ellipsis" src/components --glob '*.vue'` 确认 0 命中，再以 `rg -n -U "white-space:\s*nowrap" src/components --glob '*.vue'` 逐条核对无残留单条（oracle 风险 C5），再执行 `pnpm test && pnpm build`；冒烟长会话名、目录、模型与 diff 文件名均为单行省略。

### Task R6.3: transition 时长令牌化（保持现有曲线）

**Files:**
- Modify: `src/style.css`（非颜色令牌区新增 3 个 duration）
- Modify: `src/components/chat/UserMessageRow.vue:311`
- Modify: `src/components/panes/UsageRing.vue:197`
- Modify: `src/components/QuestionCard.vue:356`
- Modify: `src/components/chat/ChatMessageList.vue:502,599`
- Modify: `src/views/MainShell.vue:1692`
- Modify: `src/components/panes/DiffTab.vue:385`
- Modify: `src/components/chat/ToolCardShell.vue:219`
- Test: `src/components/QuestionCard.test.ts:72-91`

**原则:** 本任务只收敛时长，不把原生 `ease` 改成 `var(--ease-out)`；两者曲线不同，强行统一会造成视觉回归。**现有 `--dur-fast:120ms`（style.css:282）与 `--dur-base:200ms`（style.css:283）保持现值不动**——`--dur-base` 已被 toast-in/dialog-scrim-in/dialog-panel-in 三个 animation 消费，重定义会造成视觉回归。

**Acceptance Criteria:**
- `R6.3-C1`: `style.css` 保持 `--dur-fast:120ms`、`--dur-base:200ms` 原值；新增 `--dur-quick:160ms`、`--dur-mid:180ms`、`--dur-slow:300ms` 三档；八处 transition 声明按原值精确消费。
- `R6.3-C2`: 所有原 `ease`/`ease-out` 均保持原曲线；UserMessageRow 的延迟 visibility 同样消费 `--dur-fast`，其中 `0s` 保留字面量。
- `R6.3-C3`: `rg -n "^\s*transition(?:-[a-z-]+)?:[^;]*\b(120|160|180|200|300)ms\b" src/components src/views --glob '*.{vue,css}'` → 0 命中（注释中的历史说明不误报）；`pnpm vitest run src/components/QuestionCard.test.ts && pnpm test && pnpm build` 通过。

- [ ] **Step 1:** 在 `style.css` 非颜色令牌区（`--dur-base` 之后）加入三档 duration 令牌：

```css
  --dur-quick: 160ms; /* 单控件细粒度过渡（UsageRing 等） */
  --dur-mid: 180ms; /* 紧凑交互过渡（折叠卡、行内渐变） */
  --dur-slow: 300ms; /* 淡出/长过渡 */
```

- [ ] **Step 2: 精确替换。** UserMessageRow 两个 `120ms`→`var(--dur-fast)`；UsageRing `160ms`→`var(--dur-quick)`；QuestionCard 两个 `180ms` 与 ChatMessageList:502 两个 `180ms`→`var(--dur-mid)`；MainShell:1692/DiffTab:385/ToolCardShell:219 三个 `200ms`→`var(--dur-base)`（与既有 animation 消费者同刻度同值）；ChatMessageList:599 `300ms`→`var(--dur-slow)`。所有曲线文本原样保留。
- [ ] **Step 3:** `QuestionCard.test.ts:72-91` 的 raw-source 正则由两个 `180ms ease` 改为两个 `var\(--dur-mid\) ease`，其余折叠/无障碍断言不改。
- [ ] **Step 4:** 执行 R6.3-C3 的 grep、单测、全量测试与构建；冒烟滚动条、FAB、drawer、折叠卡与 tooltip 动效节奏无变化。

### Task R6.4: ActionsMenu 私有 spinner → 全局 `.spinner`

**Files:**
- Modify: `src/components/panes/ActionsMenu.vue:247,269,463-484`
- Test: `src/components/panes/ActionsMenu.test.ts:203-217`

**Acceptance Criteria:**
- `R6.4-C1`: 两个运行态 spinner DOM 均为 `class="spinner actions-menu__spinner"`，本地只保留 14×14 尺寸；边框、0.8s 动画、keyframes 与 reduced-motion 全由全局 `.spinner` 提供。
- `R6.4-C2`: `rg -n "actions-menu-spin" src/` → 0 命中，既有 testid 对应元素 classes 同时含 `spinner` 与 `actions-menu__spinner`。
- `R6.4-C3`: `pnpm vitest run src/components/panes/ActionsMenu.test.ts && pnpm test && pnpm build` 通过。

- [ ] **Step 1:** `ActionsMenu.vue:247/:269` 两处 spinner class 改为 `spinner actions-menu__spinner`；`:463-484` 删除本地 border/animation、`@keyframes actions-menu-spin` 和对应 reduced-motion，仅保留 `.actions-menu__spinner { width:14px; height:14px; }`。
- [ ] **Step 2:** 在 `ActionsMenu.test.ts:203-217` 既有运行态用例中，对两个 spinner testid 分别断言 classes 包含 `spinner` 和 `actions-menu__spinner`。
- [ ] **Step 3:** 执行 R6.4-C2 grep 与 R6.4-C3 命令；冒烟尺寸保持 **14px→14px**、旋转周期保持 0.8s、reduced-motion 下停转。

### Task R6.5: MainShell 细横幅合并 + 剩余尺寸/禁用态硬编码清扫

**Files:**
- Modify: `src/style.css`（新增 `--pane-child-indent`、`--icon-todo-check`；消费 R4 的 `--control-height`）
- Modify: `src/views/MainShell.vue:1058,1065,1072,1437-1439,1753-1782`
- Modify: `src/components/panes/FolderPickerDialog.vue:172-192`
- Modify: `src/components/panes/RecentSessionsSection.vue:393,457,477`
- Modify: `src/components/panes/SessionRow.vue:255,296,322`
- Modify: `src/components/panes/ContextTab.vue:493-494`
- Modify: `src/components/panes/ActionsMenu.vue:353`
- Modify: `src/components/panes/SessionActionMenu.vue:191`
- Modify: `src/components/panes/RenameDialog.vue:117,138`
- Modify: `src/components/ExpandCard.vue:214`
- Modify: `src/components/chat/StopConfirmDialog.vue:166`
- Modify: `src/components/chat/ToolCardShell.vue:154`
- Test: `src/views/MainShell.test.ts:438-451,773,838-844`

**Acceptance Criteria:**
- `R6.5-C1`: reconnect/cards-sync/warn 三个模板节点均并挂 `shell__thin-banner`，共享五项视觉声明只保留一份；warn 的 flex/gap/实线差异仍由 `.shell__warn` 覆盖。
- `R6.5-C2`: R4 后剩余 7 个 `36px` 控件尺寸全部消费 `--control-height`；`rg -n "(?:height|min-height|width):\s*36px" src/components --glob '*.vue'` → 0 命中。
- `R6.5-C3`: 余下 13 个 disabled opacity `.45/.5/.6` 全部消费 `--opacity-disabled`；30px 子行缩进消费 `--pane-child-indent:30px`，10px todo check 消费 `--icon-todo-check:10px`，视觉尺寸不变。
- `R6.5-C4`: `pnpm test && pnpm build` 通过；MainShell 三类横幅、目录选择器、最近会话/SessionRow 高度与所有禁用态完成冒烟。

- [ ] **Step 1: 合并 MainShell 细横幅。** `MainShell.vue:1058/:1065/:1072` 的 class 字符串分别追加 `shell__thin-banner`；`:1753-1782` 替换为：

```css
/* 状态细横幅基类：虚线=恢复态，warn 另覆写为实线。 */
:deep(.shell__thin-banner) {
  flex: none;
  padding: var(--sp-1) var(--sp-3);
  font-size: var(--fs-caption);
  color: var(--state-warning-fg);
  border-bottom: 1px dashed var(--state-warning-fg);
  background: var(--surface-c-low);
}
:deep(.shell__warn) {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  border-bottom-style: solid;
}
```

- [ ] **Step 2: 收敛剩余 36px。** FolderPickerDialog 的 footer 两按钮、manual/location 两按钮，RecentSessionsSection child row 的 `min-height`，SessionRow 两处 `min-height` 全部改为 `var(--control-height)`；R4 已负责 PermissionCard/QuestionCard/ChatComposer，二者合计后执行 R6.5-C2 全局 grep。
- [ ] **Step 3: 收敛禁用态 opacity。** `MainShell.vue:1438`、FolderPickerDialog `:175/:185/:192`、RecentSessionsSection `:393`、SessionRow `:322`、ActionsMenu `:353`、SessionActionMenu `:191`、RenameDialog `:117/:138`、ExpandCard `:214`、StopConfirmDialog `:166`、ToolCardShell `:154` 的 `.45/.5/.6` 均改为 `var(--opacity-disabled)`；PermissionCard/QuestionCard 的三处由 R4.1 先行完成。执行 `rg -n -U ":(?:disabled|has\\(button:disabled\\))[^\\{]*\\{[^}]*opacity:\\s*(?:0?\\.45|0?\\.5|0?\\.6)" src --glob '*.{vue,css}'` → 0 命中。
- [ ] **Step 4: 令牌化两处审计⑩尺寸。** `style.css` 新增 `--pane-child-indent:30px` 与 `--icon-todo-check:10px`；RecentSessionsSection:457 的左 margin 改用前者，ContextTab:493-494 的 width/height 改用后者。当前源码已无审计报告所述 FilesTab 2.5px 偏移，不新增虚假改动（见完善记录）。同步在 style.css 阴影令牌区补一行分工注释（oracle 裁决 9）：`/* --elev-*=组件浮起（FAB/对话框/抽屉实体）；--shadow-*=临时浮层（menu/popover/modal） */`。
- [ ] **Step 5: 测试与冒烟。** `MainShell.test.ts:444` 的既有 `banner` 变量增加 `expect(banner.classes()).toContain('shell__thin-banner')`；`:773` 将单行断言拆为 `const banner = w.get('[data-testid="cards-sync-banner"]')` 后分别断言 text 与 class；`:838` 用 `const reconnectBanner = w.get('[data-testid="reconnect-banner"]')` 断言共享类，再保留 `:844` 的消失断言。R6.5-C2/C3 的全局 grep 作为其余纯 CSS 替换的源码锁。运行 `pnpm vitest run src/views/MainShell.test.ts && pnpm test && pnpm build`，冒烟三横幅、FolderPicker 四按钮、SessionRow/最近会话行高、todo check 尺寸和全部 disabled 控件。

---

## oracle 裁决定稿记录（2026-08-22，全部已回填进各任务；裁决 2 经用户批准采纳）

1. **主题切换按钮**：单按钮三态循环，LeftPane 头部右端；图标随偏好轮换（auto=contrast / light=sun / dark=moon）。→ R2.2
2. **深色默认发送钮**：新令牌 `--composer-accent-default`（深色=color-mix(primary 60%, black)，浅色=primary），fallback 链替换。**用户已批准**。→ R3.3 Step 0
3. **0.4rem 取整**：→ sp-2（8px，就近偏松），映射表维持原样。→ R4.1
4. **紧凑时间单位**：「秒/分/时/天」维持方案。→ R5.1
5. **--control-height**：本轮单令牌不成族，注释已注明成族条件。→ R4.1
6. **工具类归置**：style.css utility 区（.spinner 之后），命名 .truncate-single/.banner-error/.btn-mini，不开 utilities.css。→ R6.1/R6.2
7. **行内 code 字号**：统一 13px（var(--fs-code)），消除 1px 差。→ R1.3
8. **色板压暗分档**：paletteForegroundColor(hex, targetCr)，文字 4.6 / 图标 3.05。→ R3.1/R3.2
9. **表面/阴影命名**：本轮零迁移。此后任何批次触碰 `--surface-container-high` 消费者时顺手改指 `--surface-c-high`，消费者清零后删别名（--surface-raised 同理）；阴影两前缀语义成文：--elev-*=组件浮起，--shadow-*=临时浮层（R6.5 补注释行）。
10. **禁用态**：统一 0.45 不调值；若观感反馈不佳，唯一修法是禁用态表面化样式（灰底灰字），禁止回调 opacity。
11. **.btn-mini 三态**：透明黑混合 hover/active + dur-fast 过渡；banner-error 保持纯静态；active 不缩放。→ R6.1

**oracle 风险记录（执行时对照）**：C1 R3.2 浅色同屏「鲜色选中底 + 压暗 glyph」色相漂移需冒烟目检（分档后已减小）；C2 裁决 2 深蓝默认钮已获用户批准；C3 Shiki 深色发闷只调消费端背景令牌、禁引 GitHub 底色（R1.1-C3）；C4 禁用态 0.45 落差大可接受；C5 truncate 半迁移态——R6.2 除 ellipsis grep 外须复核 white-space:nowrap 成组删除。

## Criterion Ownership Matrix

| Criterion | 规格来源 | Owner | 验证 | Final-only |
|---|---|---|---|---|
| Shiki 三分支解析 CSS | ① | R1.1 | renderer.test.ts 源码正则 + 手动双主题冒烟 | N |
| pending/面包屑改 on-surface-variant | ④ | R1.2 | `rg "color:\s*var\(--outline\)"` → 0 | N |
| code 13px / 行内 12px 走令牌 | ⑧/⑩ | R1.3 | `rg "font-size:\s*(12|13)px" src --glob '*.{css,vue}'` → 0 | N |
| 6 死令牌删除 | ⑧ | R1.4 | rg 六名 → 0 | N |
| 抗锯齿仅暗色生效 | ⑪ | R1.5 | rg -c → 2 | N |
| useTheme 三态+持久化+降级 | ② | R2.1 | useTheme.test.ts 6 用例 | N |
| 切换按钮 UI + 头部测试更新 | ② | R2.2 | LeftPane.test.ts + 手动循环/刷新/系统暗冒烟 | N |
| 16 色浅色前景 CR≥4.6 且保持 16 个唯一输出 | ③ | R3.1 | useDirectoryColor.test.ts 表驱动 | N |
| ✓/glyph 双变量三分支消费 | ③ | R3.2 | ContextTab/SessionRow style 变量断言 + 双主题冒烟 | N |
| SessionRow hex alpha 拼接改 color-mix | ⑫ | R3.2 | SessionRow raw-source 拒绝 `${hash}2E` + style 精确断言 | N |
| hover/active accentForeground、恒白本体 | ⑤ | R3.3 | ChatComposer.test.ts 场景②③④更新版 | N |
| --composer-accent-default 深蓝默认钮（裁决 2，用户已批准） | ⑤ | R3.3 | style.css 三块含令牌 + fallback 链 grep + 深色默认态冒烟 | N |
| 两卡 rem 清零 + action-cards 共享层 | ⑥ | R4.1 | 两卡 raw-source + scoped rg rem/36px → 0 | N |
| 紧凑时间中文化 | ⑦a | R5.1 | time.test.ts 更新版 | N |
| Intl/dt 中文化 | ⑦a | R5.2 | 两处 en-US rg → 0 + ProviderErrorCard dt 精确断言 | N |
| banner/btn-mini 四组件消费 | ⑨ | R6.1 | 四组件 class 断言 + 全量测试 | N |
| truncate-single 23 声明/14 文件清扫 | ⑨ | R6.2 | components Vue 中 ellipsis rg → 0 | N |
| transition 时长令牌化（新增 3 档、既有 2 档不动）且曲线不变 | ⑨ | R6.3 | transition 声明硬编码时长 rg → 0 + QuestionCard raw-source | N |
| ActionsMenu spinner 复用全局类 | ⑨ | R6.4 | rg actions-menu-spin → 0 + classes 断言 | N |
| MainShell 三胞胎合并 | ⑨ | R6.5 | 三个既有 banner fixture 的共享类断言 | N |
| 36px/disabled opacity/30px/10px 杂项令牌化 | ⑩ | R4.1+R6.5 | 两条全局 rg → 0 + 尺寸冒烟 | N |
| 表面三代命名/双阴影前缀渐进项不做盲目重命名 | ⑫ | oracle/后续计划 | oracle 项 9 形成迁移顺序后另立任务 | **Y** |
| 每批次 build=部署生效 | AGENTS.md | 全部 | 每任务 pnpm test && pnpm build | **Y** |
| 三主题块 49 令牌名对齐不回归 | ② | R2 | 最终全量 diff 审查 | **Y** |
| CSP 不破坏（无新 inline 元素） | 约束 | 全部 | 最终全量 diff 审查 | **Y** |

## fixer-sgpt 完善记录

1. **MainShell 路径矛盾**：所有引用均核对为 `src/views/MainShell.vue` / `src/views/MainShell.test.ts`，未使用不存在的 `src/components/MainShell.vue`。
2. **Shiki 锚点与测试正则矛盾**：真实调用在 `src/markdown/renderer.ts:193-194`，style 白名单在 `:486-488`；原 media 正则无法跨过 `@media {`，已改为可匹配嵌套规则的 `[\s\S]*?` 版本。
3. **主题测试单例/监听器风险**：原方案未保证 `initTheme()` 重读持久化值，且每次初始化可能重复监听；已规定模块仅缓存一个 `MediaQueryList`/listener，并在每次 `initTheme()` 先执行 `preference.value = readPreference()`。
4. **主题图标坐标系矛盾**：拟用的 contrast path 是 24×24 坐标，不是 Material Symbols 960 坐标；已改为复用 `materialIcon()` 默认 `viewBox='0 0 24 24'`。
5. **LeftPane 测试契约矛盾**：既有 `LeftPane.test.ts:113-119` 锁定的是「DNS + wordmark、无 logo/actions」，不是泛化头部快照；已保留全部旧断言并精确新增 theme-toggle SVG、三次点击、解析后 `data-theme` 与 localStorage 断言。
6. **色板导出面矛盾**：`DIRECTORY_PALETTE` 已导出，但 `contrastRatio` 在 `src/composables/useDirectoryColor.ts:66` 仍是私有函数；已明确要求将其改为命名导出，并保留测试内独立 `contrast()` 作交叉验证。
7. **ChatComposer 子串陷阱**：既有 `not.toContain('--composer-on-accent')` 会把新增的 `--composer-on-accent-hover` 误判失败；已改为只拒绝完整 CSS 自定义属性名的 `/(?:^|;)\s*--composer-on-accent\s*:/`。
8. **time.test 期望值矛盾**：真实紧凑断言是 `59s/1s/1s/1m/6m/59m/1h/9h/23h/1d/3d/6d`，绝对日期是 `2026-8-9`、`2025-12-31`；R5.1 已逐项列出中文替换并锁定不变项。
9. **QuestionCard 分工冲突**：三处 ellipsis 位于 `QuestionCard.vue:305/:323/:349`，collapse transition 位于 `:356`；R4.1 明确保留，分别只由 R6.2/R6.3 修改，避免同一声明跨任务重复处理。
10. **ellipsis 数量矛盾**：源码是 23 个声明、14 个 Vue 文件，不是 16 文件；R6.2 已列全 14 文件、所有 selector，并补充 grouped selector 与 ConnectionDiagnostics 8 个 DOM 消费点。
11. **transition 数值/曲线矛盾**：`ChatMessageList.vue:502` 为 180ms，不是 200ms；源码共有 120/160/180/200/300ms 五档。R6.3 改为五档时长令牌，保留原 `ease`/`ease-out`，不再把不同曲线强行统一。
12. **ActionsMenu spinner 尺寸矛盾**：私有 spinner 当前已是 14×14、0.8s，不存在 12→14px 变化；R6.4 改为 14→14px，仅复用全局边框/动画/keyframes。
13. **36px 与 disabled opacity 覆盖不足**：硬编码不只存在于两张问询卡；R4.1 负责 PermissionCard/QuestionCard/ChatComposer，R6.5 继续覆盖 FolderPickerDialog/RecentSessionsSection/SessionRow，并清理核对到的全部 16 处 disabled `.45/.5/.6` 声明。
14. **审计⑩ FilesTab 漂移**：当前 `src/components/panes/FilesTab.vue` 已无报告所述 2.5px 偏移，且 `:257` 已有 `--file-title-control-size:30px`；方案不制造虚假改动，改为记录该审计项已被后续源码消解。
15. **SessionRow `${hash}2E` 归属不清**：已从 oracle 待定改为 R3.2 明确实施 `color-mix(in srgb, <hash> 18%, transparent)`，并增加 raw-source 拒绝旧拼接的验收；oracle 只保留表面/阴影命名的渐进规划。
16. **测试命令核对**：`package.json` 的 `test` 为 `vitest run`、`build` 为 `vue-tsc -b && vite build`；方案统一使用存在的 `pnpm vitest run <test files>` 做定向测试，并在任务结束执行 `pnpm test && pnpm build`。
17. **R1.5 暗色抗锯齿值与选择器矛盾**：原方案误写为 `.dark body` + `auto`；当前 `src/style.css:139-146` 的真实规则是 `:root[data-theme='dark'] body` 与系统暗色 media 内 `body`，两者均为 `-webkit-font-smoothing: antialiased`。现方案只删除 `html:348` 的全局声明，保留两条真实暗色声明和值。

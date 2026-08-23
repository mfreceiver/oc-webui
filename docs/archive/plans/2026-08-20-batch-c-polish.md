> **[ARCHIVED @ 2026-08-23]** Batch C Polish 实施计划（已执行完毕）。原路径 docs/ocmar/plans/2026-08-20-batch-c-polish.md。
# Batch C Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use ocmar-subagent-driven-development (recommended) or ocmar-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成 `docs/archive/design-audit.md` 批次 C（#13、#16–24），在不改变三栏信息架构的前提下统一语义色、字号、toast、代码块工具栏、数字排版、动效与会话行密度。

**Architecture:** 将改动拆为四个独立写域：基础视觉 token/语义消费、MainShell toast 状态机、Markdown 代码块渲染与事件委托、动效与会话密度。代码块保持 `renderMarkdown()` 的“纯 HTML 字符串 + DOMPurify”安全边界，不引入 Vue 动态组件或内联脚本；三个 Markdown 容器只增加统一点击委托。

**Tech Stack:** Vue 3 `<script setup>` / render function、TypeScript、Vite、Vitest + Vue Test Utils、markdown-it、Shiki、DOMPurify、CSS custom properties。

## Global Constraints

- 基线 release：`e078af1` / `v4.4.0`；本计划实施期间不提交、不打 tag、不部署，除非用户再次明确授权。
- 禁止新增自定义请求头；本批次不修改 SlimAPI wire/API 行为。
- UsageRing 阈值与语义固定：`<25% primary`、`25–49% info`、`50–74% warning`、`>=75% error`。
- 代码复制仅调用 `navigator.clipboard.writeText()`；禁止 `document.execCommand('copy')` fallback；Clipboard API 缺失时按钮仍显示。
- 复制失败反馈必须逐字为：`复制代码失败，请手动选择复制`。
- Markdown 原始 HTML 继续禁用；所有 fence 输出仍必须通过 DOMPurify；禁止内联事件属性和脚本。
- 主题相关 token 保持 light、显式 dark、`prefers-color-scheme: dark` 三区同步；显式 dark 与 prefers-dark 值必须相同。
- 行为变更执行 RED→GREEN；纯 CSS/文档变更以真实源文件 contract、定向组件测试、build 与视觉检查作为等价证据。
- 最终必跑：`pnpm build`、`npx vitest run`、`git diff --check`、`grep -rlP '\x00' src/`。

---

### Task 1: Semantic Tokens, Type Scale, and Numeric Typography

**Files:**
- Modify: `src/style.css`
- Modify: `src/components/panes/UsageRing.vue`
- Modify: `src/components/panes/UsageRing.test.ts`
- Modify: `src/components/QuestionCard.vue`
- Modify: `src/components/PermissionCard.vue`
- Modify: `src/components/panes/FolderPickerDialog.vue`
- Modify: `src/components/chat/StopConfirmDialog.vue`
- Modify: `src/components/chat/UserMessageRow.vue`
- Modify: `src/components/panes/ContextTab.vue`
- Modify: `src/components/panes/RightPane.vue`
- Modify: `tests/visual-contract.test.ts`

**Interfaces:**
- Consumes: existing `--usage-low-fg`, `--usage-medium-fg`, `--usage-high-fg`, `--usage-critical-fg`, `--fs-code`, `--fs-16`, `--fs-20`, `--on-error`, `--font-sans`, `--font-mono`.
- Produces: stable six-step type scale `11/12/13/14/16/20`; UsageRing CSS maps each `data-level` only to `--usage-*-fg`; all audited numeric metadata consumes `tabular-nums`.

**Acceptance Criteria:**
- `T1-C1`: `src/components/panes/UsageRing.test.ts` proves boundary values `24.99/25/49.99/50/74.99/75%` map to `low/medium/high/critical`; source CSS maps these levels to `--usage-low/medium/high/critical-fg` respectively.
- `T1-C2`: `tests/visual-contract.test.ts` proves `--fs-title: 16px`, `--fs-large: 20px`, `--fs-code: 13px`, `--fs-16: 16px`, `--fs-20: 20px`, and all three theme sections retain synchronized usage tokens and Noto Sans CJK fallback.
- `T1-C3`: `QuestionCard.vue`, `PermissionCard.vue`, and `FolderPickerDialog.vue` contain no audited `12.8px/13.6px/17px` equivalent declarations; they consume the nearest approved token.
- `T1-C4`: `StopConfirmDialog.vue` danger foreground is `var(--on-error)`; `UserMessageRow.vue` time, `ContextTab.vue` session ID, and relevant `RightPane.vue` numeric/tab metadata use `font-variant-numeric: tabular-nums`; IDs/paths use `var(--font-mono)` where applicable.

- [ ] **Step 1: Add RED boundary and source-contract tests**

In `src/components/panes/UsageRing.test.ts`, add an exact boundary table using the component's existing usage prop shape:

```ts
it.each([
  [0.2499, 'low'],
  [0.25, 'medium'],
  [0.4999, 'medium'],
  [0.5, 'high'],
  [0.7499, 'high'],
  [0.75, 'critical'],
] as const)('maps %.4f usage to %s', (ratio, expected) => {
  const wrapper = mountUsageRing(ratio)
  expect(wrapper.get('[data-testid="usage-ring"]').attributes('data-level')).toBe(expected)
})
```

Extend `tests/visual-contract.test.ts` with real-source assertions, not `wrapper.html()` scoped-style assertions:

```ts
expect(styleSource).toContain('--fs-title: 16px')
expect(styleSource).toContain('--fs-large: 20px')
expect(styleSource).toContain("'Noto Sans CJK SC'")
expect(usageRingSource).toContain('[data-level="medium"] { --usage-color: var(--usage-medium-fg); }')
expect(stopConfirmSource).toContain('color: var(--on-error)')
```

- [ ] **Step 2: Run RED tests**

Run:

```bash
npx vitest run src/components/panes/UsageRing.test.ts tests/visual-contract.test.ts --reporter=verbose
```

Expected: FAIL because medium still consumes the old success color and type-scale/source contracts are not yet satisfied.

- [ ] **Step 3: Apply the minimal semantic/type migration**

Use the existing threshold computation unchanged. Replace only level color consumption:

```css
[data-level="low"] { --usage-color: var(--usage-low-fg); }
[data-level="medium"] { --usage-color: var(--usage-medium-fg); }
[data-level="high"] { --usage-color: var(--usage-high-fg); }
[data-level="critical"] { --usage-color: var(--usage-critical-fg); }
```

In the common token block use:

```css
--fs-title: 16px;
--fs-large: 20px;
--fs-code: 13px;
--fs-16: 16px;
--fs-20: 20px;
```

Replace only the audited fragmented sizes with the closest approved token. Do not globally rewrite every literal size. Apply:

```css
/* QuestionCard / PermissionCard small metadata */
font-size: var(--fs-small);

/* FolderPickerDialog title */
font-size: var(--fs-16);

/* StopConfirmDialog danger button */
color: var(--on-error);

/* timestamps / IDs / agent·model values */
font-variant-numeric: tabular-nums;
```

Keep the existing `--font-sans` Noto fallback and `PermissionCard` `var(--font-mono)` usage; add tests rather than duplicate declarations.

- [ ] **Step 4: Run targeted verification**

Run:

```bash
npx vitest run src/components/panes/UsageRing.test.ts src/components/QuestionCard.test.ts src/components/PermissionCard.test.ts src/components/chat/StopConfirmDialog.test.ts src/components/panes/ContextTab.test.ts src/components/panes/RightPane.test.ts tests/visual-contract.test.ts --reporter=verbose
pnpm build
```

Expected: all tests PASS; build exits 0 with only the known chunk-size warning. Inspect 24/28/30/34/36/40/48/56px fixed-height controls for text clipping at 16/20px tokens.

- [ ] **Step 5: Record Task 1 diff**

```bash
git rev-parse HEAD
git diff --check -- src/style.css src/components/panes/UsageRing.vue src/components/panes/UsageRing.test.ts src/components/QuestionCard.vue src/components/PermissionCard.vue src/components/panes/FolderPickerDialog.vue src/components/chat/StopConfirmDialog.vue src/components/chat/UserMessageRow.vue src/components/panes/ContextTab.vue src/components/panes/RightPane.vue tests/visual-contract.test.ts
git diff --stat -- src/style.css src/components/panes/UsageRing.vue src/components/panes/UsageRing.test.ts src/components/QuestionCard.vue src/components/PermissionCard.vue src/components/panes/FolderPickerDialog.vue src/components/chat/StopConfirmDialog.vue src/components/chat/UserMessageRow.vue src/components/panes/ContextTab.vue src/components/panes/RightPane.vue tests/visual-contract.test.ts
```

---

### Task 2: Typed Toast Variants and Semantic Startup Success

**Files:**
- Modify: `src/views/MainShell.vue`
- Modify: `src/views/MainShell.test.ts`

**Interfaces:**
- Produces: `type ToastVariant = 'info' | 'success' | 'warning' | 'error'`; `interface ToastState { message: string; variant: ToastVariant }`; `function showToast(message: string, variant?: ToastVariant): void`.
- Consumes: existing `--toast-bg`, `--toast-fg`, `--toast-success-container`, `--toast-warning-container`, `--toast-error-container`, `--state-*-fg` tokens.

**Acceptance Criteria:**
- `T2-C1`: toast render node has `role="status"`, `data-variant`, and class `shell__toast--<variant>`; default variant is `info`.
- `T2-C2`: project linked and complete archive/delete results use success; partial child traversal and partial archive/delete use warning; caught failures and missing create directory use error; informational callers may omit the second argument.
- `T2-C3`: `MainShell.test.ts` uses fake timers to prove replacement clears the prior timer, exposes the latest message/variant, and removes the toast after 3200ms.
- `T2-C4`: `.startup__probe-summary--ok` consumes `var(--state-success-fg)` and no longer contains `#2e9e5b`.

- [ ] **Step 1: Write RED toast behavior tests**

Add tests that mount the shell with existing API stubs, trigger one success and one failure path, and assert:

```ts
expect(wrapper.get('[role="status"]').attributes('data-variant')).toBe('success')
expect(wrapper.get('[role="status"]').classes()).toContain('shell__toast--success')
expect(wrapper.get('[role="status"]').text()).toBe('项目已关联')
```

Add a fake-timer replacement test:

```ts
vi.useFakeTimers()
// trigger first toast, then second before 3200ms
await vi.advanceTimersByTimeAsync(3199)
expect(wrapper.get('[role="status"]').text()).toBe(secondMessage)
await vi.advanceTimersByTimeAsync(1)
expect(wrapper.find('[role="status"]').exists()).toBe(false)
```

- [ ] **Step 2: Run RED test**

```bash
npx vitest run src/views/MainShell.test.ts --reporter=verbose
```

Expected: FAIL because toast state is currently `string | null` and has no variant metadata.

- [ ] **Step 3: Implement typed toast state and call-site semantics**

Use:

```ts
type ToastVariant = 'info' | 'success' | 'warning' | 'error'
interface ToastState {
  message: string
  variant: ToastVariant
}

const toast = ref<ToastState | null>(null)
let toastTimer: ReturnType<typeof setTimeout> | undefined

function showToast(message: string, variant: ToastVariant = 'info'): void {
  toast.value = { message, variant }
  if (toastTimer !== undefined) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.value = null
    toastTimer = undefined
  }, 3200)
}
```

Render:

```ts
toast.value !== null
  ? h('div', {
      class: ['shell__toast', `shell__toast--${toast.value.variant}`],
      role: 'status',
      'data-variant': toast.value.variant,
    }, toast.value.message)
  : null
```

Use semantic variants at all seven current `showToast()` call sites. Do not infer success from wording inside the renderer; the action owner supplies the variant.

Add variant CSS that preserves the existing neutral info style and consumes the existing theme tokens:

```css
:deep(.shell__toast--success) {
  background: var(--toast-success-container);
  color: var(--state-success-fg);
}
:deep(.shell__toast--warning) {
  background: var(--toast-warning-container);
  color: var(--state-warning-fg);
}
:deep(.shell__toast--error) {
  background: var(--toast-error-container);
  color: var(--error);
}
```

Replace `#2e9e5b` with `var(--state-success-fg)`.

- [ ] **Step 4: Run GREEN and source checks**

```bash
npx vitest run src/views/MainShell.test.ts --reporter=verbose
pnpm build
grep -n "#2e9e5b" src/views/MainShell.vue
```

Expected: test and build PASS; grep returns no matches.

- [ ] **Step 5: Record Task 2 diff**

```bash
git diff --check -- src/views/MainShell.vue src/views/MainShell.test.ts
git diff --stat -- src/views/MainShell.vue src/views/MainShell.test.ts
```

---

### Task 3: Sanitized Code-Block Toolbar and Clipboard Feedback

**Files:**
- Create: `src/markdown/codeCopy.ts`
- Create: `src/markdown/codeCopy.test.ts`
- Modify: `src/markdown/renderer.ts`
- Modify: `src/markdown/renderer.test.ts`
- Modify: `src/styles/markdown.css`
- Modify: `src/components/chat/AssistantMessageRow.vue`
- Modify: `src/components/chat/AssistantMessageRow.test.ts`
- Modify: `src/components/chat/StreamingText.vue`
- Modify: `src/components/chat/StreamingText.test.ts`
- Modify: `src/components/chat/FrameworkNoticeCard.vue`
- Modify: `src/components/chat/FrameworkNoticeCard.test.ts`

**Interfaces:**
- Produces: `export function handleCodeCopyClick(event: MouseEvent): boolean` — synchronously reports whether a copy button handled the click and starts Clipboard work asynchronously.
- Produces renderer structure: `[data-code-block]`, `[data-code-language]`, `[data-code-copy]`, `[data-code-feedback][role="status"]`.
- Consumes: `navigator.clipboard.writeText`, existing injected `BODY_CLICK_KEY`, existing `renderMarkdown()` and DOMPurify boundary.

**Acceptance Criteria:**
- `T3-C1`: highlighted and fallback fences both render a sanitized `.md-code-block` wrapper with escaped language text, visible copy button, feedback status region, and exactly one nested `<pre><code>` block.
- `T3-C2`: raw Markdown HTML remains escaped; generated toolbar contains no `onclick`, script, `src`, or other request-capable attribute; DOMPurify retains only the required generated `button/class/data/aria/role/type` attributes.
- `T3-C3`: copy success sends the exact code `textContent` to Clipboard and reports `已复制`; rejection or missing Clipboard reports exactly `复制代码失败，请手动选择复制`; no `execCommand` call exists.
- `T3-C4`: clicks in AssistantMessageRow and StreamingText first delegate to code copy; non-copy clicks continue to `BODY_CLICK_KEY`; FrameworkNoticeCard copy works while its expand-toggle behavior remains unchanged.
- `T3-C5`: event delegation works after StreamingText switches from plain streaming content to done-state `v-html`, with no manual query scan or listener rebinding.
- `T3-C6`: FrameworkNoticeCard chevron uses the approved `transform 180ms ease-out` timing while its expand/collapse behavior remains unchanged.

- [ ] **Step 1: Write RED renderer and Clipboard tests**

In `src/markdown/renderer.test.ts`, add assertions for fallback and a supported Shiki language:

```ts
const html = renderMarkdown('```ts\nconst n = 1\n```')
const root = document.createElement('div')
root.innerHTML = html
expect(root.querySelectorAll('[data-code-block]')).toHaveLength(1)
expect(root.querySelector('[data-code-language]')?.textContent).toBe('ts')
expect(root.querySelector('[data-code-copy]')?.getAttribute('type')).toBe('button')
expect(root.querySelector('[data-code-feedback]')?.getAttribute('role')).toBe('status')
expect(root.querySelectorAll('pre code')).toHaveLength(1)
expect(html).not.toMatch(/onclick|<script|\ssrc=/i)
```

In `src/markdown/codeCopy.test.ts`, build a real DOM block and test success, rejection, missing API, nested button child target, and non-copy target. Stub only the browser boundary:

```ts
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: vi.fn().mockResolvedValue(undefined) },
})
expect(handleCodeCopyClick(clickEvent)).toBe(true)
expect(navigator.clipboard.writeText).toHaveBeenCalledWith('const n = 1\n')
await flushPromises()
expect(feedback.textContent).toBe('已复制')
```

For failure:

```ts
expect(feedback.textContent).toBe('复制代码失败，请手动选择复制')
expect(document.execCommand).not.toHaveBeenCalled()
```

- [ ] **Step 2: Run RED tests**

```bash
npx vitest run src/markdown/renderer.test.ts src/markdown/codeCopy.test.ts --reporter=verbose
```

Expected: FAIL because toolbar markup and `handleCodeCopyClick()` do not exist.

- [ ] **Step 3: Wrap both fence paths before sanitization**

Add an internal renderer helper:

```ts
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
```

Return `renderFenceBlock(...)` from both Shiki and escaped fallback branches. Do not add DOMPurify allowlist exceptions pre-emptively; first run the RED test. If DOMPurify removes a required generated attribute, add the narrowest `ADD_ATTR`/`ADD_TAGS` option at the single `purify.sanitize()` call and add a negative security assertion.

- [ ] **Step 4: Implement event-delegated Clipboard handling**

Implement `src/markdown/codeCopy.ts` with a `WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>` to reset feedback without leaking timers:

```ts
const RESET_MS = 2400
const resetTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>()

function setFeedback(button: HTMLButtonElement, message: string): void {
  const block = button.closest<HTMLElement>('[data-code-block]')
  const feedback = block?.querySelector<HTMLElement>('[data-code-feedback]')
  if (feedback === undefined || feedback === null) return
  feedback.textContent = message
  const previous = resetTimers.get(button)
  if (previous !== undefined) clearTimeout(previous)
  resetTimers.set(button, setTimeout(() => {
    feedback.textContent = ''
    resetTimers.delete(button)
  }, RESET_MS))
}

export function handleCodeCopyClick(event: MouseEvent): boolean {
  if (!(event.target instanceof Element)) return false
  const button = event.target.closest<HTMLButtonElement>('[data-code-copy]')
  if (button === null) return false
  event.preventDefault()
  event.stopPropagation()
  const code = button.closest('[data-code-block]')?.querySelector('code')?.textContent ?? ''
  const writeText = navigator.clipboard?.writeText
  if (typeof writeText !== 'function') {
    setFeedback(button, '复制代码失败，请手动选择复制')
    return true
  }
  void writeText.call(navigator.clipboard, code).then(
    () => setFeedback(button, '已复制'),
    () => setFeedback(button, '复制代码失败，请手动选择复制'),
  )
  return true
}
```

Do not reference `document.execCommand` in production code.

- [ ] **Step 5: Compose code-copy delegation with existing Markdown clicks**

In AssistantMessageRow and StreamingText, preserve file-link behavior:

```ts
function onMarkdownClick(event: MouseEvent): void {
  if (handleCodeCopyClick(event)) return
  onBodyClick?.(event)
}
```

Use `@click="onMarkdownClick"` on each `.markdown-content` host. In FrameworkNoticeCard, use `@click="handleCodeCopyClick"` on `.notice__md`; do not attach it to `.notice__head`.

Add component tests proving copy clicks do not reach the injected body handler and ordinary links still do.

- [ ] **Step 6: Add shared toolbar styling**

In `src/styles/markdown.css`, keep all code-block visual rules under `.markdown-content`:

```css
.markdown-content .md-code-block {
  overflow: hidden;
  margin: var(--sp-2) 0;
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-md);
  background: var(--surface-c-low);
}
.markdown-content .md-code-toolbar {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 32px;
  padding: 0 var(--sp-2) 0 var(--sp-3);
  border-bottom: 1px solid var(--outline-variant);
  color: var(--on-surface-variant);
  font-family: var(--font-mono);
  font-size: var(--fs-code);
}
.markdown-content .md-code-feedback { margin-left: auto; }
.markdown-content .md-code-copy {
  flex: none;
  min-height: 28px;
  padding: 0 var(--sp-2);
  border-radius: var(--r-sm);
  color: var(--on-surface);
}
.markdown-content .md-code-copy:hover { background: var(--surface-c); }
.markdown-content .md-code-block pre {
  margin: 0;
  border-radius: 0;
}
```

The existing global `:focus-visible` rule remains the focus affordance; do not suppress it.

Because this task already owns `FrameworkNoticeCard.vue`, also replace its audited chevron timing with the approved value:

```css
.notice__chevron {
  transition: transform 180ms ease-out;
}
```

- [ ] **Step 7: Run GREEN and security regression tests**

```bash
npx vitest run src/markdown/renderer.test.ts src/markdown/codeCopy.test.ts src/components/chat/AssistantMessageRow.test.ts src/components/chat/StreamingText.test.ts src/components/chat/FrameworkNoticeCard.test.ts --reporter=verbose
grep -R "execCommand.*copy" src/markdown src/components/chat
pnpm build
```

Expected: tests and build PASS; grep finds no new code-block fallback. Existing unrelated SessionActionMenu fallback may remain outside the searched paths.

- [ ] **Step 8: Record Task 3 diff**

```bash
git diff --check -- src/markdown src/styles/markdown.css src/components/chat/AssistantMessageRow.vue src/components/chat/AssistantMessageRow.test.ts src/components/chat/StreamingText.vue src/components/chat/StreamingText.test.ts src/components/chat/FrameworkNoticeCard.vue src/components/chat/FrameworkNoticeCard.test.ts
git diff --stat -- src/markdown src/styles/markdown.css src/components/chat/AssistantMessageRow.vue src/components/chat/AssistantMessageRow.test.ts src/components/chat/StreamingText.vue src/components/chat/StreamingText.test.ts src/components/chat/FrameworkNoticeCard.vue src/components/chat/FrameworkNoticeCard.test.ts
```

---

### Task 4: Motion Consistency and Session-Row Density

**Files:**
- Modify: `src/components/chat/RunningPill.vue`
- Modify: `src/components/chat/ChatComposer.vue`
- Modify: `src/components/panes/SessionRow.vue`
- Modify: `src/components/panes/SessionRow.test.ts`
- Create: `tests/batch-c-motion-contract.test.ts`

**Interfaces:**
- Consumes: global disabled opacity rule `.45`, `transform 180ms ease-out`, `prefers-reduced-motion: reduce`, existing SessionRow expand/click APIs.
- Produces: reduced-motion-safe running indicator; consistent composer disabled opacity; root and child session rows with at least 36px interactive height and less abrupt density shift.

**Acceptance Criteria:**
- `T4-C1`: RunningPill animation is disabled under `@media (prefers-reduced-motion: reduce)`; no other persistent animation is added.
- `T4-C2`: Composer send and stop disabled states both use `opacity: .45` and `cursor: not-allowed`.
- `T4-C3`: Session root rows use 48px height; child rows and their expand/select hit targets use at least 36px height; nesting and expand/collapse behavior are unchanged.
- `T4-C4`: Session subtitle time/ID values use `tabular-nums`; keyboard focus and hover elevation remain visible after density reduction.

- [ ] **Step 1: Write RED source contracts and SessionRow behavior checks**

Create `tests/batch-c-motion-contract.test.ts` with source assertions:

```ts
expect(runningPillSource).toMatch(/prefers-reduced-motion:\s*reduce/)
expect(chatComposerSource.match(/opacity:\s*0\.45/g)?.length).toBeGreaterThanOrEqual(2)
expect(sessionRowSource).toContain('height: 48px')
expect(sessionRowSource).toMatch(/min-height:\s*36px/)
```

Keep `src/components/panes/SessionRow.test.ts` focused on observable interactions: parent click, expand button click, child selection, focusability, and no event double-fire after CSS/class adjustments.

- [ ] **Step 2: Run RED tests**

```bash
npx vitest run src/components/panes/SessionRow.test.ts tests/batch-c-motion-contract.test.ts --reporter=verbose
```

Expected: visual contract FAIL because current heights, disabled opacity, and reduced-motion rule do not match.

- [ ] **Step 3: Apply minimal motion and density changes**

Use:

```css
/* RunningPill */
@media (prefers-reduced-motion: reduce) {
  .running-pill__dot { animation: none; }
}

/* ChatComposer */
.composer__send:disabled,
.composer__stop:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* SessionRow */
.session-row { height: 48px; }
.session-row__child,
.session-row__expand,
.session-row__select { min-height: 36px; }
.session-row__subtitle-text { font-variant-numeric: tabular-nums; }
```

Adapt selector names to the existing template exactly; do not add wrapper elements unless a 36px hit target cannot be achieved with existing nodes. Preserve current 30px nesting geometry unless visual inspection proves text collision.

- [ ] **Step 4: Run GREEN and fixed-height visual checks**

```bash
npx vitest run src/components/panes/SessionRow.test.ts src/components/chat/ChatComposer.test.ts tests/batch-c-motion-contract.test.ts --reporter=verbose
pnpm build
```

Expected: PASS. Manually inspect desktop three-column, two-column, and one-column drawer layouts at 100% and 125% browser zoom; confirm root/child rows remain distinguishable and no text clips.

- [ ] **Step 5: Record Task 4 diff**

```bash
git diff --check -- src/components/chat/RunningPill.vue src/components/chat/ChatComposer.vue src/components/panes/SessionRow.vue src/components/panes/SessionRow.test.ts tests/batch-c-motion-contract.test.ts
git diff --stat -- src/components/chat/RunningPill.vue src/components/chat/ChatComposer.vue src/components/panes/SessionRow.vue src/components/panes/SessionRow.test.ts tests/batch-c-motion-contract.test.ts
```

---

## Pre-Final Integration Verification

- [ ] Reconcile all four task diffs and confirm no writer touched another task's files.
- [ ] Inspect `git diff --check` and the complete `git diff --stat` from baseline `e078af1`.
- [ ] Run all targeted suites named in Tasks 1–4.
- [ ] Run `pnpm build`; expected exit 0, existing chunk >500kB warning allowed.
- [ ] Run `npx vitest run`; expected all tests green.
- [ ] Run `grep -rlP '\x00' src/`; expected empty output.
- [ ] Run `grep -R "execCommand.*copy" src/markdown src/components/chat`; expected no code-block fallback.
- [ ] Visually inspect light, explicit dark, and OS prefers-dark themes; 3/2/1-column layouts; code blocks with long lines, unknown language, empty language, Clipboard success/failure; toast info/success/warning/error; SessionRow root/child focus/hover.
- [ ] Reuse `rev-sgpt` only after all writer lanes reconcile; review against this plan and `docs/archive/design-audit.md` #13/#16–24.

## Criterion Ownership Matrix

| Criterion ID | Spec requirement | Owner task | Cross-task deps | Verification | Final-only? |
|---|---|---|---|---|---|
| T1-C1 | UsageRing 25/50/75 semantic levels | Task 1 | — | UsageRing boundary tests + source contract PASS | N |
| T1-C2 | 11/12/13/14/16/20 type scale and theme sync | Task 1 | — | visual-contract PASS | N |
| T1-C3 | Remove audited fragmented sizes | Task 1 | — | source grep + build + fixed-height visual check | N |
| T1-C4 | danger foreground, numeric and mono usage | Task 1 | Task 4 for SessionRow subtitle | targeted tests + source inspection | N |
| T2-C1 | Typed toast render metadata | Task 2 | — | MainShell test PASS | N |
| T2-C2 | Semantic toast variants at action owners | Task 2 | — | MainShell success/warning/error path tests PASS | N |
| T2-C3 | Toast timer replacement | Task 2 | — | fake-timer test PASS | N |
| T2-C4 | Startup success token | Task 2 | — | source grep has no `#2e9e5b` | N |
| T3-C1 | Fence toolbar structure | Task 3 | Task 1 `--fs-code` | renderer tests PASS | N |
| T3-C2 | Sanitizer/security boundary | Task 3 | — | renderer security suite PASS | N |
| T3-C3 | Clipboard-only success/failure feedback | Task 3 | — | codeCopy tests PASS; no `execCommand` in code-block paths | N |
| T3-C4 | Three Markdown consumers delegate correctly | Task 3 | — | three component suites PASS | N |
| T3-C5 | Streaming done-state needs no rebinding | Task 3 | — | StreamingText transition/click test PASS | N |
| T3-C6 | FrameworkNotice chevron timing | Task 3 | — | source inspection + FrameworkNotice tests PASS | N |
| T4-C1 | Reduced-motion running indicator | Task 4 | — | source contract PASS | N |
| T4-C2 | Unified disabled opacity | Task 4 | — | visual-contract + Composer tests PASS | N |
| T4-C3 | Root/child row density and hit areas | Task 4 | — | SessionRow tests + visual check | N |
| T4-C4 | Session numeric typography and interaction preservation | Task 4 | Task 1 | SessionRow tests + source inspection | N |
| FINAL-C1 | All three theme modes and responsive layouts remain coherent | Integration | Tasks 1–4 | manual visual matrix + build | Y |
| FINAL-C2 | Complete batch introduces no regressions | Integration | Tasks 1–4 | full Vitest, NUL scan, diff check, rev-sgpt | Y |

## Plan Self-Review

- Spec coverage: #13 and #16–24 each have one owner; #24 is already implemented and is locked by Task 1 contract rather than duplicated.
- Placeholder scan: no TBD/TODO/“similar to” steps; code behavior and verification commands are explicit.
- Type consistency: `ToastVariant`, `ToastState`, `showToast()`, and `handleCodeCopyClick(event: MouseEvent): boolean` each have a single defining task and consumer list.
- Security consistency: toolbar HTML is generated internally, sanitized once at the existing boundary, has no inline handler, and Clipboard behavior is attached only by Vue event delegation.

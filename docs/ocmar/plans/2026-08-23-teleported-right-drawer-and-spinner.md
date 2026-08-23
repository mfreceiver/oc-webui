# Teleported Right Drawer and Spinner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use ocmar-subagent-driven-development (recommended) or ocmar-executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore continuously rotating loading indicators and make the narrow-layout right sidebar reliably visible from a viewport-right context trigger without removing its session, context, file, or diff capabilities.

**Architecture:** In `layout === 'one'`, render the existing right drawer through Vue `Teleport` into `document.body`; keep desktop rendering in its current shell grid location. Move the teleported drawer's structural CSS to the global stylesheet so scoped-selector ancestry cannot disappear across the portal boundary. Keep the chat content measure constrained, but let the topbar span the full center viewport so the context ring sits at the viewport-right edge. Exempt only `.spinner` from the global reduced-motion animation clamp.

**Tech Stack:** Vue 3 render functions and `Teleport`, TypeScript, scoped/global CSS, Vitest, Vue Test Utils, happy-dom, Vite.

## Global Constraints

- Preserve the existing `RightPane` tabs and data flow: 会话信息, 文件, Diff.
- Preserve one-layout drawer mutual exclusion, overlay close, Escape close, focus return, `aria-hidden`, and `inert` behavior.
- Desktop right-rail docking, floating, pinning, drag sizing, and width solver behavior must not change.
- The narrow-layout context ring must be at the viewport's top-right, not constrained by `--chat-measure`.
- Under `prefers-reduced-motion: reduce`, only `.spinner` keeps its `0.8s linear infinite` rotation; all other animations/transitions remain clamped to `0.01ms` and one iteration.
- Do not add dependencies or introduce a second right-pane implementation.
- Use existing design tokens from `src/style.css`.
- Do not commit unless the user explicitly asks.
- Completion requires `pnpm test` followed by `pnpm build`; `dist/` is the deployed artifact and must not be rsynced.

---

### Task 1: Reduced-motion Spinner Exception

**Files:**
- Modify: `src/style.css:527-538`
- Test: `src/views/MainShell.test.ts:1572-1578`

**Interfaces:**
- Consumes: global `.spinner` and `@keyframes spin` declarations in `src/style.css:420-435`.
- Produces: a reduced-motion contract in which `.spinner` still evaluates to `animation: spin 0.8s linear infinite` while all other motion remains suppressed.

**Acceptance Criteria:**
- `T1-C1`: `pnpm vitest run src/views/MainShell.test.ts` passes a source-contract test proving the reduced-motion block contains a later `.spinner` override with `animation-duration: 0.8s !important` and `animation-iteration-count: infinite !important`.
- `T1-C2`: The same test proves the universal reduced-motion rule still contains `transition-duration: 0.01ms !important` and `animation-iteration-count: 1 !important`.

- [ ] **Step 1: Write the failing source-contract test**

Add this test beside the existing reduced-motion assertion in `src/views/MainShell.test.ts`:

```ts
it('reduced-motion 仅豁免 spinner：保持 0.8s linear infinite，其余动画仍压缩为单次', async () => {
  const css = await readFile('src/style.css', 'utf8')
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\*,[\s\S]*?animation-iteration-count:\s*1 !important/,
  )
  expect(css).toMatch(
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.spinner\s*\{[^}]*animation-duration:\s*0\.8s !important;[^}]*animation-iteration-count:\s*infinite !important;/,
  )
})
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `pnpm vitest run src/views/MainShell.test.ts`

Expected: FAIL because the reduced-motion block has no `.spinner` exception.

- [ ] **Step 3: Add the minimal spinner exception**

Append inside the existing reduced-motion media query in `src/style.css` after the universal selector:

```css
  .spinner {
    animation-duration: 0.8s !important;
    animation-iteration-count: infinite !important;
  }
```

Do not override transitions or restore animation for any other selector.

- [ ] **Step 4: Run the focused test and confirm GREEN**

Run: `pnpm vitest run src/views/MainShell.test.ts`

Expected: PASS.

- [ ] **Step 5: Record the task diff**

```bash
git rev-parse HEAD
git diff --stat HEAD -- src/style.css src/views/MainShell.test.ts
```

---

### Task 2: Teleport the Narrow Right Drawer

**Files:**
- Modify: `src/views/MainShell.vue:24,1293-1307,1310-1650,2195-2231`
- Modify: `src/style.css:285-295,519-565`
- Test: `src/views/MainShell.test.ts:999-1159,1561-1640`

**Interfaces:**
- Consumes: `layout: Ref<'desktop' | 'one'>`, `rightOpen`, `showOverlay`, `closeDrawers`, `RightPane`, and the existing `shell__right--drawer` class/a11y state.
- Produces: `h(Teleport, { to: 'body', disabled: layout.value !== 'one' }, [rightPaneVNode])`; the same right-pane vnode is in-place on desktop and under `document.body` in one layout.

**Acceptance Criteria:**
- `T2-C1`: With `breakpointRef.value = 'one'`, `document.body.querySelector('.shell__right--drawer')` exists outside `[data-testid="shell"]`; after clicking the context trigger it has `is-open`, contains `[data-testid="right-pane"]`, and exposes all three tabs.
- `T2-C2`: Closed teleported drawer has `aria-hidden="true"` and `inert`; open drawer has neither.
- `T2-C3`: Overlay click and Escape still close the drawer and restore focus to the context trigger when focus was inside the drawer.
- `T2-C4`: With `breakpointRef.value = 'desktop'`, `.shell__right` remains inside `[data-testid="shell"]`, has no drawer class, and all existing dock/float tests pass.
- `T2-C5`: The teleported drawer has a nonzero fallback width, opaque pane background, right-edge border/shadow, and `z-index: var(--z-drawer)` from global CSS.

- [ ] **Step 1: Add body-query helpers and a failing Teleport test**

In `src/views/MainShell.test.ts`, add helpers scoped to the drawer describe:

```ts
function bodyRightDrawer(): HTMLElement {
  const drawer = document.body.querySelector<HTMLElement>('.shell__right--drawer')
  if (drawer === null) throw new Error('未找到 teleported right drawer')
  return drawer
}

function bodyOverlay(): HTMLElement {
  const overlay = document.body.querySelector<HTMLElement>('.shell__overlay')
  if (overlay === null) throw new Error('未找到 drawer overlay')
  return overlay
}
```

Add the test:

```ts
it('one 档右栏 Teleport 到 body：打开后面板与三个 tab 可见，desktop 仍留在 shell', async () => {
  breakpointRef.value = 'one'
  const w = await mountShell()
  await selectFirstSession(w)
  await openRightViaTopBar(w)

  const shell = w.get('[data-testid="shell"]').element
  const drawer = bodyRightDrawer()
  expect(shell.contains(drawer)).toBe(false)
  expect(drawer.classList.contains('is-open')).toBe(true)
  expect(drawer.querySelector('[data-testid="right-pane"]')).not.toBeNull()
  expect(Array.from(drawer.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent)).toEqual([
    '会话信息',
    '文件',
    'Diff',
  ])

  w.unmount()
  breakpointRef.value = 'desktop'
  const desktop = await mountShell()
  await selectFirstSession(desktop)
  expect(desktop.get('[data-testid="shell"]').element.contains(desktop.get('.shell__right').element)).toBe(true)
  expect(desktop.find('.shell__right--drawer').exists()).toBe(false)
})
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `pnpm vitest run src/views/MainShell.test.ts`

Expected: FAIL because the one-layout right drawer is still a descendant of the shell.

- [ ] **Step 3: Build one reusable right-pane vnode and route it through Teleport**

Update the Vue import in `src/views/MainShell.vue`:

```ts
import {
  Teleport,
  computed,
  defineComponent,
  h,
  nextTick,
  onMounted,
  onScopeDispose,
  onUnmounted,
  reactive,
  ref,
  watch,
} from 'vue'
```

Inside the render function, extract the current right-pane `h('div', ...)` expression into `const rightPaneVNode = h(...)`. Render it in the child array as:

```ts
h(
  Teleport,
  { to: 'body', disabled: layout.value !== 'one' },
  [rightPaneVNode],
)
```

Do not duplicate `RightPane`; do not change its props, pin rules, event handlers, `aria-hidden`, `inert`, or class computation.

- [ ] **Step 4: Move portal-sensitive right-drawer CSS to the global stylesheet**

Remove the right-drawer structural declarations from the scoped block in `src/views/MainShell.vue` and place globally in `src/style.css`:

```css
.shell__right--drawer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: var(--z-drawer);
  width: var(--drawer-right-width, min(400px, 90vw));
  min-width: min(280px, 90vw);
  overflow: hidden;
  background: var(--surface-c-low);
  border-left: 1px solid var(--outline-variant);
  box-shadow: var(--elev-2);
  transform: translateX(100%);
  transition: transform var(--dur-base) ease-out;
}

.shell__right--drawer.is-open {
  transform: translateX(0);
}

.shell__right--drawer > .right-pane {
  height: 100%;
}
```

The left drawer remains in the scoped block. Retain `.shell__overlay` at `z-index: var(--z-pane)`; if the implementation teleports the overlay alongside the right drawer, move its CSS global in the same step and preserve `drawer(30) > overlay(20)`.

- [ ] **Step 5: Update one-layout tests to query the real Teleport target**

Replace one-layout-only `w.find/get('.shell__right--drawer...')` calls with `bodyRightDrawer()` and dispatch clicks through real DOM nodes. Keep desktop assertions wrapper-local. Add `afterEach` cleanup if necessary:

```ts
document.body.querySelectorAll('.shell__right--drawer, .shell__overlay').forEach((node) => node.remove())
```

Do not stub `Teleport` in the new behavior tests; the test must prove the actual DOM boundary.

- [ ] **Step 6: Verify a11y, close behavior, and CSS contracts**

Add or adapt assertions so the real teleported element proves:

```ts
expect(bodyRightDrawer().getAttribute('aria-hidden')).toBe('true')
expect(bodyRightDrawer().hasAttribute('inert')).toBe(true)
// after opening
expect(bodyRightDrawer().hasAttribute('aria-hidden')).toBe(false)
expect(bodyRightDrawer().hasAttribute('inert')).toBe(false)
```

Add a source-contract assertion for the global drawer rule:

```ts
const css = await readFile('src/style.css', 'utf8')
expect(css).toMatch(/\.shell__right--drawer\s*\{[^}]*width:\s*var\(--drawer-right-width,\s*min\(400px,\s*90vw\)\)/)
expect(css).toMatch(/\.shell__right--drawer\s*\{[^}]*z-index:\s*var\(--z-drawer\)/)
```

- [ ] **Step 7: Run the focused tests and confirm GREEN**

Run: `pnpm vitest run src/views/MainShell.test.ts src/components/panes/RightPane.test.ts`

Expected: PASS.

- [ ] **Step 8: Record the task diff**

```bash
git diff --stat HEAD -- src/views/MainShell.vue src/style.css src/views/MainShell.test.ts src/components/panes/RightPane.test.ts
```

---

### Task 3: Put the Context Ring at the Narrow Viewport Right Edge

**Files:**
- Modify: `src/components/chat/ChatView.vue:1758-1770,1947-1968`
- Test: `src/components/chat/ChatView.test.ts:440-448`
- Test: `src/components/chat/ChatTopBar.test.ts:18-32`

**Interfaces:**
- Consumes: `ChatTopBar`'s existing `toggleLeft`, `toggleRight`, and context usage props.
- Produces: a full-width `.chat-view__topbar-band > ChatTopBar` while `.chat-view__content` alone consumes `--chat-measure`.

**Acceptance Criteria:**
- `T3-C1`: Source/DOM test proves `ChatTopBar` is a direct child of `.chat-view__topbar-band` rather than `.chat-view__measure`.
- `T3-C2`: `.chat-view__topbar-band` and `.chat-topbar` remain `width: 100%`; the context button remains the 40px right flex cell and emits `toggleRight` exactly once.
- `T3-C3`: `.chat-view__content` remains constrained by `width: min(100%, var(--chat-measure, 1080px))` and is centered with `margin-inline: auto`; message/composer layout does not widen.

- [ ] **Step 1: Write the failing topbar-boundary test**

In `src/components/chat/ChatView.test.ts`, add:

```ts
it('顶栏跨满中轨：UsageRing 不受 chat measure 约束，内容列仍受 1080px 上限', async () => {
  const source = await import('./ChatView.vue?raw')
  expect(source.default).toMatch(
    /<div class="chat-view__topbar-band">\s*<ChatTopBar/,
  )
  expect(source.default).not.toMatch(
    /<div class="chat-view__topbar-band">\s*<div class="chat-view__measure">/,
  )
  expect(source.default).toMatch(
    /\.chat-view__content\s*\{[^}]*width:\s*min\(100%,\s*var\(--chat-measure,\s*1080px\)\)[^}]*margin-inline:\s*auto/,
  )
})
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `pnpm vitest run src/components/chat/ChatView.test.ts src/components/chat/ChatTopBar.test.ts`

Expected: FAIL because `ChatTopBar` is nested in `.chat-view__measure` and content centering relies on ineffective `align-self`.

- [ ] **Step 3: Move only ChatTopBar outside the measure wrapper**

Change the template to:

```vue
<div class="chat-view__topbar-band">
  <ChatTopBar
    :title="topbarTitle"
    :full-title="topbarTitleFull"
    :show-left-toggle="showLeftToggle"
    :show-right-toggle="showRightToggle"
    :context-usage="contextUsage"
    @toggle-left="emit('toggleLeft')"
    @toggle-right="emit('toggleRight')"
  />
</div>
```

Remove the now-unused `.chat-view__measure` wrapper and selector. Keep the content width constraint and center it explicitly:

```css
.chat-view__content {
  position: relative;
  z-index: var(--z-raised);
  width: min(100%, var(--chat-measure, 1080px));
  margin-inline: auto;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
```

- [ ] **Step 4: Verify existing trigger semantics remain GREEN**

Run: `pnpm vitest run src/components/chat/ChatView.test.ts src/components/chat/ChatTopBar.test.ts`

Expected: PASS, including the existing single `toggleRight` emission assertion.

- [ ] **Step 5: Record the task diff**

```bash
git diff --stat HEAD -- src/components/chat/ChatView.vue src/components/chat/ChatView.test.ts src/components/chat/ChatTopBar.test.ts
```

---

### Task 4: Whole-Application Verification and Deployment Build

**Files:**
- Verify: all modified files from Tasks 1-3
- Build artifact: `dist/`

**Interfaces:**
- Consumes: completed Tasks 1-3.
- Produces: full-suite and production-build evidence for the deployed static artifact.

**Acceptance Criteria:**
- `T4-C1`: `pnpm test` exits 0 with all Vitest tests passing.
- `T4-C2`: `pnpm build` exits 0 after `vue-tsc -b` and Vite production build; `dist/` is refreshed.
- `T4-C3`: Git diff contains no unrelated source changes and no rsync/deployment copy was performed.

- [ ] **Step 1: Run the full test suite**

Run: `pnpm test`

Expected: exit code 0; no failing tests.

- [ ] **Step 2: Build the deployed static artifact**

Run: `pnpm build`

Expected: exit code 0; TypeScript and Vite build complete successfully and refresh `dist/`.

- [ ] **Step 3: Inspect final working-tree scope**

```bash
git status --short
git diff --stat HEAD
git diff -- src/style.css src/views/MainShell.vue src/views/MainShell.test.ts src/components/chat/ChatView.vue src/components/chat/ChatView.test.ts src/components/chat/ChatTopBar.test.ts src/components/panes/RightPane.test.ts
```

Expected: only the approved plan/source/test changes plus generated `dist/` state already governed by repository ignore/tracking rules.

## Criterion Ownership Matrix

| Criterion ID | Spec requirement | Owner task | Cross-task deps | Verification (command/test + expected) | Final-only? |
|---|---|---|---|---|---|
| T1-C1 | Spinner rotates under reduced motion | Task 1 | — | `pnpm vitest run src/views/MainShell.test.ts` → PASS | N |
| T1-C2 | Other reduced motion remains suppressed | Task 1 | — | Same source-contract test → PASS | N |
| T2-C1 | Narrow right drawer is teleported and shows original tabs/content | Task 2 | — | `pnpm vitest run src/views/MainShell.test.ts` → PASS | N |
| T2-C2 | Teleported drawer preserves `aria-hidden`/`inert` | Task 2 | — | MainShell a11y test → PASS | N |
| T2-C3 | Overlay/Escape/focus-return behavior survives Teleport | Task 2 | — | MainShell interaction tests → PASS | N |
| T2-C4 | Desktop dock/float behavior is unchanged | Task 2 | — | Existing MainShell desktop tests → PASS | N |
| T2-C5 | Drawer has global structural CSS and width fallback | Task 2 | Task 1 shares `src/style.css` | MainShell source-contract test → PASS | N |
| T3-C1 | Context ring is outside message measure | Task 3 | — | ChatView source-contract test → PASS | N |
| T3-C2 | Context trigger remains viewport-right and emits once | Task 3 | — | ChatView + ChatTopBar tests → PASS | N |
| T3-C3 | Message content remains centered and capped at 1080px | Task 3 | — | ChatView source-contract test → PASS | N |
| T4-C1 | Full suite passes | Task 4 | Tasks 1-3 | `pnpm test` → exit 0 | Y |
| T4-C2 | Production artifact builds/deploys | Task 4 | Tasks 1-3 | `pnpm build` → exit 0 | Y |
| T4-C3 | Final diff is scoped and no rsync occurs | Task 4 | Tasks 1-3 | Git diff/status inspection | Y |

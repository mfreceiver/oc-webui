# v5 重写 · 工程基座笔记

记录 v5 全量重写第一波（工程基座 lane）开启的编译/构建基线，以及终验（final
validation）前必须完成的清理项。业务重写 wave 请勿在旧代码上消化这些基线带来的
报错——旧代码按计划整体删除。

## 本轮开启的严格标志（tsconfig.base.json）

所有子工程（app / node / test）经 `extends ./tsconfig.base.json` 共享：

- `strict: true`（显式声明；TS 6 默认开启，写出来防回退）
- `exactOptionalPropertyTypes: true`
- `noUncheckedIndexedAccess: true`
- `skipLibCheck: true`（保持 true，原因见下）
- Lint 四项上收自原 app/node 双份重复配置：
  `noUnusedLocals` / `noUnusedParameters` / `erasableSyntaxOnly` /
  `noFallthroughCasesInSwitch`

### 预期效应（不是回归）

`exactOptionalPropertyTypes` 与 `noUncheckedIndexedAccess` 会让存量业务代码在
`vue-tsc` 下出现大量新错误。**这是有意为之**：存量代码将在重写后续 wave 被删除，
终验统一清零，禁止在中间 wave 为消错去大改旧代码。

注意：`pnpm test`（vitest run）不做类型检查，上述标志不影响测试运行。

### 子工程差异

| 工程 | 用途 | 关键差异 |
| --- | --- | --- |
| `tsconfig.app.json` | 浏览器端源码 | `lib: ES2022/DOM/DOM.Iterable`，`types: ["vite/client"]` |
| `tsconfig.node.json` | `vite.config.ts` | `module(nodenext)+moduleResolution(nodenext)`，`types: ["node"]`，`lib: ES2023` |
| `tsconfig.test.json` | `src/**/*.test.ts` | `types: ["node", "vite/client"]`（92/92 测试显式 import vitest API，无需 vitest 全局类型；vite/client 供被测源码的 `import.meta.env`），DOM lib 对应 happy-dom |

## 终验前必须完成的清理清单

1. **vue-tsc 存量错误清理**：重写完成后 `pnpm build`（vue-tsc -b）必须全绿；
   重点消化 `exactOptionalPropertyTypes` / `noUncheckedIndexedAccess` 两标志
   在存活代码上的报错。
2. **skipLibCheck 复试**：`@types/markdown-it` 已从 devDependencies 移除
   （markdown-it 15 自带类型），终验时尝试关闭 `skipLibCheck`（tsconfig.base.json
   中有对应注释锚点），确认三方类型无报错后删除该开关或改为 false。
3. **`pnpm install`**：package.json 已移除 `@types/markdown-it`，lockfile 由
   编排者执行 install 更新；终验环境务必先 install 再 build，避免
   node_modules 残留旧 @types 干扰 skipLibCheck 复试结论。
4. **构建基线复核**：`build.target: 'chrome150'` / `modulePreload.polyfill:
   false` / `base: '/'` 均以「唯一客户端 Edge 151 / Chromium、双入口根路径消费
   同一 dist」为前提；若前提变化（新增浏览器/子路径部署）需同步回改。

## 已删除的机制（防复活）

- `vite.config.ts` 的 `define: { __APP_VERSION__, __APP_RELEASE_TAG__ }`：
  删除前已确认 src/ 零消费（版本消费统一走 `src/version.ts` 模块导入）。
- `src/version.ts` 的 `VITE_APP_VERSION` 环境注入分支：版本唯一事实源收敛为
  package.json；若未来需要 git tag 注入版本，须重新设计并同步本文件。

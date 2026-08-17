# M4 Lane B（§3 M4B 工具卡片折叠）实现报告

## 文件清单

**新建（写域内）**
- `src/chat/blocks.ts` — 纯函数分组器 `buildRenderBlocks(parts, opts)` + `classifyPart` + 类别常量（icon/label）+ 模块级折叠展开记忆（`isFoldExpanded`/`toggleFold`/`resetFoldExpansionForTests`）
- `src/chat/blocks.test.ts` — 24 tests
- `src/components/chat/ToolFoldBar.vue` — 折叠条（类别 icon+计数，受控）
- `src/components/chat/ToolCardShell.vue` — 卡片统一外壳（icon+title+subtitle+状态+chevron+slot）
- `src/components/chat/ToolFoldBar.test.ts` — 8 tests（含 ToolCardShell describe）
- `src/components/chat/PartCards.vue` — 类别摘要卡片（组合 ToolCardShell）
- `src/components/chat/PartCards.test.ts` — 10 tests

**修改（写域内）**
- `src/components/MessageView.vue` — **仅** 新组件导入（4 行）+ template parts 渲染段替换（`row.parts` 循环 → `buildRenderBlocks` 驱动）；script 逻辑段（useMessages/useTokenStream/状态机/守卫/rows computed）零改动
- `src/components/MessageView.test.ts` — 追加 M4B describe 9 tests（既有 54 tests 不动，全数通过）
- `src/style.css` — 仅追加：`--surface` 变量（亮 #f6f8fa / 暗 #22242c）+ 折叠条（透明背景）/卡片（surface 底+边框）/chevron 旋转样式

## 测试与验证

- 新增 51 tests（24+8+10+9），全绿。全量 `pnpm vitest run`：**756 tests / 742 pass**。
- **14 失败 + 6 类型错全部为 M4A 并行 lane 预存在问题**，与本 lane 无 import 依赖、非本 lane 写域（禁改），无法代修：
  - vitest：useProjectFavorites.test 7、HomeView.test（M4A describe）4、DirectorySwitcher.test 1、useRecentSessions.test 1、utils/path.test 1
  - vue-tsc：Sidebar.vue 3（重复 identifier + 未用导入）、useProjectFavorites.ts 1（TS2554）、HomeView.test.ts 2（TS2339）——因此 `pnpm build`（vue-tsc -b && vite build）整体退出非零，但**本 lane 写域文件类型零错**（全项目错误清单已逐一核对）
- bundle：`vite build` 单独执行成功，gzip **232.08 kB**（M3 基线 226.36，+5.72 kB，含 M4A 并行 lane 的 HomeView/Sidebar 增量，非本 lane 独占）

## UI 结构

- 消息 parts 渲染管线：`buildRenderBlocks(partsOf(messages[i]), {messageId: row.id ?? row.key})` 在 template 内调用（v-for 源），产出五类块：
  - `Conversation`（text part）：占位/展开 markdown/纯文本三态——testid `message-placeholder`/`message-md`/`message-text` 与既有行为完全一致（占位 part 展开在途=空占位行，与旧实现逐像素等价）
  - `Reasoning`：THINKING 卡（`part-card`，title 思考 + 摘要行）
  - `ToolRun`：单 tool 或 task 独立卡（task 不折叠）
  - `Fold`：连续可折叠 tool ≥2 → `ToolFoldBar`（`tool-fold-cat-{CATEGORY}` 计数）；展开后逐 part `PartCards`
  - `Tag`：step-start/file 等 → 既有 `[type]` 弱标签（`message-part-tag`）
- 分类：read/glob/grep→READS，write/edit→EDITS，bash→SHELL，todowrite→CONTROL，task→OTHER(不折叠)，question(type 或 tool 名)→隐藏且不打断折叠段，patch part→EDITS，未知 tool→OTHER(折叠保守默认)
- PartCards 摘要按 sidecar thin skeleton 白名单字段提取（state.input.path/command/todos、state.metadata.diffStats、patch files[]、阈值内联 state.error），全运行时守卫，异常形状降级不抛错
- live 流不变：useTokenStream liveParts 直渲路径零改动；/full 展开逻辑（expandMessage）零改动

## 与简报不符的发现

1. **「展开态=模块级 Map」**：实现为模块级 `ref<Set<string>>`（key=foldKey=`${messageId}|${首part id}` 不变）——无值需求，Set 等价且经 ref 替换获得响应式（模板中 `isFoldExpanded` 调用被追踪，toggle 即重渲染）；跨组件重建保持已测。
2. **简报分类表未覆盖的 part 形态**（按 sidecar 投影实际形状补齐）：patch part→EDITS；未知 tool 名→OTHER 折叠（防时间线爆炸）；step-start/step-finish/file/未知 type→Tag 弱标签（保持既有 `[type]` 渲染，不丢信息）；hidden part 不打断折叠段（无可见块，顺序无变化）。
3. **「仅 template+导入」约束的代价**：script 的 `rows` computed 仍预计算 PartRow（含展开态 markdown HTML），模板已不消费——保留了少量冗余计算（禁改 script 逻辑段；如后续 lane 可清理）。markdown 渲染从 computed 缓存改为模板内直调 `renderMarkdown`（纯函数，行为等价）。
4. **预存在失败/类型错阻塞出口标准**（见上）：`pnpm build` 零错出口在 M4A lane 修复合入前无法整体达成；本 lane 已做到写域内 vitest 全绿 + vue-tsc 零错。
5. 测试基建细节：PartCards.vue 曾因 `??` 与 `||` 混用（无括号）触发 vue/compiler-sfc 编译错并级联 MessageView/HomeView 测试——已修复（加括号）。

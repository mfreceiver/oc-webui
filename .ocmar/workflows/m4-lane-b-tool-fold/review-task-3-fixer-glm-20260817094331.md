# M4B 修复 lane 报告（rev-gpt 评审 FAIL → 修复）

## 修复清单（逐条）

### BLOCKER-1 无 type 的 thin placeholder 丢失展开入口 — FIXED
- `src/chat/blocks.ts`：新增导出 `isPlaceholderPart(part)`——按 part ID 前缀（`PLACEHOLDER_PART_PREFIX`，从 `../api/protocol` 导入）判定，**在 buildRenderBlocks 循环内先于 classifyPart 执行**；命中即产出 `conversation + placeholder:true` 块（text 收窄为 `typeof part['text']==='string' ? text : ''`），并作为可见块 flush 折叠段（硬缝，顺序保持）。原 conversation 分支内按 `type==='text'` 的占位判定删除。
- fixture 对齐：useMessages.test.ts:36-44 `placeholderMsg` 的 parts 形态 `{id:'thin_placeholder_*', messageID}`（无 type/text）。
- 测试：blocks.test.ts +2（无 type 占位 → conversation 占位块而非 `[part]` Tag；占位硬缝打断折叠段）；MessageView.test.ts +1（无 type 占位渲染 `[未展开消息]`+加载全文 → 点击触发 `getMessageFull('sess-abcdef123456','m1','/work')` → 展开后 `message-text`='全文'、占位消失）。

### MAJOR-1 无 ID 消息/part 的展开记忆键不稳定 — FIXED
- `BuildBlocksOptions.messageId: string → string | null`；`null`（消息无 id）→ 全部平铺不折叠。
- foldable tool 无有效 string id（`stablePartId(part)===null`）→ 不入折叠 buffer，flush 后平铺为独立 ToolRun（混排时顺序保持——无 id 项会打断前后折叠段）。
- `flush()` 的 foldKey 删除 idx 回退（buffer 只收有 id 的 part，`stablePartId(...)!` 恒非空）：foldKey=`${messageId}|${首part id}` 两段均稳定。
- MessageView 传递改为 `{ messageId: id }`（原 `row.id ?? row.key`——row.key 是 idx 回退，正是漂移源）。
- 测试：blocks.test.ts 替换原「idx 回退」测试 +3（无 id tool 不折叠；有/无 id 混排顺序保持；messageId=null 全平铺）+1（foldKey 用首 part id：前方插入 text 后键不变）；MessageView.test.ts +2（无 id 消息连续 tool 平铺无折叠条；展开 fold → loadMore prepend 旧消息后 foldKey 不漂移、仍展开）。

### MINOR-1 展开态 markdown 重复渲染 — FIXED
- `ConversationBlock` 增加 `html?: string` 字段（调用方预计算缓存；grouper 纯函数性不变）。
- MessageView `rows` computed（单 computed，不再二级）：`buildRenderBlocks(partsOf(m), {messageId:id})` 后 map 一次——assistant && isExpanded && !placeholder 的 conversation 块预计算 `html: renderMarkdown(text)`（`void highlighterReady.value` 追踪保留，shiki 异步就绪后失效重算）。
- 模板 conversation 分支：md 分支条件改为 `block.html !== undefined`，`v-html="block.html"`——不再模板内直调 `renderMarkdown`/`buildRenderBlocks`（语义等价：html 恰在原条件 `row.isExpanded && row.role==='assistant'` 下非 undefined）。
- 死代码删除：`PartRow` 接口、`MessageRow.parts`、rows 内 parts 映射分支、`isPlaceholderPart`（MessageView 本地版）、`PLACEHOLDER_PART_PREFIX` 导入（blocks.ts 已自带）。`summarize`/`partsOf`/`roleOf` 保留（模板/rows 仍消费）；live 区块 renderMarkdown 直渲与 useMessages/useTokenStream/状态机/守卫零改动。
- 附带：v-for `(row, i)` → `row`（i 不再使用，TS6133）。

## 验证

- 写域 4 文件：`pnpm vitest run src/chat/ src/components/chat/ src/components/MessageView.test.ts` → **113 passed**（blocks 27、ToolFoldBar+Shell 8、PartCards 10、MessageView 68；本 lane 净增 8 tests）。
- 全量 `pnpm vitest run`：**772 tests / 771 pass**——唯一失败 `HomeView.test.ts > M4 Lane A > 收藏目录展开 → 轻量拉取…`（M4A 并行修复 lane 中间态；本 lane 无 import 依赖，非本 lane 责任）。
- `vue-tsc -b --force`：**写域零错**；仅剩 2 错在 M4A lane 测试文件（useRecentSessions.test.ts:252、HomeView.test.ts:1478，mock 返回类型收窄 TS2322）→ `pnpm build` 整体退出非零系该 2 错所致。
- `vite build` 单独成功：gzip **232.48 kB**（首次实现 232.08，+0.4 kB）。

## 新发现

1. 删除 `summarize` 时一度误删（模板 `message-text` 分支仍消费）——已即时补回，最终状态 `summarize`/`TEXT_SUMMARY_LIMIT` 均在用。
2. `block.html !== undefined` 作为 md 分支条件后，`renderMarkdown` 返回空串（合法输入）仍渲染空 div——与原行为一致（原条件下同样 v-html=''）。
3. MessageView 本地 `isPlaceholderPart` 与 blocks.ts 新导出同名——本地版已删（占位判定唯一来源在 blocks.ts，先于 type 分类）。

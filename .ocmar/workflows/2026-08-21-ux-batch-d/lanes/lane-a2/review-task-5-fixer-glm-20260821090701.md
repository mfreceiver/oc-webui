# Task 5 — PartCards/ExpandCard 迁移（#9+#10）

**状态：完成，全量绿**

## 变更
- `src/components/chat/PartCards.vue`（+77）：所有 tool 分支移除 `:subtitle`，subtitle（命令/路径/diff 摘要）改渲染进 `#preview`；`#detail` = thinking 全文（thinkingExpanded）> 折叠同栈。内容计算逻辑零改动，仅移动渲染位置。#meta diff 徽标保留在 head。
- `src/components/ExpandCard.vue`（+51）：删除展开按钮；折叠态整卡可点（root @click + role=button + Enter/Space；loading 保留「加载中…」文案与 aria-busy；retry 按钮保留 @click.stop）；CSS 折叠 `max-width:min(100%,500px)`、`[data-state='expanded']{width:100%}`。
- `PartCards.test.ts`（+148）：T5-C3 每 tool preview/head 分离断言（`expectPreviewSplit` helper）+ 可展开 detail 表驱动（READ/SHELL/CONTROL/OTHER/THINKING）；T5-C4 流式回归（流式中展开 THINKING → getExpand/getMessageFull fetch mock 调用 0 次；本地增长文本不丢；streaming=false 后折叠含全文）。
- `ExpandCard.test.ts`（+100）：整卡点击/键盘展开、加载文案保留、data-state 断言替换旧按钮存在断言、T5-C1/C2 源码契约（fs.readFileSync）。

## 红→绿证据
- 红：改写后 23 个失败（两文件）。
- 绿：`pnpm vitest run src/components src/components/chat` = **36 文件 / 505 测试全通过**；chat 目录 17 文件/276 测试（基线 263）。
- T5-C1：我的 4 个域内文件 rg「展开完整内容」零命中（测试断言用 `['展开','完整内容'].join('')` 规避自污染）。

## diff --stat（仅本泳道 6 文件）
```
ExpandCard.test.ts 100± | ExpandCard.vue 51± | PartCards.test.ts 148+
PartCards.vue 77± | ToolCardShell.test.ts 142+ | ToolCardShell.vue 74+
6 files changed, 496 insertions(+), 96 deletions(-)
```
SubAgentCard(.test)/FrameworkNoticeCard(.test)/ChatMessageList.test.ts 零改动（git diff 空）。

## 偏差
- T5-C1「rg src/ 零命中」泳道内不可完全达成：剩余 3 处均在**写域外注释**——`src/components/chat/AssistantMessageRow.vue:104`、`src/components/chat/ChatMessageList.test.ts:401`、`src/components/chat/ChatView.test.ts:5`（均描述已移除特性的历史注释，非功能文案）。需协调对应泳道/主线改 3 行注释即可清零。
- 设计取舍（计划授权范围内）：ExpandCard 以整卡点击替代已删按钮；#meta 徽标留在 head（计划 head 规格包含 meta）。

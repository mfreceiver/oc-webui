# Task 4 — ToolCardShell 兼容重构（#3+#10）

**状态：完成，门禁绿**

## 变更
- `src/components/chat/ToolCardShell.vue`（+74/−30）：head 收敛为 icon+title+#meta+status+chevron（subtitle 移出 head）；新增 `.tool-card__preview`（折叠态，#preview 优先，fallback=subtitle prop，保留 `data-testid="tool-card-subtitle"`）；`.tool-card__detail`（展开态，#detail 优先，fallback=default slot）；title 常态 nowrap 单行省略（删除两态 white-space 切换）；`.tool-card--collapsed{width:min(100%,500px)}` / `.tool-card--expanded{width:100%}`；chevron `margin-left:auto`。旧 props/emits 全保留。
- `src/components/chat/ToolCardShell.test.ts`（+142）：四组新用例——结构契约、`?raw` CSS 源码契约（nowrap 无 white-space:normal；min(100%,500px)/width:100%）、旧 API 两态回归（subtitle+default slot 折叠/展开各断言 + @select）、chevron 唯一。

## 红→绿证据
- 红：新用例 8 失败 / 11 旧通过（实现前）。
- 绿：T4-C4 门禁 `ToolCardShell + SubAgentCard + FrameworkNoticeCard` = 32/32 通过，后两者测试文件零改动。

## 偏差
- 计划称 ToolCardShell.test.ts「新建」；实际文件已存在（Lane F1 基线），改为扩展。1 个旧用例（折叠态渲染 default slot）与新结构语义冲突，按 T4-C4 等价迁移为两态断言，未删除。
- T4 完成时点全量 `src/components/chat` 有 11 个 PartCards/ChatMessageList 用例红（PartCards 仍在旧 default-slot API 上），属 T4→T5 间预期中间态；计划 T4 门禁仅限上述 3 文件，按计划执行。T5 完成后全绿（见 Task 5 报告）。

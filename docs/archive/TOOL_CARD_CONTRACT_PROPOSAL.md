# 工具卡内容契约提案（oc-slimapi 服务端）

> **[ARCHIVED @ 2026-08-23]** 已执行完毕/已被取代，历史细节见 git log。原路径 TOOL_CARD_CONTRACT_PROPOSAL.md。
> 背景：oc-webui 工具卡 4 个内容缺陷（read 展开空 / patch 全空 / edit 展开丢路径 / compress 折叠空）。
> 根因一部分在客户端（展开详情与折叠预览数据源不同，前端将做兜底），另一部分需服务端
> skeleton 投影补齐本地预览数据。本文档整理**建议服务端提供的结构与内容**，待确认后再调整前端。

## 现状（skeleton.py 关键事实）

| 项 | 现状 | 位置 |
|---|---|---|
| tool input 白名单 | `{path, filePath, file_path, command, agent, description, subagent_type, todos}` | `TOOL_INPUT_KEYS`（skeleton.py:66-69） |
| tool metadata 白名单 | `{sessionId, sessionID, description, agent, diffStats}` — **无 files** | `TOOL_METADATA_KEYS`（:70） |
| output/error | 阈值内联，超限省略 + `part_state_output` ref | `SKELETON_INLINE_FIELDS`（:145） |
| patch part | v1.18.16 `{type, hash, files: string[]}` 原样保留；legacy dict 项才 pick `{path, additions, deletions, status}`；**无任何 expand ref**（省略走 /full-only） | `_patch`（:420-480） |
| patch state.input | 只 pick `{path, filePath, file_path}`；`{file_path, old_str, new_str}` 中 old_str/new_str 丢弃（合理） | :444-449 |
| state.title | 有则恒投影（status/title/time 无条件 pick） | :350, :437 |

## 提案

### P0-1 · files 规范化投影（修 patch 全空 / edit 展开丢路径）

**patch**：上游 `files: string[]` 时归一化为对象数组（`"src/a.ts"` → `{path: "src/a.ts"}`），
让客户端统一消费 `{path, additions?, deletions?, status?}` 形状：

```jsonc
{
  "type": "patch",
  "id": "part_x",
  "hash": "…",
  "files": [ { "path": "src/a.ts", "additions": 12, "deletions": 3, "status": "modified" } ],
  "state": {
    "status": "completed",
    "title": "apply_patch · 2 files",       // 上游有则投影（现状已支持）
    "metadata": { "diffStats": { "added": 12, "removed": 3 } }
  }
}
```

**edit/write 等 tool**：`TOOL_METADATA_KEYS` 增加 `files`，compact 投影
（pick `{path, additions, deletions, status}`，上限建议 10 条，超出附 `filesTotal` 数量字段；
完整清单走既有 `part_state_metadata_full`）：

```jsonc
"state": {
  "input": { "filePath": "src/a.ts" },
  "metadata": {
    "diffStats": { "added": 5, "removed": 1 },
    "files": [ { "path": "src/a.ts", "additions": 5, "deletions": 1 } ],
    "filesTotal": 2
  }
}
```

收益：patch 卡 subtitle/body 立即有路径与文件数；edit/write 展开态有权威文件清单（当前
`metadata.files` 整体被白名单丢弃是 edit 展开丢路径的服务端成因）。

### P0-2 · patch 纳入 expand ref 体系（修 patch 展开无详情）

现状 §5.3：patch 的 state 省略是 /full-only，无 expand ref。提案：patch state 的
`output`/`input`/`metadata` 省略时 emit 与 tool 相同的 ref（`part_state_output` /
`part_state_input_full` / `part_state_metadata_full`，按 messageID+partID 去重，无需新
category/端点）。patch 的 diff 正文（state.output）通常超内联阈值，展开懒加载需要它。

### P1-3 · compress/compaction 的 title 合成（修 compress 折叠空）

compress 工具 `state.title` 与 `input.description` 均缺（input 实为
`{content: [{startId, endId, summary, …}]}`），导致折叠卡除工具名外全空。提案：

- `tool=compress`（或 input 含 `content` 数组）且 `state.title` 缺失时，服务端合成
  `state.title = clip(content[0].summary, 160)`（全缺则 `压缩 N 段`）；
- `TOOL_INPUT_KEYS` 增加 `summary`：投影 `clip(content[0].summary, 200)`，
  客户端 subtitle 可直接消费。

### P2-4 ·（可选）省略字段尺寸提示

output 省略时附轻量 `state.outputBytes`（整数），客户端折叠预览可显示
「约 32 KB 结果已省略，展开加载」。expandRefs 已可判定省略，此项仅提升预览文案质量，非必需。

## 客户端并行兜底（不阻塞、不依赖本提案）

- 展开详情为空时回退渲染折叠预览内容（read/edit 直接受益）；
- EDITS 展开文件清单为空时并入 `input` 路径（edit 展开找回路径）；
- OTHER 类（含 compress）折叠 bodyLines 补 output/error 摘要，无本地内容时显示
  「内容已省略，展开加载」占位。

服务端按 P0-1/P0-2/P1-3 完善后，前端切换消费新字段（files 对象数组 / 合成 title /
patch expand ref），兜底逻辑保留作为旧数据兼容。

## 兼容性说明

- P0-1 files 归一化：客户端已兼容 string[] 与 dict[] 两种形状（`toFiles` 双路径），
  服务端统一后以 dict[] 为准，string[] 仅作 legacy；
- P0-2 复用既有 12 个 frozen expand category，无协议版本变更；
- P1-3 仅新增字段（title 本就无条件投影位），旧客户端忽略无影响。

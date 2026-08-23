# 34-naming-comments.md — C5 命名与注释时效审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/34-naming-comments.md。
> 输入：A4 关键词台账（evidence/keyword-hits.md）+ 通读。v3/v2 注释与标识符逐条判定。

## 1. v2/v3 字样注释逐条判定（全部命中已核）

| 位置 | 注释摘录 | 判定 |
|---|---|---|
| protocol.ts:210-212 | 「B5a 阶段仅探测（selectedWireVersion 恒 3…）」 | **过时**（F-003，P2——描述已废弃过渡阶段，误导协商语义） |
| health.ts:59-64 | 「v2 视图 api_version=2…v3 视图…（并行期）」 | **过时**（F-004，P2——v4-only 单视图现实） |
| health.ts:8-17 | 文档示例 `"slimapi_contract": 2…accepted [2,2]` | 过时示例（P3 并入 F-004） |
| connect.ts:121-124 | 「today's sidecar sse_frame never emits `id:` fields…future compatibility」 | **过时**（F-005，P3——v4 恒发 id:，且下方 B5b-2 注释自证矛盾） |
| useTokenStream.ts:23/306 | 「未知事件（如契约中的 slimapi.meta；**sidecar 现网零实现**）→ 安全跳过」 | **过时且事实错误**（F-006，P3——v4 meta 恒首帧；行为无害但注释误导） |
| useTokenStream.ts:24 | 「partEventRevision 每帧严格递增，客户端可顺序信任，无需去重」 | **误导**（CLIENT_CHANGES 明确要求 strict > 去重；本仓不读该字段故无 bug，但注释与契约建议相反）——并入 F-006（P3） |
| protocol.ts:169 注释 | 「请求级版本/directory query（v4 契约 §1…）」 | 命名 V3_ 与注释内容（v4）自相矛盾——F-002 |
| protocol.ts:243-244 | 「v3 envelope 字段（契约 §3 [草案]，适用 messages/sessions/**/sessions/status** 三端点）」 | **双重错误**：status 不 envelope 化；§3 引用错（§4）——F-002 |
| protocol.ts:224/251/273/286/443 | 「HomeView」「契约 §2/§3 [草案]」「v2 契约 §3」等历史引用 | 均过时（P3 汇总 F-030：注释契约节号引用成批失准——建议一次性校正为 v4-contract 节号） |
| ChatView.vue:576-579 | 「live sidecar 4.2.0 的 providers v4 投影剥掉了全部 limit 字段（已反馈 sidecar，等恢复）」 | **过时**（F-015 关联——v4.4.0 修订三已于 2026-08-20 恢复 limit；200k 兜底与「等恢复」注释需更新） |
| endpoints.ts:24 | 「sidecar 4.2.0 实测语义」（degraded:false 显式存在） | 事实正确但版本锚定过时（v4.4.0 已 required）——并入 F-014 |
| 正面样本 | client.ts:4-17（v4-only 事实）、endpoints.ts:1024-1041（§10.b 契约事实）、useRecentSessions:61-76（工单锚定） | 时效良好——注释纪律整体优于典型项目，失准集中在「v3→v4 迁移遗留叙述」 |

## 2. v2/v3 字样标识符

- `V3_QUERY`/`V3_ENVELOPE`（F-002 主条）；`LegacyContent`/`LegacyEntry`（上游命名，保留合理——B1 已定性）；`PromptInput`（F-013）。全仓再无 v2/v3 前缀标识符 ✓。

## 3. TODO/FIXME/HACK 全清单（A4：TODO×3/FIXME×2/HACK×2/XXX×1）

| 位置 | 内容 | git blame 定龄 | 相关性 |
|---|---|---|---|
| 需 grep 实测定位（keyword-hits.md TODO 节） | 8 处 | **均 ≤4 个月**（仓库 2026-08 始建，全部当代）| 无陈年欠账；逐条与 v4-pending/HANDOFF 待办对应关系良好（无「TODO 已做但未删」类腐化）——正面结论 |

## 4. 术语一致性抽查

- 「门闩/gate」：门闩（health/endpoints）与「门控」（sessionPostActionsEnabled 注释）混用——同义可读，P3 不计。
- 中英混排注释：技术段英文（F1/F2 复审注记）+叙述段中文的双语风格稳定一致 ✓（HANDOFF 已知「composable 内部错误串英文未接 errorCopy」现状核实：dirOrFail 的中文文案✓、write path requires…（endpoints.ts:1067）英文残留 ✓——护栏⑩成立，P3 已文档化确认）。

## 本阶段发现索引

F-002/003/004/005/006/013/015/030（新：契约节号引用成批失准 P3）；护栏⑩现状确认

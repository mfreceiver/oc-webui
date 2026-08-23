# 21-legacy-passthrough.md — B2 legacy / 透传遗留审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/21-legacy-passthrough.md。
> 基准同 B1。透传判定框架：(i) 契约要求的现行透传 (ii) 防御性死代码 (iii) 命名误导的通用构件。

## 1. 含索引签名接口全清单（protocol.ts 通读 + 全仓复核）

| 接口 | 位置 | 索引签名 | 定性 |
|---|---|---|---|
| `LegacyContent` | protocol.ts:46-52 | `[key: string]: unknown` | **(i) 契约透传**——/file/content 响应为上游 legacy 形态原样（v3 §10.a file 组受控代理，v4 零分叉）；消费点 getFileContent 做了 type/content/encoding/mimeType 白名单校验（endpoints.ts:1529-1542）后仍以宽类型外传，FilePreview 按「显式白名单分类消费，绝不默认预览 SVG/HTML」（protocol.ts:45 注释 + FilePreview 实现）——**宽松有消费端防线，合理** |
| `SessionSkeleton` | protocol.ts:322-340 | `[key: string]: unknown` | **(i) 契约透传 + (iii) 部分**——v4 §4.1 明示「其余 v4-only 字段经宽松透传（仓库开放对象风格）」；最小校验（id/directory 非空，assertSessionSkeletons endpoints.ts:686-698）+ tokens 五列运行时解析（applyV4TokenColumns 716-735）。**但 §13.1 canonical 形状已可精确建模**（见 §4） |
| `SessionSkeletonV4` | protocol.ts:349-352 | 继承 | 同上；project 对象显式建模（id/name?/worktree + unknown）——name optional ✓ 契约（§13.2 name 可 absent） |
| `MessageSkeleton`/`MessagePartSkeleton` | protocol.ts:355-366 | `[key: string]: unknown` | **(i) 契约透传**——skeleton 投影开放对象（v3 §4a 整字段保留/省略哲学）；消费端（blocks.ts/ChatView）逐字段 typeof 收窄（roleOf/stringFieldOf/tokensOf/isoOfValue 等），防线充分 |
| `FileDiff` | protocol.ts:77-79 | 全开放 | **(iii) 类型懒惰**——上游 FileDiff 有明确形状 {file?,patch?,additions,deletions,status?}（INTERFACE_MAP §1 diff 行）；全开放丢失类型安全。低影响（仅 DiffTab 消费）。P3 |
| `CompactionFragmentData` | protocol.ts:113-115 | 全开放 | **(i) 契约透传**——compaction_full「完整 part 剥 expandRefs」形状本身开放，合理 |
| `VersionCapabilities` | protocol.ts:160-166 | `[key: string]: unknown` | **(i) 契约透传**——§3.1「消费方必须忽略未知字段」+ 未知能力键容忍；readiness 显式建模 ✓ |
| `CreatedSession` | protocol.ts:409-412 | 开放 | (i) 上游 Session.Info 原样（写响应不投影） |
| `AgentEntry`/`CommandEntry` | protocol.ts:414-431 | 开放 | (i) catalog skeleton「除 name 外保持宽松透传」——与 sidecat 投影白名单一致（丢 prompt/template 等，剩少量字段），合理 |
| `TextPromptInput` | protocol.ts:475-487 | 开放 | (i) 「上游 schema 可选字段全集之外的键按原样透传（防御性开放）」——写路径透传哲学，合理 |
| `QuestionOption/Info/Entry`、`PermissionEntry`、`Qp*` | protocol.ts:506-608 | 开放 | (i) q/p 载荷原样直投（§7.4 qpImmediateFull 语义=properties 原样透传）；entry 级校验在 endpoints.readQpEnvelope/assertQuestionEntry/assertPermissionEntry（字段级 fail-closed）——**校验/透传平衡良好** |

**小结**：13 个开放接口中 11 个属契约要求的现行透传且消费端有防线；2 个（FileDiff 全开放、SessionSkeleton 未升级 §13 canonical）有精确化空间。无「类型懒惰导致运行时风险」项。

## 2. endpoints.ts 断言/unknown 中转盘点

| 机制 | 位置 | 定性 |
|---|---|---|
| `as` 断言 | endpoints.ts:213/226/506/549/806(间接)/919/1369 等 | 均位于**前置 isRecord/Array.isArray 校验之后**的收窄（「校验后断言」模式），无裸断言穿越。符合 |
| `applyV4TokenColumns` 运行时解析 | endpoints.ts:700-735 | 五平铺列逐列 typeof 校验 + null→0 语义 + 非法→partial 标记——契约 §13.2 tokens 三态的正确实现（null=已统计未使用≠缺失）。**符合且为亮点** |
| `projectProviders` | endpoints.ts:794-835 | 闭合投影（id/name/limit.context）；**偏差**：limit 存在时强制要求 limit.context 有限数值，与修订三「逐子键 int-else-omit、零子键存活→省略整键」的省略策略冲突（limit 可合法存在而 context 缺席）→ F-015（P2）。另忽略 input/output 子键（加性，无害） |
| `parseFileContentHref` | endpoints.ts:1553-1589 | 同源+归一化+dot-segment 三重校验的窄化反解。符合（安全细节归 Phase D） |
| `readQpEnvelope` | endpoints.ts:1331-1370 | envelope 四字段显式校验 + 条目级 assert 注入。符合 |

## 3. 「透传」注释全量定性（A4 台账「透传」94 命中抽样全查）

- 绝大多数命中为**契约事实陈述**（「body 透传」「原样透传上游」「properties 原样直投」）——与 v3 §10 受控代理哲学一致，**不是遗留**。代表：endpoints.ts:1035（错误两级制 4xx 逐字透传）、protocol.ts:603（q/p 帧透传）、usePendingCards.ts:4-5（IMMEDIATE 帧直投）。
- 命名类：「LegacyContent/LegacyEntry」的 Legacy 指**上游端点族名**（/file 的 legacy 路径），非 v3 遗留——B1 已定性保留。
- 无「v2/v3 时代透传通道仍开着」类注释。结论：透传注释层面 **v3-clean**。

## 4. 对照契约 §13（S10 关联）：canonical 形状建模精度

契约 §13.1（修订已生效——live-probe 实测 envelope degraded 必现 boolean、item 含 partial/degraded/tokens 五列/project）vs 前端建模：

| 契约字段 | 前端 | 判定 |
|---|---|---|
| tokens 五平铺列 | 运行时解析为 tokenColumns（数值校验/null 语义/partial 联动） | 符合（B3a 精确） |
| `partial`/`degraded` item 标记 | SessionSkeleton.partial?/degraded?（protocol.ts:336-338）| 符合（可选透传——wire 恒 present，客户端容忍缺席，安全方向） |
| envelope `degraded` **required boolean** | `SessionsPage.degraded?: true`（protocol.ts:302-305）| **偏差（类型层）**——F-014（P2）：类型只建模 true；运行时校验（endpoints.ts:513-519）正确接受 false/缺席（宽容），行为无缺陷，但类型未表达修订后必现布尔；文档注释（protocol.ts:298「degraded?: true」）沿发布态表述。修正：类型改 `degraded?: boolean` 或 `degrated: boolean` + 注释更新 |
| `project` join 三不变量 | project 显式建模（含 null）| 符合（join 失败→null 由服务端保证，客户端原样透传） |
| 单查=裸对象（无 envelope） | getSessionSkeleton 直接对象校验（endpoints.ts:539-552）| 符合 |
| parent=<sid> 四态 | SessionsQuery.parent 只 'all'\|'none'\|'only'（endpoints.ts:457）| **不构成偏差**——客户端用 /children 端点承接 per-sid 需求（B3 矩阵行 8），参数子集使用是客户端自由 |

**结论**：§13 面上前端**已按修订实现消费**（tokens 投影/裸单查/标记透传），唯 envelope degraded 类型声明滞后（F-014）；未出现「靠索引签名回避本应建模的字段」——开放签名只用于契约开放面。

## 5. 类型安全改进建议（不实施）

1. `FileDiff` → `{file?: string; patch?: string; additions: number; deletions: number; status?: string; [k:string]: unknown}`（上游 schema 有明确形状）。
2. `SessionSkeleton.time` → `{created?: number|string; updated?: number|string; archived?: number|null}`（双形过渡）或直接 number（外部并发修复方向：统一经 utils/time.toTs 归一——建议采纳同款）。
3. `SessionsPage.degraded` 见 F-014。
4. `ProviderModelEntry.limit` → `{context?: number; input?: number; output?: number}`（修订三形状；projectProviders 同步改 int-else-omit）。

## 本阶段发现索引

F-002、F-014、F-015、F-018（关联）；新观察：FileDiff 全开放（并入 F-018 类型漂移族，P3）

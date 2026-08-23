# 33-redundancy.md — C4 冗余审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/33-redundancy.md。

## 1. 组件相似对

| 对 | 判定 | 方案 |
|---|---|---|
| QuestionCard(355行)/PermissionCard(224行) | 表面相似（card/disabled/error props+提交流），内里差异大（Question 多选/自定义输入/分组 160 行 vs Permission 三键+message 草稿）。**共享基座收益低**：可抽 `<PendingCardShell>`（标题/错误条/按钮行 ~60 行）但两卡主体逻辑不重叠。判定：**对称合理性=中等**，抽 Shell 为可选 P3 优化，非必要 |
| RenameDialog(161)/StopConfirmDialog(239)/SessionConfirmDialog(135)/FolderPickerDialog(187) | 四模态实现各自为政（焦点归还/ESC/aria 密度实测 1/3/5/1 处差异——aria+焦点覆盖不均）；design-audit P1 已记录「四模态不统一」。**方案**：`DialogShell.vue`（overlay/ESC/焦点归还/aria-modal 模板 ~80 行）四者改内容区；与 G 阶段 design-audit 复核互引。P2 结构性冗余（可访问性不一致是实质影响）→ **F-027** |
| UserMessageRow/AssistantMessageRow | 对称合理（气泡 vs 全宽的刻意差异；共享 MessageRow 模型与 CARD_EXPAND 注入）✓ 不冗余 |

## 2. 重复逻辑

| 项 | 位置 | 判定 |
|---|---|---|
| 剪贴板双实现 | utils/clipboard.ts（clipboard API+textarea+execCommand 降级全链）vs markdown/codeCopy.ts（仅 navigator.clipboard，无降级） | **真冗余且行为分歧**（codeCopy 无降级路径——非 https/权限受限环境复制静默失败）→ F-028（P2）：codeCopy 改用 copyText 或把降级逻辑抽共享 |
| 相对时间格式化 | utils/time.ts formatRelativeTime（完整）vs ChatView.vue:454-463 relTime（简化版「N 天前」无日历日逻辑） | 有意复制（注释自认「按 lane 约定复制而非 import」）——两处粒度不同（列表日历日 vs 消息行天数）。**可统一**：formatRelativeTime 加 mode 参数。P3 |
| updatedTs/sessionUpdatedAt/isAuthoritativeStatus | useRecentSessions 与 useSessionList 各一份（逐字或近似重复） | F-016 的组成部分（双列表同构）——随 useSessionList 退役消解 |
| 错误 toast 模式 | MainShell showToast vs 各组件 emit('toast') 上抛 | 统一 ✓（无冗余） |
| 确认对话框流程 | confirmation（MainShell）与 StopConfirm（ChatComposer）与 FolderPicker/LinkProject 内部 | F-027 范畴 |
| 魔法数 5000（节流窗） | THROTTLE_MS/STATUS_THROTTLE_MS/REFRESH_THROTTLE_MS 三处独立常量同名值 | 语义同一（5s trailing）但定义三处——收敛随 F-016；P3 |

## 3. 死代码/死导出（零引用扫描）

| 导出 | 生产引用 | 测试引用 | 判定 |
|---|---|---|---|
| client.ts apiRequest/apiGet | 0 | client.test.ts 全覆盖 | 死导出 F-017（B1） |
| client.ts withRetry | 0 | client.test.ts | 死导出 F-024（B5） |
| endpoints.ts getCachedMode | **0** | **0** | **完全死**（连测试都无）——F-029（P3）：注释声称「consumer 只跟随」但无 consumer |
| protocol.ts SessionSkeletonV4 | 0（含测试仅类型处） | — | 死类型（v4 条目一律按 SessionSkeleton 消费）——随 §13 canonical 精确建模（B2 §4 建议）一并处置 |
| protocol.ts ExpandCapabilities | 0 | 0 | 死类型（F-008 关联） |
| protocol.ts PromptInput | 0 | 0 | F-013 |

## 4. 常量/文案重复

- 「服务繁忙，请稍后重试」等错误文案集中在 errorCopy ✓ 无散落。
- SESSION_LIMIT=100/useSessionList 与 RECENT_TOP=10/GLOBAL_PAGE_LIMIT=500/V4_LIST_PAGE_LIMIT=500：同名值 500 双定义（F-016 范畴）。
- `directory\0sid` 复合键构造在 MainShell cardKey/useRecentSessions statuses 键两处独立实现（字符串拼接微冗余，P3）。

## 本阶段发现索引

F-016（主体）、F-027（新：四模态不统一+可访问性覆盖不均 P2）、F-028（新：剪贴板双实现行为分歧 P2）、F-029（新：getCachedMode 完全死导出 P3）；F-017/F-024/F-013 互引

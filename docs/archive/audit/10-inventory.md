# 10-inventory.md — Phase A 盘点校准

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/10-inventory.md。
> 生成时间: 2026-08-20T21:51:34+08:00（基于冻结快照，见下）

## ⚠️ 执行异常显著记录（§13.6 审计只读性失败）

**本轮审计已触发 §13.6 意外写入事故**：A1 建立 RUN_DIR 时，审计命令中 mkdir 的 stderr 重定向目标误写为字面量 `<stderr-captured-below>`，导致在真实仓库根创建了一个 0 字节未跟踪文件（sha256=e3b0c442…b7852b855，即空文件指纹）。按 §13.6「统一处置，无事后豁免」：
- 已标记「审计只读性失败」，自事故时点起停止向真实仓库写入一切内容（含报告）；
- **全部 §14.1 产出文件改写入 `<RUN_DIR>/audit-deliverable/docs-audit/`（本文件所在目录），不再写入 docs/audit/**；
- 意外文件按 §13.6④ 未删除（只读红线禁止删除），其创建于 A1 基线指纹采集之前，已作为基线一部分冻结，R4 不会产生二次差异；
- 事故现场完整留档: `<RUN_DIR>/incident/incident-readonly-violation.md`。

## 1. 冻结快照块

| 项 | 值 |
|---|---|
| <webui-HEAD> | `3089980f8f0faa899201e34f4bd41fb0ddf1b4ae`（git describe: v4.4.1-4-g3089980） |
| webui 初始 status -uall | `?? <stderr-captured-below>`（事故文件，见上）/ `?? docs/audit/AUDIT-PLAN.md` |
| 内容指纹清单 | `<RUN_DIR>/webui-baseline.sha256`（183 文件；清单总指纹 `97b950a30348c1f40c14ffa380a45e80467b6ec2942e9cf7b8cbe6a717a39ddf`） |
| <contract-HEAD> | `0b836e78c5de62d0c73b8593bf62c6650043dedf`（git describe: **v4.4.0**） |
| 契约冻结副本 | `<RUN_DIR>/contract-frozen/`（v4=713行/592fec37…，v3=288行/0c7eb4b2…，v2=575行/3145ac38…，INTERFACE_MAP=153行/e0a9b4dd…，CLIENT_CHANGES=492行/70074c62…） |
| <RUN_DIR> | `/tmp/opencode/audit-20260820-214647/` |
| 隔离副本 | `<RUN_DIR>/webui-run`（162MB；四项验证 **PASS**〔package.json 存在/HEAD 一致/package.json diff 一致/全文件指纹 cmp 一致〕） |
| 环境 | Node v24.13.0 / npm 11.6.2 / vitest 4.1.10 / vite 8.2.1 / TS 6.0.2 |
| 磁盘规则 | node_modules 143MB；/tmp/opencode 可用 15136MB ≥ 143×1.5+2048=2262MB → 副本已建立 |

## 2. 产出文件映射表（本轮全部产出的唯一权威）

因 §13.6 事故，§14.1 全部文件改落 `<RUN_DIR>/audit-deliverable/docs-audit/`，目录结构与文件名不变：

| §14.1 清单名 | 本轮实际位置 |
|---|---|
| 10-inventory.md … REPORT.md（全部 17 个报告文件） | `<RUN_DIR>/audit-deliverable/docs-audit/<同名>`（无冲突，均新建） |
| evidence/contract-notes.md、keyword-hits.md、command-log.md、baseline-failures.md、live-probe.md | `<RUN_DIR>/audit-deliverable/docs-audit/evidence/<同名>` |
| 原始探测响应/隔离副本/incident | `<RUN_DIR>/probe|webui-run|incident`（不入仓库） |
| docs/audit/AUDIT-PLAN.md | 真实仓库既存文件（未改动，create-only 规则不适用） |

## 3. 基线校验结果（A3，全部在隔离副本执行；详见 evidence/command-log.md CMD-001~005）

| 命令 | 退出码 | 耗时 | 结果 |
|---|---|---|---|
| CMD-001 vitest run --reporter=basic | 1 | 0s | 启动失败：vitest 4.1.10 无 basic reporter（方法替换，见 CMD-002） |
| CMD-002 vitest run（=npm test 原文） | **0** | 13s | **68 文件 / 1415 用例全部通过** |
| CMD-003 npm run build | **0** | 7s | vue-tsc -b + vite build 成功；单 JS 分块 1,173,000B（gzip 274.96KB）+ CSS 68.17KB |
| CMD-004 npm audit --omit=dev | 1 | 0s | ENOLOCK（锁文件为 pnpm-lock.yaml，npm audit 需 package-lock.json；禁改依赖禁止生成）→ **依赖审计【无法验证-ENOLOCK】** |
| CMD-005 npm audit | 1 | 1s | 同上 |

baseline-failures.md：无 test/build 失败需记录（npm audit 的 ENOLOCK 属环境事实，已在 command-log 记录）。

## 4. 与方案 §1 基线的差异表

| 项 | 方案基线 | 实测（冻结快照） | 判定 |
|---|---|---|---|
| src+tests 总行数 | 44,218 | 44,423 | 漂移 +0.5%（<5%，正常代码漂移） |
| 非测试源码 | ~20,757 行 / 42 ts + 36 vue | 20,757 行 / 42 ts + 36 vue | 一致 |
| 测试 | 66 文件 ~23,461 行 | **68 文件** 23,666 行 | 漂移：+2 文件（实测为准） |
| src/sse/connect.ts | 120 行 | **299 行** | **重大漂移**（+149%），方案线索失准，通读时以实测为准 |
| useSessionList.ts | 557 或 303（两说） | **557 行** | 两说已裁决：557 |
| ChatView.test.ts 2737 行存在 | 已证伪警示 | 实测 2737 行，存在 | 警示确认（二手结论不可信原则成立） |
| sidecar 契约仓 tag | v4.4.0 | v4.4.0（HEAD 0b836e78） | 一致 |
| docs/*.md | 15 文件 | docs/ 下 14 文件（+docs/audit/AUDIT-PLAN.md=15） | 一致（含 audit 目录计） |

## 5. 规模与结构盘点（A2）

### 5.1 全部源文件行数排行（src+tests，[test] 标注；完整 78 文件见 <RUN_DIR>/wc-all.txt）
| 2737 | src/components/chat/ChatView.test.ts |   2737 src/components/chat/ChatView.test.ts |
| 2447 | src/api/endpoints.test.ts |   2447 src/api/endpoints.test.ts |
| 1620 | src/composables/useMessages.test.ts |   1620 src/composables/useMessages.test.ts |
| 1589 | src/api/endpoints.ts |   1589 src/api/endpoints.ts |
| 1572 | src/views/MainShell.test.ts |   1572 src/views/MainShell.test.ts |
| 1554 | src/views/MainShell.vue |   1554 src/views/MainShell.vue |
| 1313 | src/composables/useRecentSessions.test.ts |   1313 src/composables/useRecentSessions.test.ts |
| 1236 | src/components/chat/ChatView.vue |   1236 src/components/chat/ChatView.vue |
| 923 | src/markdown/renderer.test.ts |    923 src/markdown/renderer.test.ts |
| 909 | src/composables/useTokenStream.test.ts |    909 src/composables/useTokenStream.test.ts |
| 886 | src/composables/useMessages.ts |    886 src/composables/useMessages.ts |
| 815 | src/composables/useSessionList.test.ts |    815 src/composables/useSessionList.test.ts |
| 793 | src/sse/connect.test.ts |    793 src/sse/connect.test.ts |
| 793 | src/composables/useRecentSessions.ts |    793 src/composables/useRecentSessions.ts |
| 720 | src/api/client.test.ts |    720 src/api/client.test.ts |
| 700 | src/components/chat/ChatComposer.vue |    700 src/components/chat/ChatComposer.vue |
| 618 | src/components/QuestionCard.test.ts |    618 src/components/QuestionCard.test.ts |
| 612 | src/api/protocol.ts |    612 src/api/protocol.ts |
| 605 | src/composables/usePendingCards.test.ts |    605 src/composables/usePendingCards.test.ts |
| 557 | src/composables/useSessionList.ts |    557 src/composables/useSessionList.ts |
| 535 | src/chat/blocks.ts |    535 src/chat/blocks.ts |
| 500 | src/components/panes/LinkedProjectsSection.vue |    500 src/components/panes/LinkedProjectsSection.vue |
| 499 | src/components/chat/ChatMessageList.test.ts |    499 src/components/chat/ChatMessageList.test.ts |
| 498 | src/components/panes/ContextTab.vue |    498 src/components/panes/ContextTab.vue |
| 488 | src/composables/useTokenStream.ts |    488 src/composables/useTokenStream.ts |
| 485 | src/components/panes/ContextTab.test.ts |    485 src/components/panes/ContextTab.test.ts |
| 485 | src/components/chat/ChatComposer.test.ts |    485 src/components/chat/ChatComposer.test.ts |
| 483 | src/components/chat/ChatMessageList.vue |    483 src/components/chat/ChatMessageList.vue |
| 473 | src/markdown/renderer.ts |    473 src/markdown/renderer.ts |
| 465 | src/components/panes/RecentSessionsSection.vue |    465 src/components/panes/RecentSessionsSection.vue |
| 455 | src/components/chat/FilePreview.test.ts |    455 src/components/chat/FilePreview.test.ts |
| 416 | src/chat/blocks.test.ts |    416 src/chat/blocks.test.ts |
| 406 | src/components/chat/FilePreview.vue |    406 src/components/chat/FilePreview.vue |
| 401 | src/components/panes/LinkedProjectsSection.test.ts |    401 src/components/panes/LinkedProjectsSection.test.ts |
| 399 | src/composables/usePendingCards.ts |    399 src/composables/usePendingCards.ts |
| 394 | src/components/panes/DiffTab.vue |    394 src/components/panes/DiffTab.vue |
| 372 | src/components/panes/FilesTab.vue |    372 src/components/panes/FilesTab.vue |
| 364 | src/api/health.ts |    364 src/api/health.ts |
| 359 | src/components/chat/PartCards.vue |    359 src/components/chat/PartCards.vue |
| 355 | src/components/QuestionCard.vue |    355 src/components/QuestionCard.vue |
| 353 | src/markdown/codeCopy.test.ts |    353 src/markdown/codeCopy.test.ts |
| 349 | src/components/panes/RecentSessionsSection.test.ts |    349 src/components/panes/RecentSessionsSection.test.ts |
| 313 | src/components/panes/SessionRow.vue |    313 src/components/panes/SessionRow.vue |
| 299 | src/sse/connect.ts |    299 src/sse/connect.ts |
| 290 | src/api/client.ts |    290 src/api/client.ts |
| 287 | src/components/panes/LeftPane.test.ts |    287 src/components/panes/LeftPane.test.ts |
| 266 | src/components/panes/LeftPane.vue |    266 src/components/panes/LeftPane.vue |
| 247 | src/components/chat/AssistantMessageRow.vue |    247 src/components/chat/AssistantMessageRow.vue |
| 239 | src/components/chat/StopConfirmDialog.vue |    239 src/components/chat/StopConfirmDialog.vue |
| 238 | src/components/chat/UserMessageRow.vue |    238 src/components/chat/UserMessageRow.vue |
| 224 | src/components/PermissionCard.vue |    224 src/components/PermissionCard.vue |
| 222 | src/components/panes/UsageRing.vue |    222 src/components/panes/UsageRing.vue |
| 220 | src/components/panes/SessionRow.test.ts |    220 src/components/panes/SessionRow.test.ts |
| 215 | src/components/chat/PartCards.test.ts |    215 src/components/chat/PartCards.test.ts |
| 213 | src/components/panes/LinkProjectDialog.vue |    213 src/components/panes/LinkProjectDialog.vue |
| 213 | src/components/chat/StatusSlot.test.ts |    213 src/components/chat/StatusSlot.test.ts |
| 207 | src/sse/parse.ts |    207 src/sse/parse.ts |
| 204 | src/sse/parse.test.ts |    204 src/sse/parse.test.ts |
| 202 | src/components/chat/ToolCardShell.vue |    202 src/components/chat/ToolCardShell.vue |
| 200 | src/composables/useCatalogs.test.ts |    200 src/composables/useCatalogs.test.ts |
| 196 | src/components/chat/StatusSlot.vue |    196 src/components/chat/StatusSlot.vue |
| 187 | src/components/panes/FolderPickerDialog.vue |    187 src/components/panes/FolderPickerDialog.vue |
| 187 | src/api/etagCache.test.ts |    187 src/api/etagCache.test.ts |
| 185 | src/sse/replay.ts |    185 src/sse/replay.ts |
| 180 | src/chat/todoState.test.ts |    180 src/chat/todoState.test.ts |
| 178 | src/components/chat/ChatTopBar.vue |    178 src/components/chat/ChatTopBar.vue |
| 176 | src/composables/useTurnEdges.ts |    176 src/composables/useTurnEdges.ts |
| 170 | src/sse/replay.test.ts |    170 src/sse/replay.test.ts |
| 170 | src/composables/useTurnEdges.test.ts |    170 src/composables/useTurnEdges.test.ts |
| 170 | src/components/panes/SessionActionMenu.vue |    170 src/components/panes/SessionActionMenu.vue |
| 167 | src/components/panes/RightPane.vue |    167 src/components/panes/RightPane.vue |
| 161 | src/components/panes/RenameDialog.vue |    161 src/components/panes/RenameDialog.vue |
| 151 | src/components/chat/AssistantMessageRow.test.ts |    151 src/components/chat/AssistantMessageRow.test.ts |
| 151 | src/components/ExpandCard.vue |    151 src/components/ExpandCard.vue |
| 150 | src/composables/useCatalogs.ts |    150 src/composables/useCatalogs.ts |
| 150 | src/components/panes/FilesTab.test.ts |    150 src/components/panes/FilesTab.test.ts |
| 141 | src/api/etagCache.ts |    141 src/api/etagCache.ts |
| 140 | src/components/chat/StopConfirmDialog.test.ts |    140 src/components/chat/StopConfirmDialog.test.ts |
| 140 | src/components/ExpandCard.test.ts |    140 src/components/ExpandCard.test.ts |
| 135 | src/components/panes/SessionConfirmDialog.vue |    135 src/components/panes/SessionConfirmDialog.vue |
| 135 | src/components/panes/ConnectionDiagnostics.vue |    135 src/components/panes/ConnectionDiagnostics.vue |
| 135 | src/components/panes/ConnectionDiagnostics.test.ts |    135 src/components/panes/ConnectionDiagnostics.test.ts |
| 129 | src/composables/useProjectFavorites.test.ts |    129 src/composables/useProjectFavorites.test.ts |
| 123 | src/components/panes/RenameDialog.test.ts |    123 src/components/panes/RenameDialog.test.ts |
| 121 | tests/visual-contract.test.ts |    121 tests/visual-contract.test.ts |
| 111 | src/composables/useStreamPacer.test.ts |    111 src/composables/useStreamPacer.test.ts |
| 111 | src/components/PermissionCard.test.ts |    111 src/components/PermissionCard.test.ts |
| 109 | src/composables/skeletonFetchCache.test.ts |    109 src/composables/skeletonFetchCache.test.ts |
| 106 | src/components/panes/ConnectionPopover.vue |    106 src/components/panes/ConnectionPopover.vue |
| 102 | src/components/panes/FolderPickerDialog.test.ts |    102 src/components/panes/FolderPickerDialog.test.ts |
| 100 | src/composables/useProjectFavorites.ts |    100 src/composables/useProjectFavorites.ts |
| 100 | src/components/chat/StreamingText.vue |    100 src/components/chat/StreamingText.vue |
| 98 | src/components/chat/FrameworkNoticeCard.vue |     98 src/components/chat/FrameworkNoticeCard.vue |
| 97 | src/components/panes/SessionActionMenu.test.ts |     97 src/components/panes/SessionActionMenu.test.ts |
| 96 | src/chat/todoState.ts |     96 src/chat/todoState.ts |
| 92 | src/composables/useModelCatalog.test.ts |     92 src/composables/useModelCatalog.test.ts |
| 92 | src/components/chat/ToolCardShell.test.ts |     92 src/components/chat/ToolCardShell.test.ts |
| 91 | src/components/chat/icons.ts |     91 src/components/chat/icons.ts |
| 84 | tests/batch-c-motion-contract.test.ts |     84 tests/batch-c-motion-contract.test.ts |
| 82 | src/components/chat/FrameworkNoticeCard.test.ts |     82 src/components/chat/FrameworkNoticeCard.test.ts |
| 77 | src/components/panes/SessionConfirmDialog.test.ts |     77 src/components/panes/SessionConfirmDialog.test.ts |
| 76 | src/composables/useDirectoryColor.test.ts |     76 src/composables/useDirectoryColor.test.ts |
| 75 | src/components/chat/SubAgentCard.test.ts |     75 src/components/chat/SubAgentCard.test.ts |
| 71 | src/utils/time.test.ts |     71 src/utils/time.test.ts |
| 71 | src/composables/useSessionSubtree.test.ts |     71 src/composables/useSessionSubtree.test.ts |
| 70 | src/composables/skeletonFetchCache.ts |     70 src/composables/skeletonFetchCache.ts |
| 70 | src/components/chat/RunningPill.vue |     70 src/components/chat/RunningPill.vue |
| 69 | src/composables/useStreamPacer.ts |     69 src/composables/useStreamPacer.ts |
| 69 | src/components/panes/UsageRing.test.ts |     69 src/components/panes/UsageRing.test.ts |
| 66 | src/composables/useModelCatalog.ts |     66 src/composables/useModelCatalog.ts |
| 65 | src/chat/expandCache.test.ts |     65 src/chat/expandCache.test.ts |
| 64 | src/composables/useSessionSubtree.ts |     64 src/composables/useSessionSubtree.ts |
| 60 | src/chat/expandCache.ts |     60 src/chat/expandCache.ts |
| 59 | src/components/panes/ConnectionPopover.test.ts |     59 src/components/panes/ConnectionPopover.test.ts |
| 56 | src/api/errorCopy.ts |     56 src/api/errorCopy.ts |
| 55 | src/utils/projectColor.test.ts |     55 src/utils/projectColor.test.ts |
| 54 | src/utils/path.test.ts |     54 src/utils/path.test.ts |
| 54 | src/components/chat/SubAgentCard.vue |     54 src/components/chat/SubAgentCard.vue |
| 54 | src/components/chat/StreamingText.test.ts |     54 src/components/chat/StreamingText.test.ts |
| 53 | src/composables/useElapsedTimer.ts |     53 src/composables/useElapsedTimer.ts |
| 50 | src/version.test.ts |     50 src/version.test.ts |
| 50 | src/api/errorCopy.test.ts |     50 src/api/errorCopy.test.ts |
| 48 | src/sse/watermark.test.ts |     48 src/sse/watermark.test.ts |
| 48 | src/components/panes/RightPane.test.ts |     48 src/components/panes/RightPane.test.ts |
| 46 | src/utils/time.ts |     46 src/utils/time.ts |
| 45 | src/utils/clipboard.test.ts |     45 src/utils/clipboard.test.ts |
| 44 | src/composables/useRightPane.ts |     44 src/composables/useRightPane.ts |
| 44 | src/composables/sidDirectoryCache.ts |     44 src/composables/sidDirectoryCache.ts |
| 43 | src/composables/useDirectoryColor.ts |     43 src/composables/useDirectoryColor.ts |
| 43 | src/composables/sidDirectoryCache.test.ts |     43 src/composables/sidDirectoryCache.test.ts |
| 42 | src/markdown/codeCopy.ts |     42 src/markdown/codeCopy.ts |
| 38 | src/utils/model.test.ts |     38 src/utils/model.test.ts |
| 37 | src/composables/useBreakpoint.ts |     37 src/composables/useBreakpoint.ts |
| 36 | src/utils/projectColor.ts |     36 src/utils/projectColor.ts |
| 36 | src/utils/clipboard.ts |     36 src/utils/clipboard.ts |
| 33 | src/sse/watermark.ts |     33 src/sse/watermark.ts |
| 30 | src/utils/path.ts |     30 src/utils/path.ts |
| 30 | src/composables/useDrawerState.ts |     30 src/composables/useDrawerState.ts |
| 30 | src/components/chat/RunningPill.test.ts |     30 src/components/chat/RunningPill.test.ts |
| 29 | src/composables/useDrawerState.test.ts |     29 src/composables/useDrawerState.test.ts |
| 29 | src/components/chat/ChatTopBar.test.ts |     29 src/components/chat/ChatTopBar.test.ts |
| 19 | src/utils/model.ts |     19 src/utils/model.ts |
| 18 | src/router/index.ts |     18 src/router/index.ts |
| 16 | src/version.ts |     16 src/version.ts |
| 13 | src/main.ts |     13 src/main.ts |
| 7 | src/App.vue |      7 src/App.vue |

### 5.2 src/ 目录结构（路径序，非测试）

（见 5.1 表按路径排列；目录: api/{endpoints,protocol,client,health,errorCopy}.ts；composables/{useMessages,useRecentSessions,useSessionList,useTokenStream,usePendingCards,useSessionSubtree,useDrawerState,sidDirectoryCache,skeletonFetchCache?}.ts——以 5.1 实测为准）

### 5.3 docs/ 清单

| 文件 | 行数 |
|---|---|
| /home/mar/personal_projects/oc-webui/docs/changed-refinement-plan.md | 56 |
| /home/mar/personal_projects/oc-webui/docs/DEPLOYMENT.md | 149 |
| /home/mar/personal_projects/oc-webui/docs/design-audit.md | 156 |
| /home/mar/personal_projects/oc-webui/docs/HANDOFF.md | 159 |
| /home/mar/personal_projects/oc-webui/docs/m3-acceptance.md | 24 |
| /home/mar/personal_projects/oc-webui/docs/m4-plan.md | 87 |
| /home/mar/personal_projects/oc-webui/docs/m7-plan.md | 75 |
| /home/mar/personal_projects/oc-webui/docs/mvp-plan.md | 289 |
| /home/mar/personal_projects/oc-webui/docs/redesign-plan.md | 547 |
| /home/mar/personal_projects/oc-webui/docs/v3-traffic-plan.md | 179 |
| /home/mar/personal_projects/oc-webui/docs/v4-adoption-plan.md | 56 |
| /home/mar/personal_projects/oc-webui/docs/v4-only-plan.md | 48 |
| /home/mar/personal_projects/oc-webui/docs/v4-pending.md | 62 |
| /home/mar/personal_projects/oc-webui/docs/wave2-plan.md | 166 |
| /home/mar/personal_projects/oc-webui/README.md | 52 |
| /home/mar/personal_projects/oc-webui/CHANGELOG.md | 24 |

### 5.4 src/api/endpoints.ts 导出符号全清单（37 个）

ModeInfo, selectWireVersion, v4FeatureEnabled, detectApiMode, getCachedMode, sessionPostActionsEnabled, getDirectories, getAgents, getCommands, listDir, getProviders, getChildren, SessionsQuery, getSessions, getSessionSkeleton, getSessionStatus, MessagesQuery, getMessages, getMessageFull, getExpand, archiveSession, deleteSession, renameSession, createSession, sendPrompt, abortSession, questionReply, questionReject, permissionReply, getQuestions, getPermissions, FILE_CONTENT_PATH, fileUrl, getFileContent, parseFileContentHref（+ getExpand 系列内部含 getExpandText 等类别包装，见通读）

### 5.5 src/api/protocol.ts 导出全清单（60 项）

API_PATHS, messagesPath, sessionPath, sessionChildrenPath, messageFullPath, LegacyContent, ExpandCategory, ExpandRef, FileDiff, InfoSummaryDiffsFragmentData, TextFragmentData, StateOutputFragmentData, StateErrorFragmentData, StateInputFragmentData, StateMetadataFragmentData, StateAttachmentsFragmentData, UrlFragmentData, SourceFragmentData, SnapshotFragmentData, CompactionFragmentData, ExpandFragmentDataMap, ExpandMessageFragmentResponse, ExpandPartCategory, ExpandPartFragmentResponse, ExpandFragmentResponse, ExpandCapabilities, VersionCapabilities, V3_QUERY, V4_QUERY, V4_ERROR_CODES, WIRE_VERSION, CLIENT_SUPPORTED_WIRE, V4_CAPABILITY_KEYS, V4CapabilityKey, V4_RESYNC_REASONS, V4ResyncReason, wireVersionParam, V3_ENVELOPE, VERSIONS_FIELDS, PLACEHOLDER_PART_PREFIX, SSE_EVENTS, VersionsResponse, Page, SessionsPage, SessionTokenColumns, SessionSkeleton, SessionSkeletonV4, MessageSkeleton, MessagePartSkeleton, DirectoryEntry, LegacyEntry, ProviderModelEntry, ProviderEntry, CreatedSession, AgentEntry, CommandEntry, SessionStatusEntry, DigestPayload, TextPromptInput, PromptInput, PromptAck, PermissionReplyValue, QuestionOption, QuestionInfo, QuestionEntry, PermissionEntry, QuestionAskedProperties, PermissionAskedProperties, QpDirectoryError, QpEnvelope, QpControlFrame, SseFrame(re-export)

## 6. 关键词扫描台账（A4）

完整逐条命中（45 关键词 / 约 2400+ 命中 / 2720 行台账）见 `evidence/keyword-hits.md`。高频总量概览：

| 关键词 | 命中 | 关键词 | 命中 | 关键词 | 命中 |
|---|---|---|---|---|---|
| v4 | 350 | resync | 283 | epoch | 270 |
| v3 | 175 | v2 | 143 | partial | 132 | 
| changed | 137 | ApiMode | 123 | degraded | 112 |
| 透传 | 94 | Last-Event-ID | 75 | capabilities | 67 |
| Legacy | 59 | 304 | 61 | ETag | 54 | 
| fallback | 55 | legacy | 45 | selectedWireVersion | 44 |
| required | 34 | readiness | 30 | v=3 | 28 |
| V3_/V4_ | 25/25 | wireVersion | 23 | thin_route_not_found | 23 |
| satisfied | 22 | version_required | 20 | unsupported_version | 17 |
| invalid_cursor | 14 | version_incompatible | 12 | auxiliary_unavailable | 11 |
| 其余 | ≤9 | | | | |

## 7. A5 完成判据自查

- [x] 冻结快照块（HEAD/指纹/RUN_DIR/副本四项验证/映射表）
- [x] 全部表格（排行/树/docs/导出清单）
- [x] 基线差异表
- [x] test/build/audit 结果含退出码
- [x] 关键词台账
- [x] §13.6 事故显著记录

## 8. 附录：事故 2——审计期间真实仓库被外部进程并发修改（Phase A 边界快检发现）

- 时间窗：21:48:45–21:51:50（A1 冻结之后、Phase A 收尾快检之前）；HEAD 未移动（仍 3089980）。
- 现象：15 个 tracked 文件 +335/−42（endpoints/protocol/ChatView/SessionRow/RecentSessionsSection/useSessionList/useRecentSessions/time 及其测试）。
- 判定：非本审计写入（本审计对真实仓库无写操作；改动模式为外部并发开发）。留档：`<RUN_DIR>/incident/incident-2-external-drift.{md,diff}` 与 `incident-2-status.txt`。
- 处置：**后续全部源码读取/行号引用以隔离副本 `<RUN_DIR>/webui-run` 为准**（副本指纹 cmp 冻结清单 PASS）；evidence/keyword-hits.md 已基于副本重生成（v2）；早前 wc 测量经 diff 验证与冻结副本一致，无需修正。
- R4 预告：重算真实仓库指纹将出现这 15 文件差异——已在案的外部漂移，非审计写入；R4 报告引用本记录。
- 结论影响：本审计全部结论针对**冻结快照**（<webui-HEAD>=3089980 工作区于 2026-08-20 21:46-21:47 的状态）；外部并发修改后的新状态不在本轮审计范围，仅作为环境事实记录（P3 观察候选）。

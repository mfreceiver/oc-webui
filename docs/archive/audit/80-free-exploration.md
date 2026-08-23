# 80-free-exploration.md — Phase H 自由探索（有边界、只记录）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/80-free-exploration.md。

## 1. git 考古（466d45e 之后 17 提交）

- 迁移提交 466d45e（36 文件 +940/−2452）：声明与 diff 一致（ApiMode/V2 头/legacyPath/permission v2 路由/三 legacy 刷新路径全删——B1 全路径核验佐证）；**deleted 文件同名残留：零**（--name-status D 清单与现文件对照）。
- 抽样 4 提交信息 vs 实际：94a082f（POST 族——endpoints.ts:1147-1188 ✓）、ce2fe08（providers 数组投影——projectProviders ✓）、43fce53（七项——ContextTab 面板/复制 ID/子活动排序均在码 ✓）、3abbe2c（父标题跟随——parentTitle computed ✓）。**未发现夸大/遗漏**。
- 附加发现：release tag 缺失——git describe 基线 v4.5.1 提交存在但 tag 只到 v4.4.1（`v4.4.1-4-g3089980`）→ **F-037（P3：v4.5.0/v4.5.1 发布提交未打 tag；v4-pending「v4.0.0 tag 被历史提交占用故从 4.1.0 起」的 tag 纪律自 4.2 起松懈）**。冻结后外部进程又打了 v4.5.2（d1ae7b4 describe 待验——不在本轮范围）。

## 2. 异步正确性

- Promise.all 使用点 9 处逐个审：useRecentSessions:437/444（fetchStatus 内部恒不 reject ✓ 主链 reject 上抛有 catch ✓）；:623（try/catch 全量回退 ✓）；useSessionList:225（refreshStatuses 内吞 ✓）；其余 allSettled 语义正确（partial 预期场景）✓。**无部分失败语义缺陷**。
- fire-and-forget（void ×19）：全部指向内部自带 try/catch 的函数（refresh/load/refreshStatuses/consumePending 链）——抽查无 unhandled rejection 路径。**正面结论**。

## 3. abort 语义

- abortSession 前置守卫（generationID+active+previousError 一致性，ChatView:759-787）防误杀新生成 ✓；连点：aborting 防重入 ✓；stop 确认对话框两击语义 ✓。在途请求清理：abort 不断流（token 流持续到 idle/handover）——语义正确（abort 后服务端仍发完结帧）。**无发现**。

## 4. 魔法数清单

34 处超参常量**全部具名**（`_MS/_LIMIT/_MAX/_CAP/_THRESHOLD` 后缀命名纪律良好）；裸字面 setTimeout/setTimeout 数字仅 3200（toast 常量内联 MainShell:172——单点可接受）。**无问题**。

## 5. 可访问性快扫

aria/role 使用 72 处（非 test）——密度良好；已修复 design-audit P0 焦点项（G 阶段核验）；残余：四模态 aria-modal/圈闭不均（F-027 范畴）。

## 6. 错误文案一致性

errorCopy 中文统一 ✓；英文残留=编程错误串（护栏⑩）+「Error: …」兜底前缀（F-023）。

## 7. i18n/时区/格式化

- 时间：formatRelativeTime 单源+ChatView relTime 简化副本（C4 已记）；本地时区 calendarDaysBetween DST 安全（utils/time.ts:16-22）✓。
- 数字：Intl.NumberFormat('en-US') 两处实例化（UsageRing/ContextTab——微重复 P3）。
- 双语注释纪律 ✓（C5）。

## 8. 构建配置

- tsconfig 链：@vue/tsconfig（strict 继承）+noUnused*/noFallthrough/erasableSyntaxOnly ✓；无 skip 检查豁免 ✓。
- vite：无 manualChunks（单分块——F-031e）；vitest exclude 防并行 worktree 污染的注释级防御 ✓（聪明）。

## 9. 直觉异常登记（≤3 命令调查上限遵守）

1. `v4-pending §一` 记 live 探测基线为 `http://192.168.3.197:14095`——本轮实测该端口已是 **HTTPS**（live-probe.md）→ 部署形态变化未同步文档（F-036 关联）。
2. `useCatalogs` 无 TTL 代码但 HANDOFF 授予 300s 陈旧语义——语义实为 **sidecar 侧**缓存（G 阶段已辨析，文档措辞归位候选）。
3. `deleteSession` 失败回退会继续删全部子会话（MainShell:686-699）——产品语义存疑（父删失败仍删子？）但非缺陷：树删除的用户意图覆盖。**仅记录**。

## 本阶段发现索引

F-037（新：release tag 纪律松懈 P3）；其余为正面结论与 §9 观察（不计发现）

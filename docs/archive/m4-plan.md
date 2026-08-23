# M4 计划 — 平板/PC 布局重构（侧栏 project 组织 + 卡片折叠）

> **[ARCHIVED @ 2026-08-23]** M4C 台账标"延后"实际已落地（FilesTab/DiffTab/listDir/FilePreview，形态与计划略有差异），M4A/B/C 全部完成。原路径 docs/m4-plan.md。
> 立项：2026-08-17。用户需求（m00837）+ 决策 D10–D12（m00847 用户原话拍板）。
> 前置调研：lib-1（行业 UX）/ exp-1（ocdroid 卡片折叠与 project 组织）/ exp-2（slimapi 能力边界），结论固化于 HANDOFF 会话记录。

## 0. 范围与决策

| 决策 | 内容 | 来源 |
|---|---|---|
| D10 | project 组织参考 ocdroid：分组键=directory（非 projectID），显示名=basename，重名父路径消歧 | 用户 m00847 |
| D11 | 客户端聚合+过滤：localStorage 收藏 project；「近期任务」仅显示收藏 project 的会话 | 用户 m00847 |
| D12 | /file 启用（右侧栏文件浏览）入待办，暂不启用 → M4C 延后 | 用户 m00847 |

布局目标（m00837）：左侧边栏（上部「近期任务」+下部「projects」，一级可折叠；project 二级可折叠；三级=有效会话；project 排序=会话最近活动倒序/项目名正倒序）；中间会话区（标题+双方内容+底部输入框，卡片折叠学 ocdroid）；右侧辅助栏延后（M4C）。

## 1. 事实基线（调研已核实，勿重复调研）

**slimapi 侧（exp-2）**：
- `getDirectories` 返回目录列表（v3 `?directory=` 不适用，全局端点）；每目录并行拉 `getSessions(directory=)` 可行。
- sessions 排序服务端恒 `desc(time_updated),desc(id)`——最近活动倒序天然成立；prompt 提交即 touch time.updated。
- skeleton 有 `time.updated`/`archived`/`title` 字段；archived 无服务端过滤参数 → 客户端过滤。
- catalog（agent/command）已有 useCatalogs；`/file` 系列端点存在但 D12 不启用。

**ocdroid 侧（exp-1 + 编排者自查）**：
- 卡片折叠三层：ChatRenderBlockBuilder（parts 拍平 Conversation/ToolRun/Fold，**连续 tool≥2 折叠，user 轮/reasoning 是硬缝**）→ 纯函数分组 → ToolCardShell 统一外壳（icon+title+subtitle+status+chevron）。
- 折叠条=类别 Icon+计数（READS·EDITS·SHELL·THINKING·CONTROL），无文字标题。
- 展开态记忆=模块级 Map，键 `messageId|partId`（组件重建不重置）。
- part 分类：read/glob/grep→READS；write/edit→EDITS；bash→SHELL；reasoning→THINKING；task 不折叠；todowrite/question 隐藏（我们有 question 卡片通道，保留现有 PendingCards，消息内 question part 照 ocdroid 隐藏）。
- project 组织：WorkdirPaths.kt:116 `workdirBasename()`=最后非空段；WorkdirPrefs.kt=MRU 收藏（存储原始路径供 API 扇出，**仅比较用 normalize**：`trim().trim('/')`；上限 30）。

**行业 UX（lib-1）**：Block goose「近期+项目折叠树」双轨与目标一致；相对时间递增粒度+60s 刷新；折叠记住展开状态。

**本仓现状**：
- Sidebar.vue（DirectorySwitcher+SessionList 纵排）+ useSessionList（digest 驱动+watermark+节流）——M1 十八轮评审打磨，**其并发内核不动**。
- MessageView.vue 787 行（M2/M3 评审结晶：live 交接/代次闸门/SSE）——M4B 只动**渲染层**（template 渲染段抽组件），逻辑层（useMessages/useTokenStream 接线、状态机）零改动。
- 现有 part 渲染：text→markdown（renderer.ts 四层防线）；未知 part→placeholder 折叠提示。

## 2. M4A 侧栏重构（Lane A）

**新增**：
- `src/composables/useProjectFavorites.ts`：localStorage `oc-webui:project-favorites`（原始路径数组，MRU 头插，normalize 键 `trim().trim('/')` 去重，上限 30；暴露 `favorites/favoriteKeys/isFavorite(dir)/toggleFavorite(dir)`；存储原始路径——扇出与显示需要）。
- `src/composables/useRecentSessions.ts`：收藏集 → 并行 `getSessions(directory=, limit=20)` → 过滤 archived → 合并按 `time.updated` desc → 取前 10；digest 帧触发节流刷新（5s 窗口，复用 useSessionList 同款 trailing 模式）；目录集变化（收藏增删）重拉；代次守卫（seq 模式，切收藏集在途作废）。
- `src/utils/time.ts`：`formatRelativeTime(ts, now?)`（刚刚/N 分钟前/N 小时前/昨天/M-D 或 YYYY-M-D，>7d 绝对）；纯函数+单测。
- `src/utils/path.ts`：`dirBasename(dir)`（最后非空段，root 返回 '/'）+重名消歧 `disambiguateByParent(names)`（仅重名项附加父路径段）。

**改造**：
- Sidebar.vue 重写为两区：§近期任务（useRecentSessions 平铺列表，项=title+相对时间+状态徽标）+§projects（收藏列表；每项=basename（重名消歧）+会话数+折叠 chevron；展开=该 project 有效会话列表（复用 SessionList 单目录形态或轻量变体）；project 级排序切换（最近活动倒序⇄名称正/倒序，本地状态）；空态引导「在目录切换器中收藏」）。
- DirectorySwitcher.vue：目录项加收藏星标（toggleFavorite）；保留切换功能。
- HomeView：接线新 Sidebar（selectedDirectory 语义不变——project 点击=切换目录+选中其最新会话或会话列表态）。
- 展开状态记忆：模块级 Map（目录级，ocdroid 模式）。

**约束**：useSessionList/useMessages/endpoints/protocol/SSE 层零改动；测试覆盖新 composables+组件（vitest，mock endpoints）。

## 3. M4B 卡片折叠（Lane B）

**新增**：
- `src/chat/blocks.ts`：纯函数 `buildRenderBlocks(parts, opts)` → `RenderBlock[]`：
  - `Conversation`（text part，直渲 markdown）/ `ToolRun`（单个 tool part）/ `Fold`（连续 tool≥2 分组，user 轮/reasoning 硬缝）。
  - 分类表 `classifyPart(part)`：read/glob/grep→READS，write/edit→EDITS，bash→SHELL，reasoning→THINKING，task→独立 ToolRun（不折叠），todowrite→CONTROL（折叠），question part→隐藏（卡片通道已有），text→Conversation。
  - foldKey 生成 `${messageId}|${fold 首part id}`。
- `src/components/chat/ToolFoldBar.vue`：类别 icon+计数（无文字标题），点击 toggle；受控组件。
- `src/components/chat/ToolCardShell.vue`：统一外壳（icon+title+subtitle+状态+chevron+slot）。
- `src/components/chat/PartCards.vue`：各 part 类别渲染（READS=文件名列表摘要、EDITS=文件±行数摘要、SHELL=$cmd 首行、THINKING=摘要）。

**改造（仅渲染层）**：
- MessageView.vue：消息 parts 渲染段替换为 `buildRenderBlocks` 驱动；展开态模块级 Map（key=foldKey）；fold 展开后逐 ToolRun 渲染 PartCards；**/full 展开逻辑（expandMessage）与 live 流（useTokenStream liveParts）不变**——live 期间 parts 走现有直渲（折叠只作用于已完成消息的渲染管线，live 结束 natural 重渲染自动分组）。
- 样式：折叠态透明背景、展开态 surface 背景+边框（style.css 既有 token）。

**约束**：useMessages/useTokenStream/SSE/状态机零改动；MessageView 逻辑段（script 中接线/守卫）零改动，只动 template 渲染段+新子组件导入；grouper 纯函数 100% 单测覆盖（边界：空 parts/全 tool/硬缝/user 夹缝/live 占位）。

## 4. 写域划分（并行无冲突）

| | Lane A（M4A） | Lane B（M4B） |
|---|---|---|
| 新增 | useProjectFavorites/useRecentSessions/utils/time/utils/path+测试 | chat/blocks.ts+测试、chat/ToolFoldBar/ToolCardShell/PartCards+测试 |
| 改造 | Sidebar.vue、DirectorySwitcher.vue、HomeView.vue(+test) | MessageView.vue 渲染段(+test)、style.css 追加 |
| 禁改 | MessageView 全部、chat/**、api/**、useMessages/useSessionList/useTokenStream/useCatalogs | Sidebar/**、HomeView、api/**、composables/**（全部）、style.css 既有段 |

## 5. 出口标准

- M4A：收藏增删/近期列表过滤/排序切换/相对时间/折叠记忆全可用；新 composables 单测+组件测试；全仓 vitest 绿+`pnpm build`（vue-tsc -b）零错。
- M4B：连续 tool≥2 折叠/硬缝正确/分类条正确/展开记忆跨重建/边界全测；全仓绿+build 零错。
- 共同：bundle gzip 记录（基线 226.36KB）；rev-gpt 分 lane 评审 → rev-sgpt stage 评审（沿用 M0–M3 评审链模式）。

## 6. M4C（延后，D12）

/file 启用三前置：slimapi directory 白名单（防 tailnet 任意目录读，exp-2 已证风险）→ serve 加 mount+renderer L3 解禁+§9 修订 → 右侧栏文件树（单层懒展开，/file?path=）。全部待用户启动指令。

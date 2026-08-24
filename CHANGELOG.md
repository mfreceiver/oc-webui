# Changelog

本文件记录面向用户的版本变更。版本号遵循语义化版本（SemVer）。

## 4.16.2（2026-08-24）

系统性回归修复批（三波全修，测试 719→770；每项均对照 `pre-v4.16-rewrite` 取证、回归测试先行）：

- R1 功能阻塞：会话索引双通道重构——root(`parent:none` 500/页自动续)/topology(`parent:all`) 分离，digest 精拉不再取消在途全量+5s coalesce，加载四阶段状态机消除多圆环，unknown 徽标仅 topology degraded 显示，Recent 恢复 top-10，60s 可见轮询回归；时间线滚动——打开/流式自动置底+跟底状态机、80px 快速回底 FAB、分页 prepend 视口锚定、瞬时滚动条（800ms 消抖）；markdown 接线（`.markdown-content`+代码复制+880px 限宽断词禁横滚）；右栏数据链恢复（contextUsage/lastRequestTokens/todos 投影，codec 保留 `info.tokens/modelID/providerID/agent`）；顶栏真实会话标题。
- R2 语义丰富：subagent 派发卡（agent/状态/摘要/子会话导航）+task 完成通知严格解析；tool 七类语义 presenter（read 路径/search pattern+命中/edit diff 统计/execute 命令+退出码/耗时/错误态）；流式管线（150ms pacer/高度稳定/完成态 Markdown 切换/截断重连提示）；composer 单主输入面（36-84px 三行节制、36px 圆形发送按钮、目录色 accent、busy 状态层）。
- R3 视觉收尾：role 行视觉（assistant 目录色边线+时间/耗时 footer，user 66%/92% 气泡+hover 操作，assistant 不再泄漏 Fork）；三栏 surface 所有权归位（中心区独占 surface、侧栏 pane 负责背景、composer dock surface step 区分）；排版三级统一；选中子会话所属父行高亮接线（rootSessionIDOf 拓扑解析）；WorkspaceView 失效 token 清零。

## 4.16.1（2026-08-24）

深度 Bug Hunting 修复批（11 个已验证 bug 全修，报告 `docs/automatic/20260824-0708_bug-hunting.md`；每项均回归测试先行红→绿，测试总数 691→719）：

- P1 修复：BUG-001 SSE adapter autoConnect——修复全应用 SSE 从未启动（实时 digest/workflow/token/replay/resync 全失效）；BUG-002 破坏性命令 invocation generation——过期 subtree 收集不再武装错误的高危操作；BUG-003 recovery 拒绝后有界退避重试 + 零 unhandledRejection（原锁死无重试）。
- P2 修复：BUG-004 `__proto__` 键安全解码（Object.fromEntries，不丢键不污染原型）；BUG-005/006 FilesTab 导航事务化（成功才提交 history，失败保留 Retry 目标，Back peek-then-pop）；BUG-007 终态 retire write owner（迟到 HTTP 失败不再复活 resolved）；BUG-008 SSE listener 独立 try/catch 隔离（异常不再劫持流/阻断 cursor commit）；BUG-009 HTTP 200 body 中断归类为可重试传输错误（与 decode 错误拆分）；BUG-011 remount invocation generation（无残留 AbortError）。
- P3 修复：BUG-010 signal-aware retry delay（abort 即时响应）。
- 工程：tsconfig app 工程排除 `*.test.ts`（消除 TS2591）；新增 WorkspaceView SSE 生命周期、bridge recovery 活性、破坏性命令竞态、FilesTab 导航事务四类回归测试。

## 4.16.0（2026-08-24）

**v5 全量重写**：仅面向 v4 服务（slimapi ≥4.12.2 契约），Edge 151 为唯一客户端基线，彻底抛弃旧版兼容层。保留/移除/新增逐项清单见 `docs/REWRITE-PARITY.md`，执行记录见 `docs/REWRITE-NOTES.md`。

- 新增：API 分层栈——transport（判别式 ApiError）/bootstrap（assertV4Service 单次启动检查，替代原三层 670 行探测链）/contracts（v4 canonical 判别联合）/codecs（边界 decoder）/resources（分域端点）；SSE 栈重写——parser fail-closed、cursor 单一所有权（replay/resync 幂等）、心跳看门狗、Content-Type 校验、q/p 控制面 10 事件名全覆盖。
- 新增：权威状态层——DomainEvent 单向流（normalizer 唯一 wire→域边界）→ 纯函数 reducer → SessionMessageStore（复合键 registry/effectScope/shallowRef 整体替换）+ WorkflowStore 乐观卡 + messageSync 权威分页（readAuthorityPage→commitAuthoritySnapshot，每操作独立 AbortController，Retry-After 熔断）；竞态规格测试全覆盖（分页去重/删除不复活/resync/replay dedupe/跨 session fencing 等 22 条）。
- 新增：UI 原语库 `src/ui`（Dialog/Popover/Menu/Toast/ActionCard 等 14 组件）与 CSS @layer 分层（tokens/themes/base/primitives）；视图层 features/controllers + layouts + 五路由 hash 模式；Q/P 交互卡、composer agent/model/command 选择器（目录级持久化）、settled 消息 Markdown 渲染、provider error banner。
- 优化：Shiki grammar 按语言懒加载（原首代码块一次性加载 721KB raw）；markdown 管线模块化（renderer/plugins/sanitizer/highlighter 分离，DOMPurify 唯一终检）；ETag CAS 保留并更名 cache。
- 移除：v2/v3 协议协商与降级叙事、旧 sidecar/thin-route 三层启动检查、手写 UUID fallback、WebKit CSS 回退、ExecClipboard execCommand 回退、旧 renderer/composable/card 栈——合计退役 92 文件 36,072 行。
- 工程：TS strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess 全开，vue-tsc 0 诊断；测试重写为 680 条契约级（fake v4 transport，网络外联清零）；版本号单源化至 package.json；Vite target chrome150。

## 4.15.4（2026-08-23）

- 修复：CQ-001 v4 live 流式初始化断链——v4 wire 结构性不发布 snapshot 族而 delta 分支要求 mid 已匹配，导致自 v4-only 切换起 token 流式动画全灭；改为 delta 三态认领（空态首认领/同 mid 续写/异 mid 拒绝防迟到帧回退），partID 校验前置防「active 无 part」假 live。
- 修复：CQ-002 permission 决议幽灵帧名——RESOLVE_TYPES 误用从未上 wire 的 `permission.resolved`，外部/跨终端决议后权限卡无界滞留；对齐真实帧名 `permission.replied`（v2 经归一化自动命中）。
- 新增：CQ-004 partEventRevision strict `>` 去重账本——(messageID, partID) 域嵌套 Map、无效值 fail-open 不写账本、逐 part 精确生命周期清理（adoptFinalParts 部分收口不丢其余 watermark；重连/visibility/memory-limit 不清）。
- 测试：token 流测试矩阵全面改写为合法 v4 wire 形态（移除「v4 实例 + snapshot 前导」非法初始化，事件专用 wire helper 拆分）；恢复 β 迟到 truncated 双回归断言；permission 幽灵名反向用例（不删卡且不触发重拉）钉防回归。

## 4.15.3（2026-08-23）

- 新增：对齐 slimapi 4.12.0 修订六——终态收口五步（被驱逐/drop part 的终态经 revision 对账在 /full time.end 收口：覆盖终稿 + 解除 streamOwned → liveHandover 交接）；REST 合并规则（REST 对流式 live part 非权威，双源合并覆盖禁令；skeleton 无 part time 不推断未完成；message.updated 非独立终态判据）。
- 变更：token_memory_limit 恢复协议 v2（advisory）——流不终止、客户端零专用恢复动作；**随 4.12.0 退役 Q2 时代的 memory-limit 冻结/恢复链路**（frozen 行、onMemoryLimit 转存、'memory-limit' barrier kind 均已移除；continuity resync 冻结路径保留）。
- 测试：token 帧 seq 账本会话域锁定（切会话 reset，跨 sid seq 域不互抑）+ advisory seq 计账断言强化。

## 4.15.2（2026-08-23）

- 修复：Q4 重连对账 grace 窗口上限设定与取消路径直接测试；resync held-delta 用例补充。
- 清理：移除 `fileUrl` 死代码链路；FilesTab 接入共享 `fileDownload` 工具函数。
- 文档：参照路径随 opencode-src 迁移更新（ocdroid/opencode-src → oc-slimapi src-ref/）。

## 4.15.1（2026-08-23）

- 新增：question 挂起期消息同步根修（Q1-Q4）——question.asked 即时权威同步 barrier；resync/memory-limit 冻结 live 与权威恢复通知；可见会话 continuity resync 即时恢复；控制面同 epoch 重连节流对账。
- 修复：Q1 评审——barrier 首请求尊重退避、resync 接管竞态闭合；Q2 冻结证据竞态三修复；Q3 resync 接管在途初始请求与 digest 补偿；Q4 重连对账 grace 窗口防跨 chunk 竞态。
- 优化：显式 freeze epoch 回合边界；证据携带请求发起代次与 hint 所有权 ownerGen 隔离。

## 4.15.0（2026-08-23）

- 新增：三栏宽度体系重构——侧栏状态机（DOCKED/HIDDEN/AUTO_HIDDEN/FLOATING 归一 + 折叠释放轨道 + 迟滞）；流体轨几何（吃余量分配 + K 单调 + tier 合并 + 右栏 pin）；侧栏动画全表（@property 轨道过渡 + 进出场编排 + reduced-motion）；侧栏拖拽调宽 + 超宽屏外壳边界；列内分级（prose 880 舒适上限 + 移动端气泡 92%）。
- 重构：布局宽度常量单一来源——`shellConstants.ts` 驱动 CSS 变量。
- 优化：关联项目弹窗增强——浏览目录入口迁入弹窗、计数对齐活跃口径。
- 修复：ActionsMenu 浏览结果弹窗误关闭 + 连接诊断卡紧凑化；拖拽锁死/one 档 a11y/关闭链/ARIA/度量单源。

## 4.14.0（2026-08-22）

- 新增：对齐 slimapi 4.11.0 新能力全批迁移——差分刷新（messages `?since=` 状态机，SyncState 四态）；digest messagesRevision 水位驱动差分；file/raw 三消费端迁移（FilesTab/FilePreview/FileBrowseDialog）+ 共享 `fileContentType` 分流模块；thin ETag（children/diff 接入 If-None-Match→304 缓存回放）；readiness `sessions.details.v4` 同步；health 降级 banner + auxiliary_unavailable 退避。
- 优化：左栏紧凑化——关联项目紧凑单行会话行（--fs-small/共享 34px 动作列/标题截断）；浏览＋迁近期会话；解除关联对齐；垂直滚动条隐藏消抖。
- 文档：更正 AGENTS.md 远端名——remote 实为 origin（托管于 vectory）。

## 4.13.0（2026-08-22）

- 新增：FileBrowseDialog 中央大窗文件浏览（Tab trap/焦点恢复/stale 目录守卫/CSS.escape）；FilesTab 行菜单（浏览/下载）；SyncedSpinner 挂载时采样（相位同步+修复逐渲染 seek 冻结）；`useNowTick` 定时刷新 composable（sec·min·hr·day 格式）。
- 优化：侧栏两区 item 同基座——SessionRow 目录模式/LinkedProjects 复用+composite/busy 接通/无会话不渲染时间/子会话同款菜单链；工具卡移除文件尺寸与第二行副标题（READS 摘要并入单行）/EDITS 文件数右对齐/移除「运行中·已完成」文字（statusText opt-out）；聊天发送强制置底（forceScrollToBottom）/textarea 滚动条隐藏/选择器选中后不提供「默认」项；60s 可见轮询 + hidden digest trailing 守卫。

## 4.12.0（2026-08-22）

- 优化：设计体系整改 R1-R6 全批落地——Shiki 双主题解析 CSS（修复代码高亮整体失效）；pending/面包屑 outline→on-surface-variant；行内 code 统一 fs-code；删除 6 个死令牌；html 级抗锯齿移除。
- 新增：主题切换器——`useTheme` 三态（auto/light/dark）+ localStorage 持久化 + LeftPane 头部按钮（图标随偏好轮换）；色板可及性分档（文字 4.6/图标 3.05）；问询卡族 rem 清零 + qa-\* 共享层 `action-cards.css` + `--control-height` 令牌；locale 统一 zh-CN（紧凑时间格式/Intl zh-CN/dt 提供商）。
- 优化：`banner-error`/`btn-mini`/`truncate-single` 全局类；duration 令牌三档（quick/mid/slow）；spinner 复用；细横幅三胞胎合并；disabled opacity/36px/30px/10px 全量令牌化。

## 4.11.1（2026-08-22）

- 优化：API 端点使用优化——details 批量窗口替代逐会话点查、digest 驱动精拉（favEpoch 所有权/coveredGen 覆盖判定/串行 coalesce）、首开消息 limit=100、503 fail-closed 指数退避、missing 剔除缓存、degraded UI 标记。
- 修复：发送按钮对齐与图标恒白——竖直居中、左右留白对称、纸飞机朝上且三套主题下前景恒 `#ffffff`；发送图标 rotate(-45deg)。

## 4.11.0（2026-08-22）

- 新增：设计体系 B1-B4——颜色基础（P0 发送按钮对比度、49 令牌归并、别名清理、暗色表面渐变）；排版收敛（lh/fw/ls 令牌统一、等宽 CJK 回退、watermark `--wm-size` 模型）；质感层（motion/shadow/z 令牌、全局滚动条 + reduced-motion、bare-px 清理、入场动画）；别名清理（border-color 移除、scrim 纳入主题块、icon 死层删除、empty-state 打磨）。

## 4.10.0（2026-08-22）

- 新增：中间栏自适应空间——`useRailSpace` composable（`solveRailSpace` 纯函数镜像 CSS rail 常量、resize 驱动响应式）；MainShell 三级降级（center <720px → 自动折叠右栏，再折叠左栏；用户折叠的栏释放空间给中间栏；自动折叠的栏以临时向内浮动浮层重新打开 + scrim）。
- 修复：已关联项目计数徽标改为「· N ses」并与项目名点号分隔；左栏行对齐收敛——近期会话三角间距收紧、两分区文字左缘对齐；已关联项目标题去「的」，N session(s) 徽标上移标题行；LinkProjectDialog watch 加 `immediate` 兜底 open=true 直接挂载的首拉。

## 4.9.0（2026-08-22）

- 新增：对齐 oc-slimapi 4.9.0——PartCards 支持 `filesTotal`/`outputBytes`/status badges；EDITS 折叠态文件披露（`state.metadata.files`，骨架展示无展开）；协议类型 `PartSkeletonFilesItem` + `files`/`filesTotal`；新增 4 个测试套件（`useBreakpoint`/`useElapsedTimer`/`useRightPane`/`LinkProjectDialog`）。
- 优化：样式令牌收敛——移除重复 `--fs-16`/`--fs-20`，添加 `--composer-on-accent`，22 处字号 px→令牌，29 处圆角字面量→令牌，drawer scrim 对齐 `--scrim`。
- 清理：移除 7 个死图标导出、陈旧 `RunningPill` 注释、测试 `mode:'v3'` 遗留。

## 4.8.0（2026-08-22）

- 新增：结构化提供商错误链——`ProviderErrorCard` 含重试倒计时、生命周期作用域全局错误（MainShell）；子树中止——collect-before-send 生成门控、部分失败通知、中止所有权序列（重叠中止）、中止期间发送门控；跨终端 question 决议——`question.replied`/`rejected`（含 .v2）乐观移除；会话目录颜色系统（djb2 16 色调色板 `useDirectoryColor`）；ContextTab 目录+ID 复合缓存键。
- 优化：聊天区 1080 列宽、全宽顶栏色带、三级高度；工具卡统一外壳、50% 透明背景、懒展开内容；用户消息悬停显示回复/分叉按钮；会话行哈希色选中、忙碌 spinner 着色、紧凑 s/m/h/d 时间；子会话忙碌时保留 Agent 名；聊天水印哈希色 basename + 长度自适应字号；左栏单轨滚动、4 态折叠布局、强调分区标题；ActionsMenu 请求 epoch 失效、`closeResult` 重置 `invokePending`；会话菜单移除强制中止/删除项的省略号。
- 修复：`StatusSlot` 字符串 `lastError` 修复。
- 文档：DEPLOYMENT.md 安全符号链接重建步骤（rm 后 ln）；双入口统一消费 `dist/`——`/var/www/oc-webui` 改符号链接集，废弃 rsync 发布步。

## 4.7.1（2026-08-21）

- 新增：客户端实例标识 `X-Client-Id`——每个浏览器首次访问时生成并持久化 UUID，所有 /slimapi/ 请求（含 SSE 流）自动携带，服务端可区分不同浏览器的访问流量（观测性归因，非鉴权；清除站点数据后重置）。

## 4.7.0（2026-08-21）

- 新增：点击左上角 ocdroid 标识可打开 slimapi action 菜单；支持确认执行、查询结果展示及失败提示。
- 新增：用户消息支持创建分支与「待撤回」流程；下一次发送时原子撤回目标消息及后续内容。
- 新增：主会话可识别子任务忙碌状态，并支持从近期会话菜单递归强制中止会话树。
- 优化：工具与思考卡片统一为 500px 缩略宽度、展开后与消息区等宽；展开状态不再导致图标或箭头跳动。
- 优化：输入框支持手动临时扩展并在发送后恢复；Token 输入/输出/推理/缓存用量可分别查看。
- 优化：全局提示气泡移至顶部居中；缺失占位符统一为 `-`，上下文用量环与助手消息左侧线条更紧凑。

## 4.6.1（2026-08-20）

- 优化：助手消息正文不再折叠——无论多长默认完整渲染，移除「展开全文」按钮；用户消息保留缩略+手动展开。
- 优化：思考过程默认显示缩略内容，点击卡片自行展开全文；被省略的长思考经网络拉取展开，两套展开互不干扰。
- 统一各类工具卡片（思考/待办/执行/文件编辑等）宽度，未展开时标题自动截断，标题行末统一展开按钮，展开后完整显示并自动换行。
- 优化：Agent/Model 选择器与输入框间距加大。
- 优化：会话信息的上下文长度与 Token 总量自动使用 k/M 紧凑单位（保留 1 位小数），顶栏用量环同步；请求明细保留精确值。
- 优化：聊天区域宽度随窗口与边栏显隐自适应，左右统一边距，消除区域水平滚动条与边栏切换后的空白。

## 4.6.0（2026-08-20）

- 新增：输入框 `/` 命令自动补全——输入斜杠即弹出当前目录可用命令清单（来自服务端），前缀过滤、键盘 ↑↓ 选择、Enter 回填、Esc 关闭，与 Agent/Model 选择器单开互斥，兼容中文输入法组合态。

## 4.5.2（2026-08-20）

- 修复：近期会话列表的最近消息时间显示为「—」——服务端返回的数字时间戳未被正确解析，现恢复相对时间显示与按活跃度排序。
- 新增：输入框支持 `/command` 斜杠命令，直接发送至当前会话（参数以原始文本透传，选中 Agent 随命令一并发送）。

## 4.5.1（2026-08-20）

- 修复：查看子会话时重命名其父会话，顶栏面包屑父标题即时更新（不再需要切换会话刷新）。
- 优化：消息卡片限宽声明单源化，窄屏/宽屏表现保持一致。
- 清理：移除近期会话列表中未使用的冗余属性传递。

## 4.5.0（2026-08-20）

- 新增会话信息面板：右侧栏「上下文」页签更名为「会话信息」，集中展示会话名称、ID、Token 使用情况、模型及实时待办（Todo）状态。
- 支持快速复制会话 ID 与重命名近期会话：复制 ID 移至会话信息面板，原菜单位置改为重命名功能。
- 统一聊天卡片视觉：工具调用、思考过程、SubAgent 派发及后台任务通知采用一致布局、缩略形式与状态标识（成功/失败/运行中/待运行）。
- 优化消息流阅读体验：取消工具卡片自动合并，各次调用按真实执行顺序独立显示。
- 改进 SubAgent 导航：进入子会话后顶栏显示「父会话 / 子会话」标题，并在近期会话列表中准确标识当前位置（展开时高亮子条目，未展开时高亮父行三角）。
- 子会话活动可提升父会话排序：近期会话列表及相对时间更准确反映实际活跃度。
- 关联项目快捷操作升级：可直接在项目条目中新建会话，取消关联按钮移至项目名称右侧。
- 优化超宽屏与窄屏布局：桌面整体内容最大宽度限制为 1800px 居中，消息卡片限宽 720px。

## 4.4.1

参见 git 历史（`git log --oneline`）。

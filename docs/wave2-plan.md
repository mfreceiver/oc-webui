# Wave 2 修复方案：三栏界面增强（第二轮）v2 + SlimAPI V4 对齐

> 状态：Wave 2 已实施；本文保留实现决策，并追加 SlimAPI V4 协议输入要求。
> 前置：Wave 1 三栏重设计已上线（commit 3b98f95）。
> 运行时：当前正式环境仍处于 sidecar wire=3（3.1.0）。应用版本 major 必须与 SlimAPI wire major 相同；当前正式版本线为 `3.x.x`。在 SlimAPI V4 正式发版前，V4 代码只能存在于 `dev` 分支/开发环境，不得在生产或正式发布中启用；SlimAPI V4 发版后才允许前端与协议一起切换到 `4.x.x`。不依赖自定义请求头传递版本。

## 0. 决策记录（用户三轮问答 + 评审修正）

| # | 决策 | 选择 |
|---|------|------|
| D1 | 模型选择器语义 | 随 prompt 透传（ChatView 持有受控状态，`TextPromptInput.model={providerID,modelID}`，切会话/目录/目录 catalog 变化时清理失效选择；不调 `POST /session/{sid}/model`）【R9：状态在 ChatView 不在 Composer】 |
| D2 | 归档/删除递归 | 归档=**递归 GET /slimapi/children 取全子树**后逐个 PATCH；删除=单次 DELETE 根（上游级联）+失败逐个补删【R2：近期列表不含子会话，children 是必要数据源】 |
| D3 | 归档后可见性 | 默认 `archived=omit` 隐藏，无归档视图 |
| D4 | 文件 tab 形态 | 面包屑 + 单层列表（workdir 根起步） |
| D5 | markdown/流式 | 维持现状；剔除 step-start/step-finish 渲染 |
| D6 | 新建会话 | 封装 `POST /slimapi/session`；引入目录选中状态（见 §4）【R7】 |
| D7 | 连接状态 | 现有 ContextTab 诊断卡**全部字段**搬浮窗 + **新增手动重连按钮**（扩展 useControlSse 暴露 reconnect()；retry count SseState 未暴露则不加，不虚构字段）【R4】 |
| D8 | agent 过滤 | 显式 allowlist：`hidden!==true && (mode 为 null / 'primary' / 'all')`，其余 fail-closed 隐藏【R8】 |
| D9 | 上下文长度 | 客户端计算：**当前已加载窗口内**最后一条 `tokens.total>0` 的 assistant ÷ providers 模型 limit.context；窗口内找不到样本显示「—」（不从局部累计）【R-建议1】 |
| D10 | providers 响应 | 浏览器只需要公开 provider/model catalog；当前 sidecar 将配置型字段透传到响应是安全缺陷，V4 必须在服务端移除 `apiKey/key/env/headers/options/baseURL`，前端闭合投影仅作第二层防误用【R11】 |
| D11 | 版本管理 | 应用版本与 SlimAPI wire major 对齐：wire v3 使用 `3.x.x`，wire v4 使用 `4.x.x`；同一 canonical version 贯穿 package/build/display/release/Git tag。版本通过已有协议协商参数或 URL，不新增自定义请求头 |
| D12 | turn 时间 | turn started/finished/failed 与 startedAt/endedAt/durationMs 交由 SlimAPI V4 讨论并提供；前端保留本地计时作为旧协议 fallback，不把本地墙钟当审计数据 |
| D13 | V4 发布闸门 | 当前仍是 V3 正式阶段；V4 仅允许在 `dev` 分支验证，必须等待 SlimAPI V4 正式发版并完成能力协商/回归后，才可发布 OC-WebUI `4.x.x` |

需求 2（消息时间 + 用户消息 agent·模型）Wave 1 已实现，仅剔除 step 标签（§2.3）。

## 1. M1 左栏

### 1.1 栏目折叠（需求 6）
- `src/components/panes/LeftPane.vue`（**注意：实际目录是 panes/，不是 leftpane/**【R-建议9】）：两 section 头部 chevron 折叠按钮；状态持久化 `localStorage` 键 `oc-webui:leftpane-collapsed`。

### 1.2 会话行操作菜单（需求 3）
- `src/components/panes/SessionRow.vue` **重构交互结构**【R5】：现为单个 `<button>` 包整行（SessionRow.vue:55-77）——改为非交互 wrapper + 两个独立按钮（选择会话=主区域 button / 菜单=`⋯` button），处理 `@click.stop`、菜单关闭后焦点返回菜单按钮、键盘可达（Enter/Space 触发各自按钮）。
- 菜单 Teleport 到 body + anchor rect 定位 + viewport clamp；滚动/resize/抽屉关闭时自动关闭【R-建议4】。
- 复制会话 ID：clipboard 失败（非安全上下文/权限拒）显示失败 toast + textarea 选中 fallback【R-建议8】。
- 确认弹窗 `SessionConfirmDialog.vue`：复用 StopConfirmDialog 视觉但**补齐可访问性**——初始焦点、focus trap、关闭还焦【R-建议6】。文案含子会话影响数；删除按钮 danger 色。

### 1.3 归档/删除实现（D2）
- `src/api/endpoints.ts`【R1】：现有写抽象是 `modePost`（endpoints.ts:921-981，固定 POST）——新增**通用 method-aware `modeWrite(sid路径, method, body, directory, mode)`**，保留 legacyPath/v2 目录头/v3 目录 query/协商 wire 版本，不硬编码 v=3：
  ```ts
  archiveSession(sid, directory, mode, archived: number | null) // PATCH {"time":{"archived":ts|null}}
  deleteSession(sid, directory, mode)                            // DELETE
  ```
- `useSessionSubtree.ts`【R2】：从目标 sid 起 BFS 递归 `GET /slimapi/children`（若返回直接孩子则逐层下钻）收集全子树 id；**不以近期列表为数据源**（useRecentSessions.ts:240-259 只载根会话且截断）。
- 归档：子树逐个 PATCH（allSettled）→ 显式 `recent.refresh()`。
- 删除：snapshot 子树 → DELETE 根 → **显式 `recent.refresh()`**【R3：不依赖 SSE digest——digest 只进 5 秒节流且服务端不保证为 archive/delete 发帧】；**若当前选中会话 ∈ 被删子树 → 清空 selected**（MainShell.vue:365-375 选择逻辑），避免中栏停留在已删会话。
- 部分失败语义【R-建议7】：toast 显示「成功 N / 失败 M」；失败仍强制 refresh；仅当根会话确认成功才清理当前选择。

### 1.4 连接状态浮窗（D7）
- `src/components/panes/LeftPane.vue` 指示灯可点击 → Popover（Teleport + clamp，同 §1.2 规范）。
- 内容 = ContextTab 连接诊断卡**现有全部字段**（连接状态/heartbeat/最后错误/token stream/wire 版本，ContextTab.vue:152-209）+ 新增「重新连接」按钮：需扩展 `src/sse/connect.ts` useControlSse 暴露 reconnect()（复用内部退避循环的 stop/start）【R4：现状无 retry count，不虚构】。

### 1.5 Link 项目双入口（需求 1）
- `src/components/panes/LinkedProjectsSection.vue` 加号菜单：「找有会话的目录」（现 LinkProjectDialog 不变）+「浏览文件夹」（新 `FolderPickerDialog.vue`）。
- FolderPicker【R-建议5】：`GET /slimapi/file?path=&directory=`（endpoints.ts 新增 `listDir`）；**起步路径 = 已 linked 目录的父目录（无 linked 时 /home）**，不固定 /home——规避 allowlist 403 死局与目录名暴露；403 显示「该路径不允许访问」+ 提供手动路径输入；只显目录、隐藏 `.`、逐层下钻。
- 确认连接：`useProjectFavorites` **新增幂等 `addFavorite()`**【R6：现有只有 toggleFavorite，toggle 会反向取消】。
- attach/detach 是**纯本地能力**：attach 将目录写入 localStorage，detach 只从已关联项目列表隐藏/移除，不修改 SlimAPI 会话、不删除 workdir、不改变 session.directory；不新增后端 detach API。
- 已关联项目展开不另建会话数据源。优先消费 SlimAPI 正在新增的会话 status 清单；清单至少应能按 `directory` 给出未归档 primary 根会话及其状态。若 V4 status 清单尚未稳定，短期 fallback 使用现有 `useRecentSessions` 的共享分组，并明确“当前列表可能不完整”。

## 2. M2 中栏

### 2.1 agent 只显 primary（D8）
- `src/composables/useCatalogs.ts`：过滤**移入数据层**（现注释明确 hidden 在 view 层过滤，useCatalogs.ts:112-115）：`hidden!==true && mode∈{null,'primary','all'}` 显式 allowlist，fail-closed【R8】。ChatComposer 面板不再重复过滤。

### 2.2 模型选择器（D1）
- `endpoints.ts` 新增 `getProviders(directory, mode)`：GET `/slimapi/config/providers`；**闭合 DTO 投影**（构造新对象，非 as 透传）：仅 `{id,name,models:{id,name,limit.context}}`。V4 的公开 providers 响应本身不得包含 `apiKey/key/env/headers/options/baseURL`；当前 sidecar 返回这些配置字段属于服务端安全缺陷，不是前端需要消费的能力。禁止任何原始响应进 ApiError.fields/日志。
- `useModelCatalog.ts`：按需加载+重试，过滤空 models provider。
- **状态接线照 agent 现行模式**【R9】：ChatView 持有 `selectedModel` ref → props/emits 接 ChatComposer model chip；`send()` 构造 `TextPromptInput` 时带 `model`（ChatView.vue:440-460 扩参）；session/directory 切换或 provider catalog 里不存在该模型时重置 null。
- UI：model chip 与 agent chip 并列，弹出面板「默认（自动）」行+provider header+model 行（照 ocdroid ModelPickerSheet）。
- **键盘交互协议统一**【R-建议3】：agent/model 两 chip 共用——Escape 关闭还焦、↑↓ 导航、Enter/Space 选择、Tab 离开、外点关闭；补 `role/aria-controls/aria-haspopup/aria-selected`（现 agent 面板也缺，一并补）。

### 2.3 剔除 step 标签（D5）
- `src/chat/blocks.ts`：step-start/step-finish 加入不渲染分支（blocks.ts:300-324 tag 路径前拦截）。

## 3. M3 右栏

### 3.1 tab 顺序与 ContextTab 重构（D9）
- `RightPane.vue` tab 序 **[上下文] [文件] [Diff]**。
- ContextTab 砍成单卡「会话信息」：会话名/agent/模型/上下文长度。连接诊断卡删除（搬 §1.4）；linked 项目状态表删除。
- 上下文长度：保持当前轻量方案——**当前已加载消息窗口内**最后一条 `tokens.total>0` 的 assistant（MessageRow 投影补 `tokens/providerID` 显式窄类型）÷ useModelCatalog 中该 providerID/modelID 的 limit.context；查不到显示「—」。本轮不要求 SlimAPI 新增 `/context` 聚合端点，不做复杂累计/精确账本；UsageRing 保持现有展示。

### 3.2 FilesTab 目录浏览（D4）+ openFile 时序修复【R10】
- 重写 `src/components/panes/FilesTab.vue` 为浏览态：面包屑（workdir 根起步、段可点）、单层列表（目录在前按名排序、隐藏 `.`）、目录点击下钻（历史栈）、文件点击 → openFile → FilePreview（不动）。
- 现有 useSessionFiles 聚合 + 手动路径输入框**删除**（连同 useSessionFiles.test.ts 迁移）。
- **修复挂载时序缺口**（R10）：现 `openFile()` 先写 fileRequest 再切 tab，FilesTab 条件挂载且 watcher 无 `immediate`（FilesTab.vue:31-44）→ 请求可能不被消费。重写后 FilesTab `onMounted` 即检查并消费现存 fileRequest；支持直接预览不在当前目录列表中的路径。

## 4. M4 新建会话（D6）【R7】
- 现状：Router 仅 `/`（router/index.ts:7-15），会话选择是 MainShell 内部 `selected` ref；点击无会话的 linked project 仅 toast，**无「当前目录」状态**。
- 方案：MainShell 新增 `selectedProjectDirectory` ref（点击 linked 项目行时设置，含无会话目录）；近期会话区头部「+ 新会话」→ `createSession(selectedProjectDirectory ?? 当前目录)` → 成功后走**现有选择逻辑**（等价于点击该会话行）进入空聊天；失败 toast。
- `endpoints.ts` 新增 `createSession(directory, mode)`：POST `/slimapi/session`（body 以 ocdroid DraftSessionOrchestrator 实际形状为准，422 按响应调整）。

## 5. API 封装汇总（endpoints.ts；`modeWrite` 通用 helper 支撑 PATCH/DELETE【R1】）

| 函数 | 方法+路径 | 用途 |
|---|---|---|
| `listDir(path, directory)` | GET `/slimapi/file?path=&directory=` | 目录列举 |
| `getProviders(directory)` | GET `/slimapi/config/providers`（服务端公开 catalog + 前端闭合投影） | 模型目录+context limit |
| `archiveSession(sid, dir, ts\|null)` | PATCH `/slimapi/session/{sid}` | 归档/取消 |
| `deleteSession(sid, dir)` | DELETE `/slimapi/session/{sid}` | 删除（上游级联） |
| `createSession(dir)` | POST `/slimapi/session` | 新建会话 |
| `getChildren(sid, dir)` | GET `/slimapi/children` | 子树 BFS【R2】 |

不使用：复杂的 `GET /session/{sid}/context` 聚合（当前 usage 方案已可接受）、`POST /session/{sid}/model`（D1）。

**版本与请求头约束**：不得要求新增或依赖自定义请求头。V3/V4 版本通过现有版本协商和 URL/query 语义表达；应用版本仅作为统一构建、显示、发布和 Git tag 元数据，不新增 `X-Client-Version` 等前端专用头要求。

## 6. 测试与验证（评审后具体化【R-建议2】）

**须迁移的现有测试**：
- step 标签预期：src/chat/blocks.test.ts:108-116, 268-272
- subagent 可见预期：src/components/chat/ChatView.test.ts:1450-1467（改为隐藏）
- useCatalogs 保留 raw subagent/hidden 预期：src/composables/useCatalogs.test.ts:21-48, 115-127（改数据层过滤）
- ContextTab 心跳位置：src/views/MainShell.test.ts:467-485
- useSessionFiles 聚合删除：src/composables/useSessionFiles.test.ts 全量迁移

**新增**：modeWrite 双模 fetch mock（PATCH/DELETE/POST×目录头与 query 两形态）；getProviders 投影不含 key/env/options；useSessionSubtree（children 深层递归/空树/部分失败）；归档删除后 refresh+selected 清理（含「当前会话在子树内」场景）；SessionRow 双按钮结构+键盘；SessionConfirmDialog focus trap；FolderPicker（下钻/返回/403+手输/addFavorite 幂等）；FilesTab 面包屑/排序/openFile 挂载即消费（真 RightPane→FilesTab 联动，替换 ChatView.test.ts:1731-1748 的手工挂载断言）；模型 chip 键盘协议与 agent chip 一致；ChatView selectedModel 切会话/目录重置+发送透传；上下文用量窗口内计算+查不到「—」。

回归：974 现有全绿 + `pnpm build` 零错。手动冒烟（live sidecar）：归档→消失、删除→子树消失+当前会话清理、浏览文件夹→link→+新会话→发消息（带 model）、文件下钻+预览+markdown 链接直达预览、上下文 Ring 出数、连接浮窗重连按钮。

## 7. SlimAPI V4 输入清单（交给协议设计）

### 7.1 必须提供

1. **版本协商**：wire major、available versions、sidecar 版本、能力清单；不依赖自定义请求头。
2. **会话 status 清单**：按 `directory` 聚合未归档 primary 根会话，至少包含 `sessionID/title/directory/parentID/mode/archived/status/updatedAt`；支持分页或明确 partial 标记，供已关联项目展开和近期汇总使用。
3. **Turn 生命周期讨论接口**：`turn.started`、`turn.finished`、`turn.failed`，包含 `turnID/sessionID/startedAt/endedAt/durationMs/status/finishReason`。现有 `session_idle` 在 V4 中必须被正式定义，不能只靠前端特判。
4. **消息元数据契约**：`turnID`、`time.created`、`time.finished`、`agent`、`mode`、`providerID`、`modelID`、`tokens`。
5. **会话 mutations**：create、archive、delete、children；明确级联、幂等、部分失败和事件通知语义。
6. **公开 providers catalog**：只返回 provider/model 展示信息、context limit、capabilities、variants、status；不得返回任何密钥或运行配置。

### 7.2 可选增强

- server-side 完整 context usage（本轮不依赖）；
- 完整 session tree 一次返回；
- 批量 archive/delete；
- 文件目录分页与 VCS 状态；
- workdir association 管理（本产品当前不使用，attach/detach 仍为前端 localStorage）。

### 7.3 版本号发布规则

| SlimAPI wire major | OC-WebUI canonical version | Git tag 示例 |
|---|---|---|
| v3 | `3.x.x` | `v3.1.3` |
| v4 | `4.x.x` | `v4.0.0` |

同一 canonical version 必须同步更新 `package.json`、构建注入、页面显示、发布记录和 Git tag。wire minor/patch 变化不单独改变应用 major。

**当前阶段闸门**：

1. 正式分支/生产环境继续使用 SlimAPI V3 和 OC-WebUI `3.x.x`。
2. V4 协议适配只能进入 `dev` 分支或开发环境，不能通过 feature flag 在正式环境偷偷启用。
3. 只有当 SlimAPI V4 已正式发布、版本发现返回 V4、turn/status/providers 等约定能力通过回归后，才允许将默认协议和应用版本切换为 `4.x.x`。
4. V4 切换必须是一次成套发布：SlimAPI V4、OC-WebUI `4.x.x`、Git tag、部署记录和回滚版本同步更新。

## 8. 明确不做 / 后续任务

- 归档视图/恢复 UI；`POST /session/{sid}/model` 持久化；`/context` 端点切换（sidecar 实装后）。
- **SlimAPI V4 必须项**：服务端脱敏 providers 响应（`apiKey/key/env/headers/options/baseURL` 不发给浏览器）。当前 live 响应中存在这些字段，应视为需要修正的安全问题。
- 本产品 attach/detach 不进入 SlimAPI 全局状态管理，继续使用 localStorage。

## 9. 实施切分

1. API 层（modeWrite + 5 封装 + children）+ 单测
2. M2（agent allowlist/模型链路/step 剔除）+ M1.1 折叠
3. M3 右栏（ContextTab 重构/FilesTab 浏览+时序修复/诊断卡抽离）
4. M1.2/1.3/1.4/1.5 菜单+归档删除+浮窗+FolderPicker + M4 新建会话（写链路最后）

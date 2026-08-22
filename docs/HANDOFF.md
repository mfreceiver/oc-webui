# HANDOFF — oc-webui 交接（M0–M7 全部完成，M7 双评审 PASS）

> **历史快照（F-035 横幅，2026-08-21 加）**：本文冻结于 2026-08-17（HEAD 77a0aae）。此后组件/结构已大幅演进（M0–M7 之后的 v4 化、布局重构至 chat/panes 分层、useSessionList 退役等）——文中组件名、目录结构、测试数、版本协议（v3/双模）均为**当时事实**，勿据此理解现状。冷启动入口改为 README.md + docs/DEPLOYMENT.md + CHANGELOG.md + docs/v4-pending.md（v4 台账）。仅决策记录（§1 D1–D9 + docs/m4-plan.md D10–D12）与红线约束继续有效。
>
> 交接时间：2026-08-17（M0–M5 + M6 expand 适配 + M7 UI polish 完成）。交接自 oc-slimweb 方案讨论会话（E3 选型 + rev-sgpt 一审/二审已完成）。
> 新会话从本文件 + `docs/mvp-plan.md`（v1.5）+ `docs/m4-plan.md` + `docs/m7-plan.md`（v2）+ `docs/DEPLOYMENT.md` 即可冷启动，无需其它上下文。

## 0. 当前状态（一句话）

**M0–M7 全部完成（2026-08-17）：M0–M3 MVP + M4 布局重构 + M5 显示简化 + M6 slimapi 3.1.0 expand 适配 + M7 UI polish（方案 oracle+rev-sgpt 双审后实施：键位反转 Ctrl+Enter 发送/三态停止按钮两击确认+四处 reset/diffStats +N−M 语义色/Fold 三态粘性展开（auto-open/user-open/user-closed/unset+hasRunning 边沿+跟底集成）/失效卡契约化兜底（4xx not_found+cardIsAlive 竞态防护）/手动 toggle 锚点补偿（rect 视口差+双 rAF+代次 token））——Wave 1 三 lane rev-5/rev-1 双 PASS+Wave 2 rev-1 PASS+两轮测试卫生 MINOR 修复，828 tests / build 0 / HEAD 77a0aae 已推 vectory，线上已部署（index-CEegWgMS.js）。M4C（/file 右侧栏）延后待用户（D12）。**

## 1. 用户已拍板的决策（不得擅自更改）

| # | 决策 | 原话/语义 |
|---|---|---|
| D1 | 接入方案 = **E3：tailscale serve** | 「姑且先按e3讨论吧」→ 后续确认「改 §2 并送 rev-sgpt（推荐）」 |
| D2 | **通道加密、两侧 HTTP**：边界 = WireGuard + LE 真证书（tailnet），slimapi 侧纯 loopback HTTP，浏览器侧无 mTLS/无证书导入 | 「我计划只有通道部分是mtls，两侧都是http」 |
| D3 | **客户端零本地安装**（不起 Caddy/stunnel client 等常驻进程）——aria2-webui 式「托管 SPA 直连」已被论证死锁（CORS/preflight/自签证书三重锁），不再考虑 | 「是否有不需要本地安装其他应用的方案完成该任务」 |
| D4 | 命名全局统一 **oc-webui**：目录 `~/personal_projects/oc-webui`、`X-Client-Name: oc-webui`、文档、日志归因 | 「同意webui，请将方案资料创建在新的目录中，并确保全局统一该名称」 |
| D5 | tailnet HTTPS 证书供应不可用 → **停下再议，不自动降级 E2**（Caddy @ tailnet IP 仅作已讨论的降级位） | 「只讨论方案」+ 确认问答回复 |
| D6 | 评审通过前不动手（已满足：评审完成且条件已并入） | 「先禁止动手，要与我完全确认方案并通过rev-sgpt评审才行」 |
| D7 | 放弃旧 sidecar 回退分支（当前部署即 v2 最新；能力探测 404 → fail-closed 提示，不做 catch-all 回退） | rev-sgpt F1 条件的采纳处置，见 plan §6 步骤 2 |
| D8 | 技术栈 = **Vue 3 + TypeScript**（`create vite` vue-ts 模板）+ vue-router `createWebHashHistory()`；Markdown = markdown-it（`html:false`）+ DOMPurify | 2026-08-16 问答回复「确认 Vue 3（推荐）」 |
| D9 | **图片消息不做内联渲染**；`/file` 端点**先行屏蔽**（v1.4：M0 不配置 mount，缩为 5 mount，`/file/**` 落静态 handler 404，结构上无法到达 sidecar；后续文件浏览器启用时再追加 mount） | 「消息里的图片不显示」+ mount 处置问答回复「保留，后续会希望浏览文件」+「可以先行屏蔽file端点」（2026-08-16）｜**F-035 标注（2026-08-21）：仍生效**——无前缀 `/file` mount 仍屏蔽（404 预期）；文件浏览已改经 `/slimapi/file`（listDir，落在 /slimapi mount 内）实现（FilesTab），与 D9 屏蔽不冲突 |

## 2. 环境事实（已在 mar-ubuntu 核实，可直接采信）

- 本机 **mar-ubuntu 就是服务器**。tailscale **1.98.4**（tailscaled 活跃，`stunnel.target` 与之无关）；tailnet `taild4b3b5.ts.net`，本节点 FQDN `mar-ubuntu.taild4b3b5.ts.net`；`tailscale serve status` = **No serve config**（干净基线）。
- tailnet 设备：mar-hw（Windows，活跃）、mar-kpad（Android，在线）等多台——E3 的目标访问端。
- 端口现状：slimapi `:4097` 监听 `0.0.0.0`（**用户已接受的稳态**，勿改）；opencode `:4096` loopback；stunnel `:14096`/`:14097` 公网 mTLS 入口**保持不变、与本方案零冲突**（serve 不监听 0.0.0.0:443）。
- node v24.13.0 / npm 11.6.2 / pnpm 可用（`~/.nvm/versions/node/v24.13.0`）。服务器无 caddy（E2 才需要）。
- 契约权威：`/home/mar/personal_projects/oc-slimapi/docs/specs/v2-contract.md`（plan 中 §N 引用均指它）；接口映射 `.../INTERFACE_MAP.md`。
- opencode 上游源码（写路径 schema 对照）：`/home/mar/personal_projects/oc-slimapi/src-ref/opencode/current/packages/opencode/src/server/routes/instance/httpapi/groups/{session,question,permission}.ts`（2026-08-22 起 opencode-src 迁至 oc-slimapi `src-ref/`）。

## 3. 源码级已核实事实（不要重复调研）

**tailscale serve（tailscale/tailscale main，`ipn/ipnlocal/serve.go` + `cmd/tailscale/cli/serve_v2.go`，本机 1.98.4 CLI help 亦验证）：**
- mount 前缀被 `StripPrefix` 剥离，**但 proxy target 可带路径并拼接回去**：`--set-path=/slimapi http://127.0.0.1:4097/slimapi` → `/slimapi/foo` 到后端仍是 `/slimapi/foo`（前缀保留，这是多 mount 反代方案的成立基础；v1.4 起 5 mount）。
- 同一 host:443 多 mount 并存（`WebServerConfig.Handlers` map，最长前缀匹配），`/` 静态 + 其它前缀反代 OK。
- 自定义请求/响应头（`X-Slimapi-Version`/`X-Opencode-Directory`/`X-Client-*`/`X-Next-Cursor`/`Retry-After`/`Link`）原样透传；仅追加 `X-Forwarded-{Host,Proto,For}`。
- 标准 Go `ReverseProxy`，对 `text/event-stream` 立即 flush，无 Read/Write timeout，不碰 Accept-Encoding。
- 内建静态 handler **无 SPA fallback** → **hash 模式路由是硬约束**（vue-router `createWebHashHistory()`）；无 ETag/自定义 404。
- serve 仅 tailnet 内可达（WireGuard + tailnet ACL 门）；证书 Let's Encrypt 自动续期；HTTPS 供应需 admin console 开启（per-tailnet 一次，首次 serve 时 CLI 交互引导）。

**写路径（rev-sgpt 已对照 opencode-src 核实）：**
- `POST /session/{sid}/prompt_async`（发送）与 `POST /session/{sid}/abort`（中止）是**两个独立端点**（session.ts:253,329）。
- 命令执行是独立端点 `POST /session/{sid}/command`，payload 为 `CommandPayload` ≠ `PromptPayload`——**MVP command 选择器降级为文本预填**，不执行该端点（M3 再议）。
- q/p 应答真实形状：`POST /question/{id}/reply`、`POST /question/{id}/reject`、`POST /permission/{id}/reply`（**无 PUT**）；`/question`、`/permission` mount 覆盖。

**版本门闩（已查 oc-slimapi 源码）：** `versioning.py:13` 只认 `X-Slimapi-Version` 头，无标准头替代、无 query 兜底（design-v2.md:228 明示「本版本不实现」）；同源反代下自定义头零成本，无需绕过。

**sidecar catalog 缓存（已查 oc-slimapi 源码，2026-08-16；二审 F5 措辞收紧；F-043 措辞澄清 2026-08-21）：** `/slimapi/agent`、`/slimapi/command` 在 **sidecar 侧**有 **300s TTL body 缓存**（`src/oc_slimapi/catalog_cache.py`；env `OC_SLIMAPI_CATALOG_CACHE_TTL_SECONDS` 可调，默认 300；single-flight 刷新；缓存接受 **`<400` 状态码、大小预算内且 JSON 为 list** 的响应体——正常上游契约下即 200）。**该 TTL 完全属 sidecar 行为——前端（oc-webui）经核验无任何 catalog TTL/定时失效代码（2026-08-21 F-043 grep 核验零命中），前端目录数据的失效只由目录切换/digest 驱动。**浏览器侧 ETag/304 的指纹（`src/oc_slimapi/etag.py` `representation_version`）只含 slimapi 投影版本 + 自身配置，**不含上游 app 版本/启动信息**——即 sidecar **无上游重启感知**：上游 opencode 重启且 agent/command 目录变化后，经 sidecar 缓存，webui 最长看到 **约 5 分钟陈旧窗口**（该窗口由 sidecar TTL 决定，前端无法缩短）。sessions/messages **无此 TTL 缓存**，但存在并发 single-flight 合并 + 约 1s 完成结果 grace（`leased_singleflight.py`）。属已知行为，UI 无需处理。

## 4. M0 执行记录（已完成 2026-08-16，复审 PASS）

1. ✅ 脚手架：vue-ts 模板 + vue-router@4（`createWebHashHistory()`）+ vitest（+happy-dom/@vue/test-utils 组件测试）；`pnpm build` 99.67KB JS / **38.77KB gz**（预算 300KB，F8 闭环）。
2. ✅ 五条 `tailscale serve --bg --set-path=...`（`/`→dist、`/slimapi` `/session` `/question` `/permission`→127.0.0.1:4097；`/file` 未配置，D9/v1.4）。
3. ✅ §2.4 核对：`status --json` 恰好 5 mount 逐项一致；`/` index 命中；`/file/`→404 屏蔽生效；**除第 4 项外全部完成**——`sudo systemctl restart tailscaled` 持久性复核因 sudo 需交互密码**待用户手动执行**（执行后重跑 `status --json` 应仍恰好 5 mount）。
4. ✅ 连通验收：`/slimapi/health` 无版本头→400 `{"code":"version_required","accepted":[2,2]}`（服务端 fail-closed 实证）；带头→200 完整契约（蛇形字段+features 7 旗标）；SSE `/slimapi/events` 经 mount 实收 `server.connected`/`server.heartbeat`（10s）/`session.digest` 帧（R3 闭环）；LE 证书供应正常（首次 serve 成功即证，R7 闭环）。
5. ✅ 代码落地（commit c174ee1 + 9d4d36e，已推 vectory origin/main）：`src/api/`（client+health+46 tests：常量头/保留头保护/平坦错误体/Retry-After 三源回退/withRetry/checkVersionGate 运行时校验 fail-closed/probeEndpoints）、`src/sse/`（parse 21 tests + connect 6 tests：WHATWG 流式解析器/EOF 丢未终结帧/Last-Event-ID/帧后退避重置/scope dispose abort）、HomeView 启动状态机（checking→gate-failed|probing→probe-failed|ready，SSE 仅 ready 挂载，6 tests）、HealthPanel 纯展示化。**79 tests / vue-tsc 0 错**。

## 4a. M1 执行记录（已完成 2026-08-16，第 11 轮终审 PASS）

1. ✅ **R9 dev 回路实证**（M1 前置）：vite proxy（/slimapi /session /question /permission → tailnet origin，无 /file）——带版本头 200 / 无头 400 version_required / SSE 帧离散到达无缓冲 / X-Next-Cursor 头回传，全绿。
2. ✅ **serve 持久性**：tailscaled 重启后 `status --json` 仍恰好 5 mount——§2.4 全闭环。
3. ✅ **v3-first 双模 API 层**（mvp-plan v1.5 §6.2）：`detectApiMode()`（GET /slimapi/versions；200+available 含 3→v3 / 200 不含→v2 / 404→v2 / 400 version_required→v2 / 其余 fail-closed；current∈available 不变量；成功缓存+并发共享单 probe）；`getHealth(mode)`/`probeEndpoints(mode)`（v3=`?v=3` 零版本头）；envelope 元素级校验（session/directory/message skeleton + getMessageFull 同规，`{items:[null]}` 类 reject malformed_response）；v3 envelope rev4 冻结形态（messages={items,nextCursor}、sessions={items,complete}、status 裸 Record）。
4. ✅ **侧栏**：DirectorySwitcher（null=sidecar 默认目录）/SessionList（搜索+相对时间+busy/retry 徽标）/Sidebar（truncated 提示）；`useSessionList`（search 去抖 300ms、load/refreshStatuses 自增 seq 防竞态、**加载代次 ready/pendingDigests/pendingResync 缓冲重放**——目录切换/搜索重载窗口 digest 不丢、watermark R5 成员判定先于推进）。
5. ✅ **消息主视图**：`useMessages`（骨架首页 limit 50 / before 游标向前翻页 / placeholder 展开 getMessageFull 原位替换 + expanded/expanding/expandErrors 三态 / **resyncRecovery 权威冷启动 reconciler**——anchor+pageCap 有界 drain+expanded 重验证；**统一代次-闸门所有权** bumpSeq 原子归还；**digest/resync 因果分立 gen 追踪** pendingRefreshGen/pendingResyncGen，吸收旧 resync 不丢新 digest；恢复在途展开守卫；慢刷新反饥饿合并补偿）+ MessageView（空会话恢复出口/常显强制重试/authorityBusy 禁用）。
6. ✅ HomeView 启动链步骤 0 detectApiMode（mode-failed 相位零下游请求）+ ReadyShell（SSE digest 双投递：侧栏 onDigest + MessageView onDigest；selected 会话 directory 传递）+ SseStatus 收窄为状态条（单 SSE 连接）。
7. ✅ **302 tests / vue-tsc 0 / build 47.18KB gz**（预算 300KB）。HEAD b57c3ba。
- **评审链**：rev-gpt 分 lane（A/B 各 1 轮 FAIL→修复）→ rev-sgpt stage 11 轮（每轮挖出真实并发缺陷：resync 非权威恢复→directory fail-closed→代次污染→闸门泄漏→展开竞争→刷新饥饿→接管阻塞→时间吸收窗语义错误→digest 因果混并——最终轮全 NOTE，**终验 PASS**）。
- **遗留（非阻塞，M2+ 待办）**：detectApiMode 模块级缓存——会话中途 sidecar 升级需整页重载切换（mode-failed→recheck 重探可用）；catalog 300s TTL 陈旧窗口（**sidecar 侧**缓存所致、上游重启感知缺失——前端无 TTL 代码，见 §3.1 F-043 澄清）。



## 4b. M2 执行记录（已完成 2026-08-17，终审 PASS）

1. ✅ **R1 压缩实测门 PASS**（M2 前置）：playwright-core+系统 Chrome headless，先 page.goto(ORIGIN) 同源化（about:blank 空源 fetch 会被 CORS 拦）；真实 sid 连 `/slimapi/sessions/{sid}/stream`，`content-encoding: gzip` 下 fetch ReadableStream 离散到达（server.connected 7ms/首 heartbeat 15120ms，无整体缓冲）。脚本 `/tmp/opencode/r1/r1-test.mjs`。
2. ✅ **写路径 API 层**（`src/api/endpoints.ts`）：sendPrompt/abortSession/questionReply/questionReject/permissionReply 五端点；v2 头（`X-Opencode-Directory` 必带——q/p per-Location 路由）/v3 `?v=3&directory=` 双模（v3 写路径带 /slimapi 前缀+permissionReply 含 sid）；PermissionReplyValue='once'|'always'|'reject' 封闭枚举；2xx/4xx 逐字透传+5xx→503 upstream_unavailable；modePost 空 directory fail-closed。
3. ✅ **markdown 安全渲染**（`src/markdown/renderer.ts`，R8/R10）：四层防线——L1 markdown-it html:false；L2 禁 image 规则（三形态）+image renderer 兜底；L3 validateLink scheme 白名单（decode+剥控制字符+dot-segment/编码反斜杠规范化+根钳制——`/docs/../file/x`、`/%2e%2e/file/x`、`/docs%5C../file/x` 全拒）+/file 前缀拒；L4 DOMPurify FORBID_TAGS/FORBID_ATTR+外链 target=_blank rel=noopener noreferrer。happy-dom nodeName getter 垫片（真浏览器探针不装，生产零影响）。**Chrome 点击级验证：/file 5 变体+dot-segment 变体零幸存锚点零请求**。
4. ✅ **token 流**：`useTokenStream`（runToken generation fencing/迟到帧 sessionID 校验/visibility 受控停开/Last-Event-ID 续传/seenParts·doneParts 终态簿记/truncated part 禁用+orphan 丢弃）+ MessageView 流式渲染（liveParts partID 首达序聚合/snapshot 重置/delta 追加）。
5. ✅ **q/p 待办卡片**：`usePendingCards`（IMMEDIATE 帧六类直递+聚合端点冷启动+partial envelope 语义+authoritativeDirectories 全量/部分替换+errors 暴露）+ QuestionCard（multiple/option/custom 自由文本）/PermissionCard（once/always/reject）+ HomeView 六类帧分发+pendingActions 双层门闩+晚到失败残留清理。
6. ✅ **session_idle 权威交接证据门闩**（评审链 F2/F10-F18 修复结晶）：唯一 clearLive 交接路径=liveInList+liveDone+idle 后 fresh read 完成+`freshIds.has(liveMessageID)`（freshIds 仅来自本次原始响应 items，合并保留旧对象不计入）；refreshImmediate 结构化返回+recovering/pending-resync 跳过+结算后补偿（loadInitial/recovery 全覆盖）；idleReadGen 代次所有权+5s 退避补发（旧请求晚到不绕过）+四象限 timer 清理；refreshImmediate 首次成功页初始化 pagesLoaded（resync 深页预算完整）。
7. ✅ **591 tests / vue-tsc 0 / build 113.45KB gz**（预算 300KB）。HEAD 757596b。
- **评审链**：rev-gpt 分 lane（W/R/Q/T1 各 1-2 轮 FAIL→修复）→ rev-sgpt stage 9 轮（F1 onFrame 直递→F2 session_idle 终态→F10-F18 交接证据链——恢复作废/expanded 陈旧覆盖/漏补发/代次所有权/退避绕过逐层挖出修复）→ 终审 **PASS**。
- **遗留（非阻塞）**：detectApiMode 模块级缓存（M1 遗留同）；真实 sidecar 端到端运行时竞态待真实环境覆盖（单元测试+Chrome 点击级验证已尽）。

## 4c. M3 执行记录（已完成 2026-08-17，终审 PASS）

1. ✅ **agent/command 选择器**：`useCatalogs`（惰性+代次 seq+持久 started+跨目录数据所有权——B 在途期 A 数据不可见不可操作，仅同目录 refresh 失败保留旧数据）+ `AgentCommandPicker`（agent 下拉「默认（不指定）」+mode/native 徽标；command 过滤列表）+ MessageView 接线（selectedAgent 随 sessionId/directory 重置+发送守卫 catalog 未落地不传 agent；**command 仅文本预填 `/{name}`**——§9 红线：MVP 不启用执行端点）。**契约**：skeleton 投影 AGENT_SKELETON_KEYS/COMMAND_SKELETON_KEYS（250KB→10.7KB/292KB→7.25KB），300s TTL 服务端缓存；v3 envelope 不覆盖 catalog（裸数组）。
2. ✅ **merged 首屏省流**：useMessages `serverMerge` 参数（health features.serverMerge 探测→HomeView→MessageView 透传）；全部 getMessages 调用点带 `mode:'merged'`；仅 loadInitial 失败回退一次 skeleton（复用同代次，作废语义不变），后续乐观恢复 merged；生产画像 2×~110KB。
3. ✅ **errorCopy 中文文案映射**（src/api/errorCopy.ts）+ 视图层接线（HomeView 启动/动作、MessageView send/abort）+重连 UX（控制面断连横幅+token 流中断提示，connected/流恢复自动消失）。
4. ✅ **shiki 代码高亮**（M3 后置项）：fine-grained 双主题（github-light/dark）+6 语言（ts/js/json/bash/markdown/python）+createJavaScriptRegexEngine（免 wasm）+惰性单例+未知语言安全降级；**style 白名单 fail-closed**（isSafeShikiStyle：--shiki-*/color/background-color/font-weight/font-style/text-decoration(underline|line-through)+值域限定+>512 拒；双主题下 text-decoration 以 CSS 变量形态输出——值域补 underline/line-through 是终审 N1 修复点）。
5. ✅ **生产流量验收（F9，docs/m3-acceptance.md）**：三轮 playwright 真实路径；业务请求 51/51 client 标识齐全（另 3 条 versions 按契约裸发不计分母）；0 非法路径；0 /file；0 command 执行；写路径仅 1× prompt_async 204；总下行 274.3KB。
- **评审链**：rev-gpt 分 lane（Wave1/2/3 各 lane FAIL→修复）→ rev-sgpt stage（F4 catalog 跨目录所有权 MAJOR+F9 验收 MAJOR+F2/F6 MINOR 修复）→ 终审 N1/N2 修订（193228d）→ **PASS，M0–M3 全部放行**。
- **遗留（非阻塞）**：composable 内部错误串（catalogsError/initialError 等）仍是英文原文透传——errorCopy 只接视图层自有 catch 点，全量中文化需 composable 侧改造（后续迭代）；SseState 未暴露 retryMs（重连横幅无秒数提示）。

## 4d. M4 执行记录（已完成 2026-08-17，终审 PASS）

1. ✅ **M4A 侧栏 project 组织**（决策 D10/D11，m00847 用户拍板）：`useProjectFavorites`（localStorage `oc-webui:project-favorites` MRU/normalize 键 `trim().replace(/^\/+|\/+$/g,'')` 去重/上限 30/损坏容错）+`useRecentSessions`（收藏→并行 getSessions(directory,limit 20)→过滤 archived→合并 time.updated desc→前 10；digest/resync 5s trailing；代次 seq+dirsSignature 收藏换代清空）+`utils/time`（formatRelativeTime 递增粒度）+`utils/path`（dirBasename+disambiguateByParent 重名父路径消歧）+Sidebar 两区（近期任务+projects 收藏树：排序三态「最近活动⇄名称正/倒序」/折叠 chevron/展开记忆模块 Map/轻量会话缓存）+DirectorySwitcher 行式菜单（内嵌星标）+HomeView 接线（useSessionList 并发内核零改动；lightRefreshSignal/lightResyncSignal props 透传）。**跨目录状态徽标**：每目录并行 getSessionStatus（键 `directory\0sid`）。
2. ✅ **M4A 轻量会话缓存三表所有权模型**（评审链 N1–N10 打磨结晶，Sidebar.vue）：**请求代次** `moduleLightSeq`（写入权——结算 seq≠mySeq 不写；卸载/切走 bump 作废在途）；**缓存代次** `moduleCacheSeq`（读取权——ensureIfStale 判 `cacheSeq===当前 seq`，旧代缓存强制重验不永久滞留；删缓存点同步清理）；**实例 pending** `lightPendingRefresh`（刷新义务——digest/resync 置位，finally 唯一消费出口：目标在→force 补拉领新代次；目标失→经 `seq===mySeq` 所有权门控删缓存保失效事实）。所有跨实例交错（ReadyShell 重建/目录切换/折叠/取消收藏）收敛于同一对闸门，无旁路。
3. ✅ **M4B 消息卡片折叠**（ocdroid 三层架构移植）：`chat/blocks.ts` 纯函数 grouper（Conversation/ToolRun/Fold 连续 tool≥2；硬缝 text/reasoning；placeholder 前缀识别先于分类——无 type 占位 part 保留 /full 展开入口；无 id part 用平铺 idx 键+messageId:null 不产 Fold 防 prepend 漂移；foldKey=`messageId|首part id` 稳定 ID）+分类表（read/glob/grep→READS，write/edit/patch→EDITS，bash→SHELL，reasoning→THINKING，todowrite→CONTROL，task 独立不折叠，question 隐藏不打断）+`ToolFoldBar`（类别 icon+计数）/`ToolCardShell`（统一外壳）/`PartCards`（分类摘要：文件名/±行数/$cmd 首行/摘要）+MessageView **仅 template 渲染段接线**（script 零改动；rows computed 预计算 markdown 防重复渲染）。**live 流不受影响**（liveParts 走既有直渲，折叠只作用已完成消息）。
4. ✅ **验收**：787 tests / build 0 / gzip 232.48KB（预算 300KB）。
- **评审链**：rev-gpt 分 lane（M4A 4 MAJOR+2 MINOR / M4B BLOCKER+MAJOR+MINOR→修复 0f0ec16）→ rev-sgpt stage **10 轮迭代**（F1-F3 project 树动态语义→N1-N6 刷新义务/代次/fixture 判别/原型键→N7 失效事实→N8 删缓存所有权→N9 缓存代次→N10 测试判别力）→ **终审 PASS**。修复链提交：58817ff→0f0ec16→d506193→a55311a→d36e720→579c0df→56e5fc1→df71b97。
- **遗留（非阻塞）**：~~M4C（/file 右侧栏）延后待用户（D12，三前置见 m4-plan §6）~~ **F-035 标注（2026-08-21）：已实施**——文件浏览现为 RightPane FilesTab（经 `/slimapi/file` listDir，落在 /slimapi mount 内；D9 的无前缀 `/file` 屏蔽不受影响）；测试注释代次数值笔误（rev NOTE，不影响断言）。
- **用户指令**：后续开发 lane 用 fixer-ds（m00908）。

## 4e. M5 执行记录（已完成 2026-08-17，双 lane 终审 PASS）

1. ✅ **移除 command 清单**（用户 m00979 #1，Lane A）：useCatalogs 删 getCommands/CommandEntry/narrowCommand/commands（load 仅 getAgents，代次/目录守卫保留）；AgentCommandPicker 改 agent-only（组件名保留+头注释）；MessageView 删 `/{name}` 预填/模板绑定；**getCommands 端点在 api 层保留**（仅 UI 层零引用）。
2. ✅ **会话区限高内滚**（#2，Lane B）：app-shell 化——`.home--ready`（仅 ready 相位）100dvh+overflow:hidden；左栏自滚；中栏 `.message-view__scroll`（flex:1/min-height:0/overflow-y:auto）内滚，header/输入区钉住；非 ready 相位（gate/probe 检查页）恢复文档流 body 滚动；**自动跟底**：atBottom（距底<80px 锁定）+watch([rows.length, liveText]) 锁底时 nextTick 滚底——**guard 复查**（回调内再验 atBottom，用户异步间隙上滚解锁则放弃）；「回到底部」悬浮按钮（解锁+有消息时）；切会话重置底；前插锚定依赖原生 overflow-anchor；**移动端 <60rem 二态**（home--selected 选中聊天全屏/back 回侧栏，`.home--ready.home--selected .workspace{display:none}`）。
3. ✅ **lazy load**（#3，Lane B）：INITIAL_LIMIT=20（仅 loadInitial 首屏；PAGE_LIMIT=50 供 loadMore/resyncRecovery drain——页预算语义不变）+`.message-view__item` content-visibility:auto+contain-intrinsic-size:auto 320px（屏外跳渲染，DOM 保留）。
4. ✅ **验收**：790 tests / build 0；线上已部署（index-ChH0UQjp.js）。
- **评审链**：rev-2 评 Lane A **PASS**（移除彻底性/语义保留/并行零误伤均核实）；rev-1 评 Lane B FAIL（F1 跟底 nextTick 竞态/F2 非 ready 相位被 100dvh 裁剪/F3 测试未锁竞态）→ fix-3 修 F1/F2（guard 复查+app-shell 约束改 `.home--ready` 前缀化仅 ready 生效）+编排者修 F3（二分测试→终判再 FAIL：nextTick(cb) 时序假设不成立→**确定性窗口方案**：vi.mock('vue') hold 模式冻结 guard 于受控 deferred，窗口内注入解锁再释放；**回归区分力构造性实证**：临时删 guard→测试红（expected 1500 to be 600）→恢复→全绿）→ rev-1 终判 **PASS**。
- **提交链**：d1793fd（两 lane 产物）→e8c7bd5（F1/F2 修复）→aa5a33b（NOTE-1 选择器前缀）→2cf2fe9（F3 确定性测试）。
- **测试基建沉淀**：nextTickControl hold-mock 模式（受控 deferred 冻结异步回调，构造确定性竞态窗口）；WeakMap 每元素几何 stub+prototype getter/setter 组合。

## 4f. M6 执行记录（已完成 2026-08-17，三轮终审 PASS）

1. ✅ **背景**：slimapi 3.1.0 上线投影缩减（text/reasoning>2048B、tool state input/metadata/output、file url/source、step 快照、info.summary.diffs→null+expandRefs）——oc-webui 历史长消息正文空显。session_notify 从 ses_ff4c5da97ffe1eRp9PcQ0wKtsc 通知，已回执。
2. ✅ **API 层**（Lane A，fixer）：protocol.ts 增 ExpandCategory 12 类/ExpandRef{category,messageID,partID?,href}/ExpandFragmentDataMap[C]/capabilities.expand；endpoints.ts 增 `getExpand<C>(sid,category,mid,partId?,{directory?,mode?})`——v3 `?v=3&directory=`、v2 抛 unsupported_version、envelope/category/ID/data 形态 fail-closed。**源码核实**：href 自拼路径与 skeleton.py:163-175 一致；12 类与 traffic.py:50-64 逐字一致；metadata 剥 diagnostics、compaction 剥 expandRefs；另发现 503 transform_busy/upstream_unavailable；fragmentMaxBytes 运行时配置默认 8MiB。
3. ✅ **UI 层**（Lane B，fixer+三轮修复）：blocks.ts 识别 `text:null+part_text ref`→omitted Conversation（无 ref 维持 fail-closed Tag；缺 partID 的 part_* ref 拒绝——slimapi 恒带 truthy part_id）；ExpandCard 五态机（Idle 流式 skeleton 不可点/Idle 可展开/Loading/Failed retry/Exhausted 413 终态/Expanded）+ref 快照代次校验（迟到 resolve/reject 均弃）+watch ref 变化作废；PartCards 在 Fold 内渲染 ExpandCard（事件接父级缓存链路）；MessageView 全入口接 tokenStreaming+缓存（**src/chat/expandCache.ts 纯函数**：expandEnvelopeMatches 三字段校验/FIFO 50/已有 key 触达重写不误淘汰）+全 10 类回填映射（对象/数组值；part_url/source/snapshot 留映射+规格注释——file/step 当前 tag 渲染无内容语义，待渲染升级直接可用）。
4. ✅ **验收**：815 tests / build 0；**ocdroid ChatMessageOmittedContent.kt 五态蓝本**（P0 学习点 #1/#2 直接对接）。
- **评审链**：rev-2（API）**PASS** 一轮过（3 NOTE：capabilities 前置门控未用/compaction opaque 有意/测试矩阵未满——均非阻塞）；rev-1（UI）三轮——初 FAIL（F1 BLOCKER text:null+ref 被 blocks 降级 Tag 不可达+F2 Fold 无入口+F3 流式未接线+F4 在途无代次）→ 修复 5d39992 → 复审 FAIL（MAJOR 缓存回填只认字符串字段/对象类白存+MINOR 测试缺口）→ 二轮修复 0a754e7（全 10 类映射+运行级 Fold 复用集成测试+partID fail-closed）→ 终判 FAIL 仅剩测试判别力（迟到 reject 伪竞态/envelope 无测/FIFO 无容量测）+规格边界确认（url/source/snapshot）→ 三轮 7883299（expandCache 纯函数抽出+受控 deferred 竞态测试+FIFO 容量两测+规格注释）→ **三判 PASS**。
- **提交链**：744fd9b（M6 主体）→5d39992（一轮修复）→0a754e7（二轮）→7883299（三轮）。
- **唤醒丢失处置模式（本里程碑两次生效）**：rev 完成但 task_result 丢失/Board stale→向原会话 task_id 传参发「重述结论」请求即得；**重述请求本身也必须传 task_id**（漏传=新建无上下文会话，M6 期间踩过一次）。

## 4g. M7 执行记录（已完成 2026-08-17，双评审 PASS）

1. ✅ **方案治理**（用户 m01163 指令）：草案 v1（ocdroid P1+P2 学习清单）→ oracle（ora-1）+ rev-sgpt（rev-6）并行审阅 → v2 定稿（docs/m7-plan.md）：双审砍 2.2（无收益复杂度）、1.5 砍半（仅契约化兜底）、1.4 修两漏洞（隐式展开丢失→三态粘性；跟底不感知→展开签名 watch）、1.2 补四处 reset、2.1 收窄 rect 视口差+双 rAF。
2. ✅ **Wave 1 三 lane 并行**（提交 4267eb0，825 tests）：①键位反转（Ctrl/Meta+Enter 发送，裸 Enter 换行，isComposing 保留）；②三态按钮（idle/stop/aborting 映射现有 ref+两击确认 warn 浅底 3s 回退+四处 reset+abortError 跳过确认）；③diffStats 语义色（ToolCardShell meta slot+`+N`→--ok/`−M`→--fail）；④Fold 三态粘性展开（模块 Map {auto-open,user-open,user-closed,unset}+hasRunning 边沿+粘性不自动收起+展开签名 watch 锁底滚底）；⑤失效卡契约化兜底（HomeView isMissingCardError：ApiError 4xx+not_found 语义+cardIsAlive 竞态防护→移除+PendingCards 行内提示「一条待办已失效」）。
3. ✅ **Wave 2**（提交 42f94b3，828 tests）：手动 toggle 锚点补偿——FoldBar wrapper 行 getBoundingClientRect().top 视口差+nextTick 双 rAF+代次 token（连续 toggle 只应用最新）+锁底跳过+切会话/卸载清理；自动展开不补偿（跟底集成负责）。
4. ✅ **验收**：828 tests / build 0；线上部署 index-CEegWgMS.js（HEAD 77a0aae）。
- **评审链**：Wave 1 rev-5 评 Lane A+C **PASS**（2 NOTE 测试卫生：fake timers 恢复+5xx ApiError 边界用例——已修并入 Wave 2 提交）/rev-1 评 Lane B **PASS**（2 NOTE：buildRenderBlocks 模块级副作用备注+Fold key 生命周期——设计备注不阻塞）；Wave 2 rev-1 **PASS**（2 MINOR 测试区分力：切会话代次失效真验证+顶层 resetFoldExpansionForTests——已修提交 77a0aae，期间编排者修正一次断言假设：切会话后同构数据不触发初始滚底，判别点=迟到回调不写 1050）。
- **提交链**：54347e5（方案 v2）→4267eb0（Wave 1 三 lane）→42f94b3（Wave 2+测试卫生）→77a0aae（Wave 2 MINOR 修复）。

## 5. 风险与红线（摘要，全表 plan §7 R1–R10）

- **R7 证书供应**是 E3 唯一环境不确定项（停下再议，D5）；R3 SSE 缓冲源码级风险低但 M0 必实测；R9 vite dev proxy 行为 M1 实证（勿拿生产结论覆盖 dev 回路）；**R1 无客户端降级**（`Accept-Encoding` 是 fetch forbidden header，M2 强制实测门，失败停下再议）；R8 Markdown 安全（markdown-it `html:false` + **禁用 image 规则** + DOMPurify `FORBID_TAGS:['img','picture','source']` 终检 / `validateLink` http/https 白名单 / 外链 `noopener noreferrer`）；R10 = markdown 图片绕过 D9（渲染层双保险 + `/file` mount 屏蔽纵深防御）。
- **§6.1 资源目录绑定硬不变量**（F3）：session/q/p 操作永远取资源自身 `directory`（envelope item / SSE payload 携带），**不得**读 UI 当前选中目录——切目录误路由写入是评审抓出的最大正确性风险。
- 流量验收（plan §9）：合法 passthrough = `prompt_async`/`abort`/q/p 应答；command 与 `/file` MVP 均不应出现（`/file` 无 mount 先行屏蔽——access log 出现 `/file` 记录即配置异常或 UI 失守，都须排查，D9/v1.4）。

## 6. 余留待确认（已全部闭环，2026-08-16）

1. ~~技术栈~~ → **Vue 3**（D8）。
2. ~~M3 图片内联~~ → **不做**；`/file` 端点先行屏蔽（无 mount，后续文件浏览器启用时再追加，D9/v1.4）。
3. ~~旧草案目录 `~/personal_projects/oc-slimweb/` 处置~~ → **已删除**（`rm -rf` 并复查不存在；关联旧会话 ses_ff99b546fffeL8dBKT5MPOP0F4 经 opencode API `DELETE /session/:id` 删除并复查 404）。

## 7. 评审与本文档关系

- rev-sgpt **一审**（v1.0/v1.1）PASS_WITH_CONDITIONS：4 条件 + 2 minor + NOTES 已全部并入 `docs/mvp-plan.md`（§11 有逐条映射）。
- rev-sgpt **二审**（v1.2，session ses_ff7f1f5f0ffeJfAayOyGAcayE1）PASS_WITH_CONDITIONS：2 MAJOR（F1 markdown 图片绕过 D9→R10；F2 `Accept-Encoding` fetch 禁改头→R1 重写为实测门）+ 5 MINOR（F3 脚手架步骤→§8.1；F4 URL 白名单/测试矩阵→R8；F5 catalog 缓存措辞→§3.1；F6 `HashRouter` 术语清理；F7 SSE 解析器规格→R2/§5）+ 1 NOTE（F8 bundle 预算实测）——已全部并入 v1.3。
- **M0 执行评审**（2026-08-16，同 session）：rev-gpt 分 lane 评审（Lane A 初判 FAIL：门闩未真 fail-closed/保留头可覆盖/withRetry 未实现/非结构化丢 Retry-After → fix 后闭环；Lane B PASS_WITH_CONDITIONS：Last-Event-ID/EOF 语义/BOM → fix 后闭环）；rev-sgpt stage 评审初判 FAIL（F1 BLOCKER 门闩未进控制流/F2 flush 派发未终结帧/F3 connect 无测试/F4 sudo 待用户）→ 修复后**复审 PASS**（残留：F4 待用户、F5 假流 abort 保真度记入 M1 测试待办）。
- **v1.4**（2026-08-16，用户指示，非评审轮）：`/file` 端点先行屏蔽（6→5 mount）。本 handoff 是执行侧摘要，冲突时以 mvp-plan.md 为准。
- **v1.5 + M1 执行评审**（2026-08-16，同 session）：v3-first 双模设计并入（slimapi v3 契约 rev4，`docs/specs/v3-contract.md`）。rev-gpt 分 lane 评审（Lane A/B 各 1 轮 FAIL→修复：versions 严格校验/envelope 显式字段/status entry 校验/SSE 帧消费竞态/watermark 接入/乐观 busy 清理）；rev-sgpt stage 评审 **11 轮迭代**——每轮挖出真实并发缺陷并修复（F1 消息主视图缺失/F2 双模孤岛 → resync 非权威恢复 → directory fail-closed → 代次污染/闸门泄漏 → 展开竞争死态/刷新饥饿 → resync 接管阻塞 → 时间吸收窗语义错误 → digest 因果混并），最终轮全 NOTE **终审 PASS**（302 tests / vue-tsc 0 / 47.18KB gz，HEAD b57c3ba）。
- **M2 执行评审**（2026-08-17，同 session）：写路径契约按 slimapi v3 rev11 正式版源码修正 4 处（v3 写路径 /slimapi 前缀/permissionReply 含 sid/v2 q/p 应答必带 directory 头/PermissionReplyValue 枚举）。rev-gpt 分 lane 评审（W/R/Q/T1 各 1-2 轮 FAIL→修复：envelope 元素校验/image 规则三形态/编码混淆矩阵/generation fencing/迟到帧校验/visibility 停开/partial envelope 语义/custom 自由文本）；rev-sgpt stage **9 轮迭代**（F1 onFrame 直递 → F2 session_idle 终态 → F10 恢复作废/F11 expanded 陈旧覆盖/F12 loadInitial 漏补发/F13 freshIds 证据 → F14 idle 代次/F15 深页预算 → F16 漏补发 → F17 timer 清理 → F18 退避绕过），最终 **终审 PASS**（591 tests / vue-tsc 0 / 113.45KB gz，HEAD 757596b）。F7 dot-segment 由编排者修复+Chrome 点击级验证。
- **M3 执行评审**（2026-08-17，同 session）：rev-gpt 分 lane（Wave1 API/UI、Wave2 merged+errorCopy、Wave3 shiki 各 1 轮）→ rev-sgpt stage FAIL 4 条（F4 catalog 跨目录所有权 MAJOR/F9 流量验收 MAJOR/F2 style 注释+白名单/F6 文案虚假承诺）→ 修复（fix-3 跨目录数据所有权+编排者 isSafeShikiStyle 白名单+文案）→ 终审 FAIL N1/N2（白名单漏 text-decoration 变量值域/验收文档口径不可复现）→ 修订（193228d：值域补 underline|line-through+真实 Shiki 变量形态回归测试+验收窗口 02:31–02:35+versions 裸发分母例外+plan §8/§9 口径同步）→ **终审 PASS，M0–M3 全部放行**（659 tests / build 226.36KB gz，HEAD 193228d）。
- **M4 执行评审**（2026-08-17，rev-sgpt 同 session + rev-gpt 新会话 rev-1/rev-2）：rev-gpt 分 lane（M4A 4 MAJOR+2 MINOR：收藏换代残留/trailing timer/跨目录徽标/部分失败静默/身份键 normalize/archived 过滤；M4B BLOCKER placeholder 丢失展开入口/无 id part 键漂移/死代码）→ 修复 0f0ec16（772 tests）→ rev-sgpt stage **10 轮迭代**（F1-F3 project 树动态语义：切走不加载/缓存无新鲜度/排序不更新 → N1-N6 刷新义务+代次所有权+fixture 判别力+原型键 → N7 目标失删除保失效 → N8 删缓存所有权门控 → N9 缓存代次 cacheSeq → N10 测试判别力）→ **终审 PASS，M4 收官**（787 tests / build 0 / gzip 232.48KB，HEAD df71b97）。修复链：58817ff→0f0ec16→d506193→a55311a→d36e720→579c0df→56e5fc1→df71b97；fixer-ds 自 N1 轮接任修复（用户 m00908 指令）。
- **M5 执行评审**（2026-08-17，rev-1/rev-2 同 M4 会话复用）：rev-2 评 Lane A（command 移除）**PASS** 一轮过（移除彻底性/agent 语义保留/与 Lane B 并行零误伤均核实）；rev-1 评 Lane B（限高内滚+lazy load）FAIL 3 条（F1 跟底 nextTick 竞态 MAJOR/F2 非 ready 相位被 app-shell 100dvh 裁剪 MAJOR/F3 竞态测试无回归区分力 MINOR）→ fix-3 修 F1/F2（guard 复查+`.home--ready` 前缀化约束仅 ready 相位生效）→ 编排者修 F3 两轮（二分测试→终判指出 nextTick(cb) 时序假设不成立→**hold-mock 确定性窗口**：vi.mock('vue') 冻结 guard 于受控 deferred，窗口内注入解锁再释放；回归区分力构造性实证：临时删 guard→红（expected 1500 to be 600）→恢复→全绿）→ rev-1 终判 **PASS，M5 收官**（790 tests / build 0，链 d1793fd→e8c7bd5→aa5a33b→2cf2fe9，线上已部署）。
- **M6 执行评审**（2026-08-17，rev-1/rev-2 同会话复用，实现 lane 换 fixer——用户 m01090 指令）：slimapi 3.1.0 expand 适配双 lane。rev-2 评 API 层 **PASS** 一轮过（契约逐项比对：12 类与 traffic.py 逐字一致/ExpandRef 形态/href 自拼与 skeleton.py 一致/各 payload 字段一致/错误映射正确；3 NOTE 均非阻塞）。rev-1 评 UI 层**三轮**：初 FAIL（F1 BLOCKER `text:null+part_text ref` 被 blocks 降级 TagBlock 不可达+F2 Fold 内 omitted 无展开入口+F3 流式锁定未接线+F4 在途请求无 ref 代次校验）→ 修复 5d39992 → 复审 FAIL（MAJOR 缓存回填 responseText 只认字符串字段——input/metadata/attachments 对象类白存+MINOR 集成/FIFO 测试缺口+NOTE partID 语义待核）→ 二轮 0a754e7（全 10 类回填映射+Fold 运行级复用集成测试+partID fail-closed 经 slimapi 源码核实恒带）→ 终判 FAIL 仅剩测试判别力（迟到 reject 伪竞态/envelope 无测/FIFO 无容量测）+新 MAJOR 判定为规格边界（part_url/source/snapshot 当前 tag 渲染无内容语义）→ 三轮 7883299（**expandCache 纯函数抽出**：envelope 三字段校验/FIFO 容量/触达重写全可单测+受控 deferred 真竞态测试+规格边界注释）→ **三判 PASS，M6 收官**（815 tests / build 0，链 744fd9b→5d39992→0a754e7→7883299）。**运维事件**：两次评审报告唤醒丢失（Board stale），均以「原会话+task_id 重述请求」恢复；期间一次重述请求漏传 task_id 误建新会话（返回「结论不存在」后正确重发）。
- **M7 执行评审**（2026-08-17，方案治理+实现双评审）：**方案层**——草案 v1 送 oracle（ora-1/ses_ff13c826bffee0PzdsYmOQqXHR）+ rev-sgpt（rev-6/ses_ff13c67c7ffem2cvvtcT63SfI3）并行审阅：oracle 挖出 1.4 两逻辑漏洞（隐式展开丢失+跟底不感知）+2.2 砍除建议+1.2 状态机 reset 漏洞；rev-6 挖出 1.4 公式不可兑现（需真三态）+1.5 无时间来源+2.1 offsetTop 双重补偿风险+美学建议（warn 浅底非实心红/不整卡红/--vp-* 收敛）→ v2 定稿（54347e5）。**实现层**——Wave 1 三 lane（fix-3 输入区/fix-2 卡片渲染复用/fix-4 失效卡）：rev-5 评 Lane A+C **PASS**（2 NOTE 测试卫生已修）+rev-1 评 Lane B **PASS**（2 NOTE 设计备注：buildRenderBlocks 模块级副作用+Fold key 生命周期，不阻塞）；Wave 2 rev-1 **PASS**（2 MINOR 测试区分力已修 77a0aae——切会话代次失效改为「在途补偿 drain 必丢」真验证，编排者修正一次断言假设后通过）。**M7 收官 828 tests / build 0**。

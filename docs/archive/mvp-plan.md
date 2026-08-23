# oc-webui MVP 方案（v1.5：v3-first 双模接入）

> **[ARCHIVED @ 2026-08-23]** 已执行完毕，历史细节见 git log。原路径 docs/mvp-plan.md。
> 浏览器 Web 前端，作为 oc-slimapi 的第三个消费者（ocdroid / 匿名直连方之外）。
> 契约权威：v2 = `../../oc-slimapi/docs/specs/v2-contract.md`；v3 = `../../oc-slimapi/docs/specs/v3-contract.md`（DRAFT，35d017c）。
> 本方案只做规划，不改 oc-slimapi 任何代码。
> **v1 变更**（相对 v0 草案）：接入架构从「本地 Caddy + stunnel client（方案 A）」改为 **E3：tailscale serve**；项目名全局统一 `oc-webui`。
> **v1.1 变更**：并入 rev-sgpt 一审条件（评审记录见 §11）——能力门闩升级（§6）、abort/写路径修正 + command 选择器降级语义（§3.1）、资源目录绑定不变量（§6.1）、M0 serve 配置精确核对（§2.4）、dev 回路验收（R9）、Markdown 安全（R8）。
> **v1.2 变更**（2026-08-16）：§10 待确认项全部闭环——技术栈定 **Vue 3 + TypeScript + vue-router hash 模式**（D8，Markdown 改 markdown-it + DOMPurify）；图片消息内联**否决**、`/file` mount 保留备用（D9）；旧草案目录 oc-slimweb 已删除。新增 sidecar catalog TTL 缓存已知行为说明（§3.1）。
> **v1.3 变更**（2026-08-16）：并入 rev-sgpt 二审条件（§11）——F1→R10（markdown 图片规则禁用，堵 D9 绕过）；F2→R1 重写（`Accept-Encoding` 为 fetch forbidden header，删客户端降级路径，改强制实测门）；F3→§8.1（M0 脚手架精确命令）；F4→R8（URL 白名单/外链 rel/DOMPurify 终检/测试矩阵）；F5→§3.1（catalog 缓存边界措辞收紧）；F6→全文清除 React 术语 `HashRouter`；F7→R2+§5（SSE 解析器规格化）；F8→§5/§8（bundle 预算以实测复核）。
> **v1.4 变更**（2026-08-16）：D9 执行细化——**`/file` 端点先行屏蔽**（用户指示「可以先行屏蔽file端点」）：M0 **不配置**该 mount，缩为 **5 mount**；`/file` 请求落到 `/` 静态 handler → 404，**结构上无法到达 sidecar**。§2.1/§2.3/§2.4/§2.6/§3.2/§8/§9/R10 同步更新；后续文件浏览器启用时追加同款 mount 并同步 §9 合法集合。
> **v1.5 变更**（2026-08-16）：用户指示「直接按 v3 版本完成初版接入」。接入策略 = **v3-first 双模客户端**（新 §6.2）：启动探 `GET /slimapi/versions` 发现端点；服务端 v3 可用（`available` 含 3）→ 全部读路径走 v3 语义（`?v=3` + envelope + `?directory=`，零自定义头）；不可用 → **自动回退 v2 语义**（现有头方案，`server.api_version` 临时自检），服务端 v3 上线后零改动切换。SSE 帧形/错误体/gzip/ETag 两版相同（v3 契约 §5-§7 [稳定]），现有 SSE 解析器与错误映射零改动。v3 草案字段名全部隔离到常量层（契约 §2-§3 [草案] 可能微调）。

## 1. 定位与前提

- **单用户**：信任模型与 ocdroid 相同——边界由网络层承担（E3 下为 tailnet 成员资格 + tailnet ACL），slimapi 应用层无鉴权（§0）。
- **省流是硬目标**：所有读路径走 `/slimapi/**` thin 路由 + SSE；原生 opencode web 流量模型（全量 JSON、逐事件推送）不进互联网。
- **接入已定：E3（tailscale serve）**——零本地安装、零证书导入、零新增常驻进程、slimapi 零改动（见 §2）。
- **与 oc-slimapi 关系**：并列独立项目（同 ocdroid 模式），MVP 阶段 slimapi **零改动**。
- **命名**：全局统一 `oc-webui`——目录（`~/personal_projects/oc-webui`）、`X-Client-Name`、access log 流量归因、文档标题，均用此名。

## 2. 接入架构（已定：E3 — tailscale serve）

### 2.1 链路

```
浏览器（任一 tailnet 设备，如 mar-hw / mar-kpad）
  │ HTTPS，Let's Encrypt 真证书（mar-ubuntu.taild4b3b5.ts.net）
  │ 边界 = tailnet 成员资格 + tailnet ACL（WireGuard）；无需导入任何 CA/客户端证书
  ▼
mar-ubuntu  tailscale serve :443（由既有 tailscaled 进程承载，零新增常驻进程）
  ├─ /           → dist/ 静态 SPA（oc-webui 构建产物）
  ├─ /slimapi    → http://127.0.0.1:4097/slimapi     （thin 读 + /slimapi/events 控制面 SSE + token stream）
  ├─ /session    → http://127.0.0.1:4097/session     （catch-all 写：prompt_async / abort）
  ├─ /question   → http://127.0.0.1:4097/question    （catch-all 写：pending question 应答）
  └─ /permission → http://127.0.0.1:4097/permission  （catch-all 写：pending permission 应答）
  （/file：**v1.4 起先行屏蔽——不配置 mount**；`/file/**` 落到 `/` 静态 handler → 404，
   结构上无法到达 sidecar。后续文件浏览器启用时追加：
   /file → http://127.0.0.1:4097/file）
                    │ plain HTTP, loopback
                    ▼
                 oc-slimapi :4097 ──loopback──▶ opencode :4096
```

同源（`https://mar-ubuntu.taild4b3b5.ts.net`）下 SPA 与 API 无 CORS；slimapi 无需加 CORS 中间件。

> catalog 兜底说明：`/slimapi/command`、`/slimapi/agent` thin 路由在当前 sidecar（v2）已存在，无需为 catch-all `GET /command` / `GET /agent` 另加 mount；若未来需要新增 catch-all 前缀，追加同款 mount 即可。

### 2.2 serve mount 语义（源码级核实，tailscale 1.98.4）

| 特性 | 结论 | 依据 |
|---|---|---|
| 路径前缀 | mount 前缀**总是被剥离**（`http.StripPrefix`），但 proxy target 可带路径并被拼接回去：`--set-path=/slimapi http://127.0.0.1:4097/slimapi` → 请求 `/slimapi/foo` 到后端仍为 `/slimapi/foo`（**前缀保留**） | `ipn/ipnlocal/serve.go` `serveWebHandler` + `ExpandProxyTargetValue` |
| 多 mount 共存 | 同一 host:443 多个 mount 并存，最长前缀匹配；`/` 静态兜底 | `WebServerConfig.Handlers map[mountPoint]` + `getServeHandler` |
| 自定义头透传 | `X-Slimapi-Version` / `X-Opencode-Directory` / `X-Client-*` 请求头与 `X-Next-Cursor` / `Retry-After` / `Link` 响应头**原样透传**；仅追加 `X-Forwarded-{Host,Proto,For}`（无害） | `addProxyForwardedHeaders` |
| SSE | 标准 Go `httputil.ReverseProxy`，对 `text/event-stream` 立即 flush；无 Read/Write timeout；不干预 `Accept-Encoding` | transport 配置无自定义 FlushInterval（Go stdlib 对 SSE 内建即时 flush） |
| 静态 handler | **无 SPA fallback**（未知路径 404）、无自定义 404、无 ETag | `serveFileOrDirectory`（`http.FileServer`） |
| 暴露面 | serve 仅 tailnet 内可达（WireGuard 门 + tailnet ACL）；不监听 0.0.0.0:443，与既有 stunnel 14096/14097 零冲突；证书 ACME 自动续期 | CLI help + `enableFeatureInteractive` |

静态无 SPA fallback → 前端**必须用 hash 模式路由**（vue-router `createWebHashHistory()`，`#/route`，刷新/直达均命中 `index.html`）。

### 2.3 M0 配置命令（服务器一次性执行，`--bg` 持久化）

```bash
tailscale serve --bg --set-path=/           ~/personal_projects/oc-webui/dist
tailscale serve --bg --set-path=/slimapi    http://127.0.0.1:4097/slimapi
tailscale serve --bg --set-path=/session    http://127.0.0.1:4097/session
tailscale serve --bg --set-path=/question   http://127.0.0.1:4097/question
tailscale serve --bg --set-path=/permission http://127.0.0.1:4097/permission
```

> v1.4：`/file` mount **不配置**（先行屏蔽，5 mount）。后续文件浏览器启用时追加：
> `tailscale serve --bg --set-path=/file http://127.0.0.1:4097/file`，并同步 §9 合法 passthrough 集合。

前置条件：
- MagicDNS 已启用（已确认：tailnet `taild4b3b5.ts.net`，节点名 `mar-ubuntu.taild4b3b5.ts.net`）。
- **HTTPS 证书供应**需在 admin console 开启（per-tailnet 一次）；首次 `serve` 时 CLI 会交互引导。**若不可用/不可开 → 停下来与用户再议**（按用户指示，不自动降级到 E2）。
- `pnpm build` 已产出 `dist/index.html`（当前 dist/ 尚不存在；静态 mount 指向缺失目录时 serve 行为未定义，构建先行）。

### 2.4 M0 serve 配置精确核对（F4）

五条 `--set-path` 是**持久、增量、非事务**的配置写入——重复执行不会清理既有其它 mount，中途失败会留半配置。M0 验收必须：

1. 配置前 `tailscale serve status --json` 记录基线（当前已确认为 `No serve config`，干净起点）。
2. 五条命令执行后，再次 `status --json` 核对 host:443 **恰好**含预期 5 个 mount（`/`、`/slimapi`、`/session`、`/question`、`/permission`），target 与路径逐项一致，无多余项。
3. 任一步失败 → `tailscale serve reset` 回到干净态重跑（reset 前确认无他人共享该节点的 serve 配置；当前节点单用户独占，成立）。
4. `sudo systemctl restart tailscaled` 后 `status --json` 复核配置仍在（`--bg` 持久性验证）。
5. 静态产物可读性：`curl -s https://mar-ubuntu.taild4b3b5.ts.net/ | grep -c index`（serve 进程以 tailscaled 权限跑，确认对 `~/personal_projects/oc-webui/dist` 有读权限）。
6. `/file` 屏蔽验证（v1.4）：`curl -s -o /dev/null -w '%{http_code}' https://mar-ubuntu.taild4b3b5.ts.net/file/` 期望 **404**（落到静态 handler，未配置 mount）。

### 2.5 备选方案对比（为何选 E3）

| 方案 | 说明 | 代价 / 死因 |
|---|---|---|
| **E3. tailscale serve（选定）** | 服务器既有 tailscaled 承载静态+反代；浏览器零导入 | 仅 tailnet 设备可访问（单用户可接受）；静态无 SPA fallback（hash 路由解） |
| A. 本地 Caddy + stunnel client（v0 原方案） | PC 侧两个常驻进程做同源反代 + mTLS 隧道 | 用户否决：不想本地装应用 |
| B. 公网托管 SPA 直连 14097 | aria2-webui 模式 | 三重死锁：slimapi 无 CORS 头（响应读不到）+ JSON POST 必触发 preflight（405）+ fetch 无法过自签 CA/客户端证书；需改 slimapi 且有 ambient credential 借道风险 |
| C. slimapi 挂 StaticFiles | 链路最短 | 需改 slimapi（破零改动前提）；sidecar 职责膨胀；前端发版耦合 |
| E2. 服务器 Caddy @ tailnet IP | `http://100.67.118.33:8080`，WireGuard 加密 | 服务器新增 caddy 常驻；E3 的降级位（仅在 E3 不可用且用户同意时启用） |
| E. 公网 mTLS + 浏览器证书导入 | 非 tailnet 设备可用 | 要导入 CA + PKCS#12 客户端证书进浏览器/系统；证书运维烦；ambient credential 借道风险 |

用户已确认的关键语义：「只有通道部分加密（WireGuard + LE 证书 TLS），两侧都是 HTTP」——与 ocdroid 的「mTLS 通道 + 两侧明文」同构，边界从公网 stunnel 收敛为 tailnet。

### 2.6 开发模式

- `vite dev`（任意 tailnet 设备本机跑）：`server.proxy` 将 `/slimapi`、`/session`、`/question`、`/permission` 转发到 `https://mar-ubuntu.taild4b3b5.ts.net`（LE 证书天然受信，无需任何 agent 证书配置；SSE 代理需 `configure` 关闭缓冲，vite 默认即流式；`/file` 不配 proxy——与生产屏蔽姿态一致，v1.4）。
- 生产回路验证：`pnpm build` 后由 serve 静态 mount 直接服务 `dist/`。

### 2.7 边界说明

- **暴露面**：serve :443 仅 tailnet 成员可达（tailnet ACL 管控）——与现状 ACL 允许节点可打 `:4097`/`:14097` 同信任级，单用户可接受；不新增任何公网端口。
- slimapi `:4097` 维持既有稳态（`0.0.0.0` 明文 + 网络边界阻断，用户已接受）；serve 走 `127.0.0.1:4097`，不改变该姿态。
- 浏览器侧零证书导入；serve 不要求客户端证书，无 ambient mTLS 借道问题。
- serve 配置经 `tailscale serve reset` / 逐 mount `off` 可完全回收，不留系统残留。

## 3. MVP 功能范围

### 3.1 In scope

| 能力 | 契约依据 |
|---|---|
| 启动自检：health + 版本门闩 fail-closed | §1 / §8 |
| 项目/目录切换器 | `GET /slimapi/directories`（envelope + `discoveryComplete`） |
| 会话列表（search / `roots=true` / `X-Complete` 提示"可能截断"） | §2 `/slimapi/sessions` |
| 会话视图：骨架消息列表 + 向旧分页（`X-Next-Cursor`→`?before` drain）+ `thin_placeholder` 点击 `/full/{mid}` 展开（**message-level 整体替换 parts**） | §5 |
| 首屏可选 `mode=merged`（`features.serverMerge` 探测，失败回退 skeleton） | §5 |
| 控制面 SSE：`session.digest` 驱动刷新；watermark = `(updatedAt, messageID)` 二元组字典序 + 幂等回退；`lastError` 三态；`server.connected`/`resync`/心跳 → 复用冷启动 | §3 / §5 |
| q/p 卡片：冷启动补拉 `GET /slimapi/questions` / `GET /slimapi/permissions`（envelope replace-all / partial 语义）+ SSE 6 帧直推（legacy + v2 namespaced 两种形式都要处理）；应答走 catch-all | §2 / §3 / §4 |
| 发消息：catch-all `POST /session/{sid}/prompt_async`（+ `X-Opencode-Directory`）；**中止为独立端点 `POST /session/{sid}/abort`**（rev-sgpt 已核实 `opencode-src/current/packages/opencode/src/server/routes/instance/httpapi/groups/session.ts:253,329`）；**command 选择器 MVP 降级为文本预填**（`/slimapi/command` catalog 仅用于填充输入框，不执行独立端点 `POST /session/{sid}/command`——该端点 payload 为 `CommandPayload` 非 `PromptPayload`，留 M3 再议） | §2 写路径（B2）；schema 对照 opencode 源码 `groups/session.ts` |
| token stream（opt-in）：当前打开会话前台 **1 条**；snapshot/delta/`done:true` marker（无 text）/`truncated`/`resync` 语义；切换会话/切后台即断开 | §3.x / §6.x |
| agent / command 选择器 | `GET /slimapi/agent` / `GET /slimapi/command` skeleton（注：sidecar 对这两个 catalog 有 TTL body 缓存，默认 300s——`catalog_cache.py`，env `OC_SLIMAPI_CATALOG_CACHE_TTL_SECONDS` 可调，single-flight 刷新；缓存接受 `<400` 状态码、大小预算内且 JSON 为 list 的响应体（正常上游契约下即 200）；sidecar **无上游重启感知**——ETag 指纹只含 slimapi 投影版本+自身配置，上游 opencode 重启/目录变化后最长约 5 分钟陈旧窗口，属已知行为，UI 无需处理；sessions/messages 无此 TTL 缓存，仅并发 single-flight 合并 + 约 1s 完成结果 grace） |
| 全部请求带 `X-Client-Name: oc-webui` + `X-Client-Version`（access log 流量归因，加性；唯一例外：`/slimapi/versions` 探测按 §6.2 裸发——版本协商前无头可带，验收分母按业务请求计） | §7 客户端标识头 |

### 3.2 Out of scope（MVP 明确不做）

- PTY/终端（WS 全局 501 + shell deny-list，本来就是关的）
- 完整 diff/patch 渲染（MVP 仅文本摘要渲染 patch part）
- 图片消息内联**已否决（D9）**——不做内联渲染，含 markdown 图片语法（`![x](...)`）一律不渲染为 `<img>`（R10）；`/file` 端点**先行屏蔽**（v1.4：M0 不配置 mount，serve 层 404；后续文件浏览器启用时再追加）
- 多用户、PWA/离线、移动端适配

## 4. 页面清单（3 屏）

1. **侧栏**：目录切换器（directories）+ 会话列表（search、busy/idle 徽标来自 digest）+ q/p pending 徽标。
2. **会话主视图**：消息流（升序、底部锚定、向上滚加载更旧）+ 输入框（agent/command 选择、发送、abort）。
3. **卡片层（overlay）**：question / permission 卡片（含 options/always-always 档位映射到上游 legacy 应答端点）。

## 5. 技术栈（D8：Vue 3，2026-08-16 定）

- **Vite + Vue 3 + TypeScript**（`pnpm create vite` vue-ts 官方模板，精确步骤见 §8.1；SSE/流式 fetch 无障碍；无需 SSR/Nuxt）
- 状态：组合式 API（`ref`/`reactive` + composables，MVP 不引入状态库）；路由：**vue-router `createWebHashHistory()`**（serve 静态无 SPA fallback，硬约束）
- Markdown：markdown-it（`html: false` **+ 禁用 `image` 规则**，D9/R10）+ DOMPurify（`FORBID_TAGS: ['img','picture','source']`）终检；链接仅 http/https（`validateLink` 白名单）；外链 `target="_blank"` + `rel="noopener noreferrer"`（R8；代码高亮 shiki 后置到 M3）
- 样式：手写 CSS（MVP 极简；后续可视需要走 designer 打磨）
- **SSE 一律 `fetch` + `ReadableStream` 自写解析器**，规格（R2）：流式 `TextDecoder`（`{stream:true}`）+ 跨 chunk 行缓冲；按 SSE 规范逐行解析，兼容 LF/CRLF（并兼容 lone CR）；`data:` 多行以 `\n` 拼接；`:` 开头注释行忽略；帧界 = 空行——`EventSource` 无法带 `X-Slimapi-Version` 头，两条 SSE（控制面 + token stream）共用该 util；测试必须覆盖「UTF-8 多字节字符被 chunk 边界切开」与「`\n\n` 分隔符被 chunk 边界切开」两种情形
- API client：薄封装——常量头 `X-Slimapi-Version: 2`、directory 头集中管理、§7 错误码 → 用户可见文案映射（`version_required`/`version_incompatible` → fail-closed 引导；`transform_busy`/`sse_token_subscriber_limit` → 带 Retry-After 的自动重试）
- 单 bundle 目标 < 300 KB gz（M0 首次 `pnpm build` 后以实测 gzip 体积复核并记录，F8）

## 6. 冷启动 / 数据流（对照 §4 / §8）

```
0. GET /slimapi/versions             # v3 发现端点（裸 GET，无门禁；v1.5）
   ├─ 200 + available 含 3 → v3 模式（§6.2：?v=3 + envelope + ?directory=，零自定义头）
   ├─ 404 thin_route_not_found → v2 兼容模式（服务端 v3 批次1未上线，当前生产态）
   └─ 网络错误/5xx → 启动失败（fail-closed，同 v2 门闩语义）
1. GET /slimapi/health              # 版本 fail-closed（v2 模式需带头 X-Slimapi-Version: 2；v3 模式 ?v=3）；读 features.{tokenStream,serverMerge,permissionEvents,...}
2. 能力门闩（F1）：features 旗标之外，对无旗标的加性端点逐一探测——
   GET /slimapi/directories / GET /slimapi/questions / GET /slimapi/permissions
   / GET /slimapi/command / GET /slimapi/agent
   任一 404 thin_route_not_found → fail-closed 提示"sidecar 版本过旧"（放弃旧 sidecar 回退，
   当前部署即 v2 最新，回退分支不实现；探测在启动自检一次完成，不逐请求）
3. GET /slimapi/directories         # 目录切换器
4. GET /slimapi/sessions?roots=true # 当前目录
5. GET /slimapi/messages/{sid}      # 打开的会话（骨架 or merged），cursor drain
6. GET /slimapi/questions           # pending 补拉（envelope 语义）
   GET /slimapi/permissions
7. SSE /slimapi/events              # 常驻 1 条；digest → watermark → refetch /messages/{sid}
   （前台会话再加 1 条 /slimapi/sessions/{sid}/stream，切走即断）
resync / server.connected / 进程重启 → 复用 0-6（幂等）
```

### 6.1 资源目录绑定不变量（F3，跨组件硬不变量）

**资源操作永远使用资源自身的 directory，不得在执行时隐式读取"当前 UI 选中的目录"**：

- session 操作（prompt_async / abort / messages）：取该 session 的 `directory` 字段。**token stream 例外（rev11 定稿）**：`GET /slimapi/sessions/{sid}/stream` 是全局订阅端点，**不携带 directory**（sidecar `token_stream.py:53-56`：query/头双现即 400 `directory_not_allowed`，否则 NO-OP）。
- q/p 卡片应答（`POST /question/{id}/reply|reject`、`POST /permission/{id}/reply`）：取卡片条目（envelope item 或 SSE 帧 payload）携带的 `directory` 字段。
- 切换目录不改变既有资源的绑定；在途请求捕获发起时的 directory。
- 契约依据：§2 questions/permissions envelope 的 item 级 `directory` 字段、§3 digest 与六种 q/p SSE 帧均携带来源目录。

### 6.2 v3-first 双模接入（v1.5；契约定稿 rev11 = oc-slimapi 9b09274，**sidecar 2.0.0 已上线**）

**目标**：oc-webui 按 v3 语义实现（用户指示）。**2026-08-16 生产已切 sidecar 2.0.0**（实测 `GET /slimapi/versions` → `{"current":3,"available":[2,3],"capabilities":{...},"sidecarVersion":"2.0.0"}`，versions 端点豁免版本门禁）——v3 已是生产行为主路径；v2 兜底保留（可编程降级面，未来 sidecar 3.0.0 删 v2 时纯 v3 客户端零影响）。

**模式判定**（启动一次，缓存于 client 层）：

```
GET /slimapi/versions（裸 GET，无任何头/参数——契约 §2：否则鸡生蛋）
├─ 200 且 available 含 3 → v3 模式
├─ 404（thin_route_not_found 或 FastAPI 默认）→ v2 模式
├─ 400 version_required → v2 模式（当前生产实测：v1.6.0 版本门禁中间件先于路由拒绝
│   未带头请求——versions 未上线 + 门禁拦截的双重表现，等价于"无 v3"）
└─ 其余（网络错/5xx/200 畸形体）→ 启动失败（fail-closed）
```

**两模式差异面（全部收敛到 client 层，上层调用方无感知）**：

| 维度 | v3 模式 | v2 模式（现状） |
|---|---|---|
| 版本标识 | `?v=3` query（每个请求） | `X-Slimapi-Version: 2` 头 |
| directory | `?directory=` query（契约 §4 [稳定]） | `X-Opencode-Directory` 头 |
| 分页/完成度 | v3 envelope **[冻结 rev3/rev4]**：`messages={items,nextCursor}`（无 complete，推导 `complete=nextCursor===null`）；`sessions={items,complete}`（无 nextCursor）；`sessions/status` **不 envelope 化**（裸 Record） | `X-Next-Cursor`（messages）/`X-Complete`（sessions）头 |
| SSE | `GET /slimapi/events?v=3`（帧形/事件名/Last-Event-ID 不变） | `GET /slimapi/events` + 版本头 |
| 身份归因 | `?v=3` 模式下 `X-Client-Name`/`X-Client-Version` 是否保留待服务端定（草案未列）——先照发（无害），常量层隔离 | 头照发（§7） |

**实现约束**：
- v3 草案字段名（`current`/`available`/`capabilities`/`nextCursor`/`complete`/`v`/`directory`）**全部隔离到常量层**（`src/api/versions.ts` 或 client 层常量文件），服务端 design-v3 评审微调时只改一处。
- envelope 三端点（messages/sessions/status）在 v3 模式下从 body 读分页；v2 模式从响应头读——统一由 client 层归一为同一返回形状（`{items, nextCursor, complete}`）再给上层。
- 写路径两模式 wire 形态（**rev11 定稿，v1.5 早期「两模式同形」表述作废**）：v2 = catch-all `POST /slimapi/session/{sid}/...` + `X-Opencode-Directory` 头；v3 = 同路径 `?v=3&directory=` query（零版本/目录头；v3 写路由已收编，不走 legacy catch-all）。q/p 应答 v2 侧**必带** `X-Opencode-Directory`（per-Location 路由，缺头打到默认目录实例）；v3 侧 permissionReply 含 sid 路径 `POST /slimapi/session/{sid}/permissions/{pid}`。
- 门闩探测（§6 步骤 2）在 v3 模式下同样执行（`?v=3` 形态）；`server.api_version` 临时自检仅在 v2 模式（slimapi 会话建议）。
- 切换为运行时单次判定，不做逐请求 re-probe；`resync`/重连不重判（版本能力在 sidecar 进程生命周期内不变；sidecar 升级 = 页面重载）。

## 7. 关键风险与验证点

| # | 风险 | 验证 / 兜底 |
|---|---|---|
| R1 | token stream 的流式 gzip（Z_SYNC_FLUSH）在浏览器 fetch 流式读取下解压行为不一致 | M2 首项**强制实测门**（Chrome/Firefox/Safari）。**客户端无降级手段**：`Accept-Encoding` 属 Fetch 规范 forbidden header，浏览器 JS 不可设置（二审 F2，v1.2 原降级方案作废）；dev proxy 改写请求头不能代表生产 serve 链路。若实测失败 → **停下与用户再议**（服务端 identity 编码选项需改 sidecar，破零改动前提，MVP 不预实现） |
| R2 | SSE 解析器正确性（多行 data、CRLF/注释行、跨 chunk 切分） | 按本方案 §5 解析器规格实现；单测 + 长连接 soak（含 tailnet 断链重连）；测试矩阵含：UTF-8 多字节字符被 chunk 边界切开、`\n\n` 分隔符被 chunk 边界切开、CRLF/lone CR、多行 `data:`、注释行（二审 F7） |
| R3 | **serve 反代 SSE 被缓冲/断流**（对象从 Caddy 换为 tailscale serve） | M0 用 `/slimapi/events` 心跳帧（10s）实测到达节奏；源码级已确认 Go stdlib 对 `text/event-stream` 即时 flush，风险低 |
| R4 | merged 模式预算降级（placeholder 未展开）属正常行为，UI 不能当错误 | 按 placeholder 原样渲染 + 可点击手动 `/full` |
| R5 | watermark 幂等（`updatedAt` 回退/相等不删数据） | §5 规则写成 util 单测 |
| R6 | q/p 应答端点形状（上游 legacy schema，v2 契约不覆盖写路径细节） | M2 对照 `opencode-src/current/.../handlers/{session,question,permission}.ts` 实现，不凭记忆编造 |
| R7 | tailnet HTTPS 证书供应未开启（E3 唯一环境不确定项） | M0 首次 `tailscale serve` 时 CLI 引导开启；**不可用 → 停下与用户再议，不自动降级 E2** |
| R8 | Markdown 渲染 XSS / 危险 URL scheme / 图片加载绕过（F6+F1+F4） | markdown-it `html: false`（禁 raw HTML）+ **DOMPurify 终检（在全部自定义 renderer 之后执行）**。URL 策略：markdown-it `validateLink` 自定义为仅 http/https（对 URL 做规范化后判断，防大小写/空白/实体编码混淆）；外链 renderer 统一 `target="_blank"` + `rel="noopener noreferrer"`。**协议相对 `//host/path`（network-path reference）属无 scheme 放行类**（rev-2 F4 确认口径）：随相对链接放行，但按外链处理加 `target/rel`（renderer.ts:125 大小写不敏感判定）。**图片：禁用 markdown-it `image` 规则**（token 渲染为纯文本或 href 文本链接，不产生 `<img>`），DOMPurify `FORBID_TAGS: ['img','picture','source']` 兜底。M2 恶意样本单测矩阵：raw HTML、`javascript:`（大小写/Tab/HTML 实体/**嵌套与畸形百分号**编码变体，rev-2 F1）、`data:`/`vbscript:` scheme、外链 rel 属性存在性、markdown 图片样本（渲染后零网络请求） |
| R9 | Vite dev proxy 的 SSE 流式 / Host(changeOrigin) / 双向自定义头行为未实证（F5，不能拿生产 R3 结论覆盖 dev 回路） | M1 加 dev 回路验收：SSE 心跳逐帧到达、`X-Opencode-Directory` 到达 sidecar（access log 佐证）、`X-Next-Cursor`/`Retry-After` 回到浏览器；`changeOrigin: true` 显式写死 |
| R10 | markdown 图片语法 `![x](/file/a.png)` 默认渲染为 `<img src>` → **绕过 D9** 触发 `/file` 或外链图片请求（二审 F1） | 双保险：禁用 markdown-it `image` 规则 + DOMPurify `FORBID_TAGS: ['img','picture','source']`（见 R8）；M2 验收：含 markdown 图片的消息渲染后浏览器 network 面板**零** `/file` 及外链图片请求。**纵深防御**（v1.4）：`/file` mount 先行屏蔽——即使渲染层失守，请求也止步于 serve 静态 handler 404，无法到达 sidecar |

## 8. 里程碑

| 阶段 | 内容 | 出口标准 |
|---|---|---|
| M0 接入链路 | serve 5 mounts（v1.4：`/file` 屏蔽）+ 空壳 SPA（vue-router hash 模式）显示 `/slimapi/health` | health JSON 上屏；SSE 心跳实时到达（R3）；证书供应确认（R7）；构建产物 gzip 体积实测记录（对照 §5 <300KB 预算，F8）；`/file` 屏蔽生效（§2.4 第 6 项） |
| M1 只读 | 目录/会话列表、消息骨架/分页/展开、digest 驱动刷新 | 断网重连恢复；placeholder 展开正确 |
| M2 交互 | 发消息、token stream、abort、q/p 卡片 | 发送→流式渲染→终态后 `/messages` 权威覆盖一致；R1 实测门 + R8/R10 恶意样本与图片零请求验收 |
| M3 打磨 | merged 首屏、重连 UX、错误文案（图片内联已否决 D9；`/file` 端点屏蔽中，文件浏览器启用时另行追加 mount + §9 合法集合更新，不入 MVP 里程碑承诺） | access log 验证省流画像（见 §9） |

### 8.1 M0 脚手架精确步骤（二审 F3）

```bash
cd ~/personal_projects/oc-webui
pnpm create vite . --template vue-ts    # 在当前目录脚手架（目录已含 docs/，非空）
```

- 交互提示 `Current directory is not empty. Please choose how to proceed` → **必选「Ignore files and continue」**；**绝不能选「Remove existing files and continue」**（会把已有 `docs/` 连同本方案一起删除）。
- `pnpm install && pnpm add vue-router@4`（vue-ts 模板默认不含 vue-router）。
- 路由初始化落点：新建 `src/router/index.ts` 导出 `createRouter({ history: createWebHashHistory(), routes: [...] })`；`src/main.ts` 中 `const app = createApp(App); app.use(router); app.mount('#app')`。空壳路由 `/` → 连通自检页组件（显示 health JSON + SSE 心跳计数）。
- `pnpm build` 产出 `dist/index.html`（§2.3 静态 mount 前置条件）；记录 `dist/assets/*.js` gzip 体积（F8）。

## 9. 验收与流量画像

- 功能验收：§8 客户端最小集逐项 checklist。
- 流量验收：所有请求带 `X-Client-Name: oc-webui`（唯一例外：`/slimapi/versions` 探测按 §6.2 裸发，验收分母按业务请求计），生产 access log 按 `client=="oc-webui"` 过滤，`bucket=="passthrough"` 合法集合 = 写路径（`prompt_async` / `abort` / q/p 应答）。**`/file` 端点先行屏蔽（v1.4，5 mount）**：该前缀无 mount，任何 `/file` 请求止步于 serve 静态 handler（404）——access log 中出现 `/file` 记录即配置异常（误加 mount）或 UI 层失守（R10 渲染层绕过），两者都须排查；后续文件浏览器启用时再加 mount 并加入合法集合。若 M3 启用 command 执行，`/session/{sid}/command` 一并加入合法集合（MVP 阶段 command 仅文本预填，不应出现该 passthrough）。

## 10. 待确认项（已全部闭环，2026-08-16）

1. ~~项目名与目录位置~~ **已定**：`oc-webui`，目录 `~/personal_projects/oc-webui`（本文件所在）。
2. ~~技术栈~~ **已定（D8）**：Vue 3 + TypeScript + vue-router（hash 模式）；Markdown 用 markdown-it + DOMPurify。原问答回复：「确认 Vue 3（推荐）」。
3. ~~M3 图片内联~~ **已定（D9，v1.4 细化）**：不做图片内联渲染；`/file` 端点**先行屏蔽**（M0 不配置 mount，serve 层 404；后续文件浏览器启用时再追加）。原话：「消息里的图片不显示」+ mount 处置问答回复「保留，后续会希望浏览文件」+ 屏蔽指示「可以先行屏蔽file端点」（2026-08-16）。
4. ~~旧草案目录~~ **已删除（2026-08-16）**：`~/personal_projects/oc-slimweb/` 已 `rm -rf` 并复查不存在；关联旧会话 ses_ff99b546fffeL8dBKT5MPOP0F4 亦经 opencode API `DELETE /session/:id` 删除并复查 404。

## 11. 评审记录

- [x] **生产切换记录（2026-08-16，slimapi 会话通知）**：sidecar **2.0.0 上线**，v3 契约定稿 rev11（oc-slimapi commit 9b09274）。生产实测：`GET /slimapi/versions` 裸 GET 豁免门禁 → `{"current":3,"available":[2,3],"capabilities":{2:{etag,...},3:{envelope:["messages","sessions"],directoryQuery:true,versionHeaderOptional:true,writeRoutes:true,readRoutes:[...]},"sidecarVersion":"2.0.0"}`；health `?v=3` 免头；sessions `?v=3` envelope 冻结形状确认。**oc-webui v3-first 路径与定稿零偏差，代码零返工**；v2 兜底保留。M3 前瞻：sidecar 3.0.0 将删 v2/自定义头/catch-all——纯 v3 客户端零影响，勿依赖 catch-all 盲转。

- [x] **rev-sgpt 一审（2026-08-16，session ses_ff83f0ae1ffef4V2O0Y7yNNx36，针对 v1.0/v1.1）：PASS_WITH_CONDITIONS**。4 条件已全部并入：
  - C1→§6 能力门闩（F1：版本头 ≠ 端点存在性，无旗标加性端点逐一探测，放弃旧 sidecar 回退需显式声明）；
  - C2→§3.1 写路径修正（F2：abort 为独立端点 `POST /session/{sid}/abort`；`/session/{sid}/command` 为独立端点 + `CommandPayload`，MVP 降级为文本预填）+ §9 合法 passthrough 集合同步；
  - C3→§6.1 资源目录绑定不变量（F3：session/q/p 操作取资源自身 directory，不读 UI 当前选中）；
  - C4→§2.4 M0 serve 配置精确核对（F4：基线记录 / mount 逐项核对 / 失败 reset 重跑 / tailscaled 重启持久性 / dist 可读性；一审时为 6 mount，v1.4 起 5 mount + `/file` 屏蔽验证项）；
  - minor F5→R9（dev 回路实证）、F6→R8（Markdown 安全策略）。
  - 评审 NOTES（已采信）：q/p 应答真实形状为 `POST /question/{id}/reply|reject`、`POST /permission/{id}/reply`（无 PUT），现有 `/question`、`/permission` mount 覆盖；六个 mount 对当前 sidecar happy path 已覆盖 MVP 全部 HTTP 流量；不 mount `/global`、`/project`、`/find` 安全；hash 路由与目录头管理无冲突（原文记为 React 术语 HashRouter，v1.2 起对应 vue-router `createWebHashHistory()`）；相对路径 `../../oc-slimapi/...` 解析正确。
- [x] **rev-sgpt 二审（2026-08-16，session ses_ff7f1f5f0ffeJfAayOyGAcayE1，针对 v1.2）：PASS_WITH_CONDITIONS**。8 条 findings 已全部并入（本版 v1.3）：
  - **F1（MAJOR）→R10 + R8 + §3.2/§5**：markdown-it 默认 `image` 规则会把 `![x](/file/a.png)` 渲染为 `<img>`（`html:false` 不拦、DOMPurify 默认不删合法 `<img>`），实质绕过 D9——禁用 image 规则 + DOMPurify FORBID img/picture/source + 零网络请求验收；
  - **F2（MAJOR）→R1 重写**：`Accept-Encoding` 是 Fetch forbidden header，浏览器侧无法设置 identity——删除客户端降级假设，改为 M2 强制实测门，失败停下再议（服务端方案破零改动前提）；
  - F3（MINOR）→§8.1：脚手架精确命令（非空目录交互必选「Ignore files and continue」、vue-router@4 安装、`src/router/index.ts` 初始化落点）；
  - F4（MINOR）→R8：URL 白名单经 `validateLink` 规范化实现、外链 `_blank`+`noopener noreferrer` 明确、DOMPurify 在 renderer 之后终检、测试矩阵扩展（编码混淆 `javascript:`、`data:`/`vbscript:`、rel 存在性、markdown 图片）；
  - F5（MINOR）→§3.1 + HANDOFF §3：catalog 缓存实际接受 `<400` 且 list 形态响应（非严格 200）；sessions/messages 非"完全实时穿透"，存在并发 single-flight 合并 + 约 1s 完成结果 grace（`leased_singleflight.py`）——措辞已收紧；
  - F6（MINOR）：全文清除 React 术语 `HashRouter`（§2.2/§2.5/§8/HANDOFF），统一"hash 模式路由 / `createWebHashHistory()`"；
  - F7（MINOR）→R2 + §5：SSE 解析器规格化（流式 TextDecoder、跨 chunk 行缓冲、LF/CRLF/lone CR、多行 data、注释行），新增 chunk 边界切 UTF-8 / 切分隔符两类测试；
  - F8（NOTE）→§5 + §8：`<300KB gz` 预算可行但无实证——M0 build 后以实测 gzip 体积复核记录。
  - 二审回归结论：v1.1 的 C1-C4/F5/F6 均未被 v1.2 编辑削弱；D9 文字层与 6 mount 配置一致；catalog 缓存核心声明（默认 300s、env 变量名、single-flight、路由范围、ETag 指纹成分、约 5 分钟陈旧窗口）均获源码支持。
- [x] **v1.4 变更**（2026-08-16，二审后用户指示，非评审轮）：「可以先行屏蔽file端点」——D9 执行细化：M0 不配置 `/file` mount（6→5），`/file/**` 落静态 handler 404，结构上无法到达 sidecar（R10 纵深防御）。§2.1/§2.3/§2.4（含新增第 6 项屏蔽验证）/§2.6/§3.2/§8/§9/R10/§10.3 同步更新。二审记录中「6 mount」表述为当时历史事实，保留不改。

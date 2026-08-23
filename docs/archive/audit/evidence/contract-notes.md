> **[ARCHIVED @ 2026-08-23]** v4-contract 契约精读笔记。原路径 docs/audit/evidence/contract-notes.md。
# 契约精读笔记（evidence/contract-notes.md）

> **契约版本基线**：本文基于 v4-contract@4.4.0 精读；未来升级 5.x 时作对比基准。

> **契约冻结版本标识**：v4-contract.md @ <contract-HEAD>=0b836e78c5de62d0c73b8593bf62c6650043dedf（tag v4.4.0），sha256=592fec37223d05b0247f5851c7f5a8f860785766ebd6c4849a56b034645ae3e3，713 行；v3-contract.md 同仓冻结，sha256=0c7eb4b23d2e70fe61acbe5d5824e75f4e1ed6ddb3cbd71f8913a0cbf669b33d，288 行；INTERFACE_MAP.md sha256=e0a9b4dd…；CLIENT_CHANGES.md sha256=70074c62…。全部引文以该冻结副本为准。
> 编号规则：C-nnn = v4 契约规范性语句（B4 矩阵行源）；V3-nnn = v3 能力清单条目（B3 矩阵行源）。摘录为节选，判定时以冻结副本原文为准。

## A. v4-contract 规范性语句清单（按节）

### §0 版本原则
- **C-001**（§0.1）：双版本期 ACCEPTED_CLIENT_VERSIONS=(3,4)；`?v=3` 逐字节不变；无 `v`/非法 → 400 `unsupported_version`（sidecar 职责——前端不重复实现即符合）。
- **C-002**（§0.4）：503 族=显式错误，客户端**不自动回退 v3**；v3 目录级浏览仅经用户显式触发整体重协商且为功能降级。
- **C-003**（§0.3/§9.4）：v3 退役是 sidecar owner 的观测性裁决，webui 审计只确认前端无 v3 依赖。

### §2 selector
- **C-010**（§2 表）：`v=4` → v4 语义；`GET /slimapi/versions` 豁免 selector；非 GET versions → 405。directory 于 §5.2 退役集 → 400 directory_retired_in_v4。

### §3.1 versions 载荷
- **C-020**：`capabilities["4"]` 静态四键 = globalSessions/auxiliaryFilters/sseReplay/qpImmediateFull；能力键为静态键，不随 DB 抖动。
- **C-021**：**expand 能力探测读 `capabilities["3"].expand`**（12 类目 + fragmentMaxBytes），不因使用 `?v=4` 改读他键（§3.1 注记原文：「客户端探测 expand 可用性应读 capabilities["3"].expand」）。
- **C-022**：修订扩展键：`capabilities["4"].readiness`（十 ID 全集）与 `capabilities["4"].expand`（随 messages.expand.v4 satisfied 加入）；扩键前 expand 探测仍读 `capabilities["3"].expand`。
- **C-023**：消费方必须忽略未知字段（含 versions 载荷）。

### §3.2 health 双视图
- **C-025**：v4 视图 `schema.version=4`/`server.api_version=4` 同源同值；新增 `auxiliary:{available,mode}`、`allowlist:{enabled}` 瞬态字段。

### §3.3 readiness 门禁
- **C-030**：feature ID 全集 U = **十**项（selector.v4 / session.list.global.v4 / session.single.projection.v4 / messages.expand.v4 / providers.redacted.v4 / events.global.replay.v4 / events.token.replay.v4 / representation.vary.v4 / method.boundary.v4 / session.post-actions.v4）；服务端恒发全集 required；satisfied ⊆ U。
- **C-031**：门控模型=按 feature ID 独立门控；`ready` 仅为聚合指示器（ready ⇔ f(required) ⊆ f(satisfied)），不作全局闸门；客户端按所关心的具体 feature ID 查 satisfied。
- **C-032**：**客户端 opt-in 公式**：`optIn(F) = localV4RevisionEnabled && (4 in available) && (F ∈ capabilities["4"].readiness.satisfied)`——三条件缺一不可；current/静态四键/available/ready 单独出现均不构成 opt-in；current==4 仅为信息性。
- **C-033**：**discovery contradiction 七条件**（客户端侧分类，载荷仍 200）：① ready 与子集判定不一致；② required≠U；③ 任一数组含未知 ID(∉U)；④ 数组非 string[]/形状不可解析；⑤ expand 键与 messages.expand.v4∈satisfied 任一方向不一致（含 readiness 缺席而 expand 存在）；⑥ expand 键存在而形状非法；⑦ session.post-actions.v4∈satisfied 而 method.boundary.v4∉satisfied。**结局：客户端不得使用修订面语义，不得从 current 推断 readiness/能力，按运维渠道上报**。
- **C-034**：修订二过渡注记：仅识别旧九项的客户端会把第 10 项按未知 ID 判 contradiction——**客户端应随实施批次同步十项全集**（v4.4.0 已实施修订二）。
- **C-035**：依赖蕴含：session.post-actions.v4 ∈ satisfied ⇒ method.boundary.v4 ∈ satisfied。
- **C-036**：expand 键双向不变量：expand 存在 iff messages.expand.v4 ∈ satisfied。

### §4 全局会话列表
- **C-040**（§4.1）：参数矩阵：`archived=omit|only|all`（默认 omit）、`parent=all|none|only|<sid>`（默认 all）、`search`（标题字面子串，trim 规范化）、`cursor`（opaque keyset）、`limit 1..500`；roots/start → 422；directory → 400。
- **C-041**（§4.1）：envelope 发布态 `200 {items, nextCursor, complete, degraded?}`（degraded 可选 true）。
- **C-042**（§4.2）：降级矩阵：DB 不可用×allowlist 空×Class A（archived∈{omit,all}×parent∈{all,none}）→ 200+degraded:true；Class B（archived=only/parent=only|<sid>）或 search 含通配字符或带 cursor → 503 auxiliary_unavailable + **Retry-After: 30**；allowlist 非空 → 全 503。
- **C-043**（§4.2）：degraded:true 只表数据源降级+排序/complete 强度弱化；**过滤语义永不降级**。
- **C-044**（§4.3）：错误族 invalid_cursor(400) 优先于 503；422 参数版本不匹配。
- **C-045**（§4.4）：v4 sessions 发布态无 ETag/Vary/304（修订 §15 经 representation.vary.v4 门控后增 ETag+Vary）。
- **C-046**（§4.5）：cursor=base64url(JSON {t,i,f{archived,parent,search-hash,allowlist-rev}})；指纹不匹配 → 400 invalid_cursor（提示重开首屏）；不承诺并发更新零重复零遗漏。
- **C-047**（§4.1）：SessionSkeletonV4 = v3 SESSION_KEYS 投影 + project 对象 {id,name?,worktree}（join 缺行→null）+ tokens 五平铺列 v4-only 字段；排序 (time_updated DESC, id DESC)。

### §5 directory
- **C-050**（§5.2）：directory 退役仅限 `GET /slimapi/sessions`（全局列表）四形态全 400 directory_retired_in_v4；其余路由 v3 消费语义原样（query 单值消费剥离；header 400；多值 400）。
- **C-051**（§5.2 修订二加注）：三条 POST 等效动作路由 directory 消费 ≡ 各自等效目标路由。

### §7 SSE
- **C-060**（§7.1）：ID 语法 `g:<epoch>:<seq>`（全局流）/ `t:<sid>:<epoch>:<seq>`（token 流）；epoch=16hex 进程代，重启必换、重连不换；带 id 帧严格单调不减；meta/resync/heartbeat 无 id。
- **C-061**（§7.5）：v4 meta 首帧字段序 = subscriberId, tokens, capabilities, epoch, seqBase；capabilities 恒 `{"sseReplay":true}` 一键。
- **C-062**（§7.5）：**v4 welcome 帧抑制**：不产出 server.connected 首帧；v4 线上首帧恒 slimapi.meta（前端不得依赖 server.connected）。
- **C-063**（§7.0①/§7.3）：`/events?tokens=1`（v4）→ 400 tokens_stream_retired_in_v4；token 流必须走独立 `/slimapi/sessions/{sid}/stream`。
- **C-064**（§7.2）：Last-Event-ID 分类严格短路序：①语法→②端点/sid 域→③epoch→④seq/窗口；旧 epoch → resync{epoch_changed}；future → 忽略+重置；barrier 水位内 → resync{reconnect_no_replay}。
- **C-065**（§7.2）：**resync reason 值域冻结（v4 四值）**：epoch_changed / replay_expired / replay_gap / reconnect_no_replay（既有 v3 还有 subscriber_backpressure / session_idle / session_deleted / token_memory_limit 等 token 流 reason——见 CLIENT_CHANGES resync 分档表）。
- **C-066**（§7.5）：digest `status` 恒字符串；lastError sticky 语义（busy 显式 null 清除）。
- **C-067**（§7.4）：digest 帧跨版本可忽略字段 `changed:[sid]`（恒单元素，帧出现即该 sid changed）。
- **C-068**（§7.5）：**周期对账在两视图均为必选**（双轨消费 = digest 触发 If-None-Match 精拉 + 低频周期 304 对账兜底；重启/epoch 变化视为全失效）。
- **C-069**（§7.2）：token 流 tombstone 重放照常消耗 seq 并以 message.removed 帧回放。
- **C-070**（§7.4）：q/p 帧载荷 = 上游 properties 原样透传完整（qpImmediateFull 语义=现状已成立，webui 直投为纯客户端改动）。

### §8 错误族
- **C-080**（§8.1）：新增错误码：directory_retired_in_v4(400)、tokens_stream_retired_in_v4(400)、invalid_cursor(400)、auxiliary_unavailable(503+Retry-After:30)、参数版本不匹配(422)。
- **C-081**（§8.4）：修订错误码：method_not_applicable(405)、provider_upstream_malformed(502)、provider_projection_limit(413)；复用 response_too_large/upstream_http_<N>/upstream_unavailable/transform_busy/session_not_found/thin_route_not_found 等。
- **C-082**（§8.3）：跨版本错误优先级链：①405 versions 非 GET→②selector version 400→③selector directory 400→④422→⑤invalid_cursor→⑥503→⑦404/其余（修订后 405 插列 ②③ 之间）。

### §10 路由全集
- **C-090**：51 条路由（read 26+write 17+SSE 2+发现 6）；修订二实施后 54 条（write 20）。
- **C-091**（§10 注载）：`GET /slimapi/session/{sid}` 单查**发布态不升级 v4 骨架**——恒 v3 skeleton 投影；v4 客户端取 v4 骨架走列表。修订后（session.single.projection.v4 satisfied）单查=裸 SessionSkeletonV4 canonical 形状（§13.1）。

### §12 providers 投影
- **C-100**（§12.1）：投影形状顶层恰好两 key {providers, default}；ProviderEntry={id,name,source?,models}；ModelEntry={id,name,providerID,status?,variants?,limit?{context?,input?,output?}}（**修订三 limit optional int-else-omit**）；多余/缺失顶层 key=microformed(502)。
- **C-101**（§12.1）：嵌套规则：provider/model 未知字段递归丢弃；确定性丢弃清单 Info.env/key/options、model.api/capabilities/cost/options/headers/release_date；variant 只出 map key。
- **C-102**（§12.2）：排序全 UTF-8 字节序（providers[].id、models 按 map key、variants、default map 键）→ canonical body。
- **C-103**（§12.3）：default 逐 key 三重校验（provider 存在/model 属该 provider/providerID 一致），失败=502。
- **C-104**（§12.4）：四限额：providers 256 / models_per_provider 1024 / variants_per_model 64 / projected_body_bytes 8MiB；先触发者 413 provider_projection_limit，无静默截断。
- **C-105**（§12.5）：错误三带：502 provider_upstream_malformed（形状违约/非200 2xx）；413 response_too_large(源)/provider_projection_limit(投影)；503 upstream_unavailable/transform_busy(+Retry-After)；422 不适用本路由。
- **C-106**（§12.6）：ETag：canonical orjson OPT_SORT_KEYS 字节即 wire body；identity 强/gzip 弱 validator；REP_VERSION 域隔离（providers-projection-v2）；Vary: Accept-Encoding 强制；200/304 均 no-store。

### §13 单查 parity
- **C-110**（§13.1）：SessionSkeletonV4 canonical（含五平铺 tokens 列/project 对象/partial/degraded 两 item 标记）；**SessionsV4 envelope degraded 为 required 布尔**（区别 §4.1 发布态 degraded?:true——修订生效后废止可选形态）；单查响应=裸对象无 envelope。
- **C-111**（§13.2）：字段真值表：id/directory/title/time.created/time.updated 不可 null 不可得→整响应失败(503 auxiliary_unavailable 复用+Retry-After:30)；可 null 字段三态（业务 null 不 partial；来源不可得 null+partial:true,degraded:true）。
- **C-112**（§13.4）：公式 envelope.degraded == (∃item.degraded) ∨ native fallback；partial⇒degraded 单向蕴含；complete 仅表分页完备性（与 degraded 正交）。
- **C-113**（§13.5）：project join 三不变量（id 一致/worktree 非空/join 成功），任一不满足 → project:null+partial+degraded；projectID==null → project absent（两种 wire 形态不得混同）。

### §14 expand
- **C-120**：12 类目有序清单；fragmentMaxBytes=OC_SLIMAPI_MAX_EXPAND_RESPONSE_BYTES（缺省 8388608）。
- **C-121**：href canonical：`GET /slimapi/messages/{sid}/expand/{category}/{mid}?v=<selector>[&directory=...]`；query 键序 v 第一、directory 第二；**`?v=4` 请求的响应 → v=4**（修订后）；恰编码一次。

### §15 表示层
- **C-125**：全 v4 路由 Vary: Accept-Encoding 必带（修订后）；v4 sessions 列表增 ETag（canonical 口径同 §12.6）；SSE 显式例外。

### §16 POST 等效族
- **C-130**：`POST /slimapi/session/{sid}` ≡ PATCH（同一 PatchPayload 透传逐字节等效）；`POST .../delete` ≡ DELETE；`POST .../archive` 缺省（实体长度=0）合成 `{"time":{"archived":<ms>}}`，非空实体不解析逐字节透传；门控 session.post-actions.v4∈satisfied；`?v=3` 恒 404 thin_route_not_found；过渡态 405 method_not_applicable。
- **C-131**（§16.1）：405 精确响应：Allow 头字面（POST /session/{sid} → "GET, PATCH, DELETE"；archive/delete → 空 Allow）；coded body {code,method,allow}；no-store；不转发上游。

### §17 non-goals（约束 sidecar）
- **C-140**：sidecar 不提供：project status/effectiveStatus/subagentList、独立 Turn 资源、exact merged、preview/generic fragment、cascade 编排（永久）、cross-session search（永久）。**前端若依赖这些 sidecar 能力 = 「对不存在能力的依赖」上报；前端本地实现/展示不因 §17 构成偏差**。

## B. v3 能力清单（V3-nnn，B3 功能面覆盖矩阵行源；出处 v3-contract.md + INTERFACE_MAP.md 冻结副本）

**发现与元数据**
- V3-001 versions 发现（current/available/capabilities["3"]：envelope/directoryQuery/versionHeaderOptional/writeRoutes/readRoutes/expand）
- V3-002 health 双视图（schema.version=3、features.allowlist）
- V3-003 ready 探针 / metrics（ops 面）
- V3-004 directories 全局目录发现（envelope {items,discoveryComplete}；被动发现局限）

**会话面**
- V3-005 会话列表 `GET /slimapi/sessions`（directory/roots/limit 1-1000/start 水位/search；envelope {items,complete}；X-Complete 非权威；roots=true 排除子会话；ETag/304）
- V3-006 单查 `GET /slimapi/session/{sid}`（skeleton 投影 keep/drop：留 id/directory/parentID/projectID/title/agent/model/time/summary/revert；ETag）
- V3-007 子会话 `GET /slimapi/sessions/{sid}/children`（skeleton 裸数组）
- V3-008 状态图 `GET /slimapi/sessions/status`（全局 map + turnIncarnation/turn 合并）
- V3-009 todo `GET /slimapi/sessions/{sid}/todo`
- V3-010 diff `GET /slimapi/sessions/{sid}/diff`（messageID 可选）

**消息面**
- V3-011 消息列表 `GET /slimapi/messages/{sid}`（limit 1-200/before/mode skeleton|merged（其余静默忽略）/directory；envelope {items,nextCursor}；time.created 升序；ETag/304；contentFingerprint 加性）
- V3-012 单消息全量 `/full/{mid}`（恒 200、无 304、剥 diagnostics）
- V3-013 expand 12 类目两路由（消息级 info_summary_diffs + part 级 11 类；envelope {category,messageID[,partID],data}；无 ETag）
- V3-014 skeleton 投影缩减语义（diffs 恒 null+ref；text 永远内联（3.2.0）；reasoning >2048 折叠；tool state 阈值；PatchPart files verbatim；thin_placeholder message-level 替换）
- V3-015 expandRefs 消费（{category,messageID,partID?,href} 含 ?v=3；404 thin_route_not_found → 回退 /full；其余错误绝不静默降级）

**catalog/文件面**
- V3-016 agent/command catalog skeleton 投影
- V3-017 file 三端点（/file、/file/content、/file/status）受控代理
- V3-018 vcs 三端点（/vcs、/vcs/status、/vcs/diff）
- V3-019 find/file
- V3-020 providers raw 透传（v3 面；v4 修订后投影）
- V3-021 context `/slimapi/session/{sid}/context`（第 9 读组）

**写路径（§10.b 17 端点）**
- V3-022 createSession POST /session
- V3-023 updateSession PATCH /session/{sid}（双 shape：title/metadata/permission 与 time.archived）
- V3-024 deleteSession DELETE /session/{sid}
- V3-025 prompt_async / abort / summarize / fork（messageID body 可选）/ revert（messageId+partId）/ command
- V3-026 permissions respond POST /session/{sid}/permissions/{pid}（{response} body）
- V3-027 question reply/reject POST /question/{rid}/reply|reject
- V3-028 agent/model 切换 + revert 三段式（stage/clear/commit；#13-17，directory 不消费）

**q/p 聚合**
- V3-029 questions 跨目录聚合（envelope {items,errors,authoritativeDirectories,discoveryComplete}；null=replace-all，数组=partial 不得丢弃未覆盖 dir）
- V3-030 permissions 跨目录聚合（同款 envelope；判据三项齐全：errors 空+discoveryComplete+truncated!=true）

**SSE**
- V3-031 控制流 /events（meta 首帧 {subscriberId,tokens}；digest 250ms debounce {sessionID,directory,status?,messageID?,updatedAt?,archived?,deleted?,lastError?,changed?}；session.error 无 sid 直推；heartbeat 10s；resync{reconnect_no_replay|subscriber_backpressure}；tokens=1 lean token 帧合法）
- V3-032 token 流 /sessions/{sid}/stream（opt-in；握手 server.connected→tombstone 重放→snapshot{done:false}；delta append；snapshot{done:true} 仅 marker 无 text；truncated；resync 分档五 reason 表；message.removed；partEventRevision strict > 去重）
- V3-033 Last-Event-ID（v3 面值忽略仅触发 resync）

**错误体与通用**
- V3-034 统一错误体 {"code":...}；错误码全集（version_required/version_incompatible/unsupported_version/invalid_version_selector/session_not_found/upstream_http_N/upstream_unavailable/transform_busy(+retry_after)/response_too_large/request_too_large/thin_route_not_found/directory 族/expand 族/actions 族/invalid_tokens/sse_token_*）
- V3-035 fallback 规则：仅 404 thin_route_not_found 可回退；绝不因 503/413/timeout/版本错误降级
- V3-036 X-Client-* 可选标识头（不回显）
- V3-037 ETag/If-None-Match/304 集合（sessions/messages/agent/command + §10.a 收编 GET 全集；X-Next-Cursor/X-Complete 辅助头复制进 304 头集）
- V3-038 digest 消费双轨（digest 触发精拉 + 周期 304 对账兜底必选）——与 C-068 同源（v3 §7.8）

## C. 契约基线与实现状态注记（判定时区分「发布态」vs「修订冻结目标」）

- v4.4.0 服务端按修订三发版：readiness 十项全集已实施（required=satisfied=十 ID、ready:true）；三条 POST 已激活（§16.2 等效路由）；providers 投影含 limit（REP_VERSION providers-projection-v2）；§13 单查 parity / §14 expand href v=4 / §15 Vary+ETag 均按 satisfied 门控生效。
- 判定原则（§13.4 规程）：契约冻结副本是规范性权威——实现与契约不符即判【偏差】，不因「实现更旧/更新」降级。

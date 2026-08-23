# HANDOFF — oc-webui 交接（M0–M7 全部完成 → v4-only 稳态）

> **快照日期**：2026-08-23（HEAD 969b694, v4.15.2）。本文为瘦身重写版（原 41KB→精简），保留决策、环境事实、源码断言、里程碑结论。详细执行链见 `docs/archive/` 下各里程碑计划与评审文档。

## 0. 当前状态（2026-08-23 快照）

- **协议**：v4-only — `CLIENT_SUPPORTED_WIRE=[4]`（protocol.ts:227），启动门闩 `globalSessions`，探测失败 fail-closed 不降级
- **版本**：v4.15.2（HEAD 969b694）
- **测试**：2248 tests / 92 files，`pnpm test` 全绿
- **构建**：`pnpm build`（vue-tsc -b + vite build）→ `dist/`
- **布局**：三栏 — LeftPane（目录/会话列表）/ ChatView（消息主区）/ RightPane（FilesTab + DiffTab）
- **主题切换**：`useTheme.ts`（light/dark，CSS 变量驱动）已上线
- **部署**：双入口 — tailscale serve（tailnet HTTPS）+ caddy（LAN 自签），均消费 `dist/`（LAN 为符号链接集）
- **上游**：oc-slimapi（`127.0.0.1:4097`）+ opencode（`127.0.0.1:4096` loopback）

## 1. 决策记录（用户拍板，不得擅自更改）

| # | 决策 | 要旨 |
|---|---|---|
| D1 | 接入方案 = **E3：tailscale serve** | WireGuard 通道 + LE 证书，两侧 HTTP |
| D2 | **通道加密、两侧 HTTP** | 边界 = WireGuard + LE，slimapi 侧纯 loopback HTTP |
| D3 | **客户端零本地安装** | 不起 Caddy/stunnel client 等常驻进程 |
| D4 | 命名全局统一 **oc-webui** | 目录/`X-Client-Name`/文档/日志归因 |
| D5 | 证书供应不可用 → **停下再议** | 不自动降级 E2 |
| D6 | 评审通过前不动手 | 已满足 |
| D7 | 放弃旧 sidecar 回退分支 | fail-closed 不降级 |
| D8 | 技术栈 = **Vue 3 + TypeScript + vue-router `createWebHashHistory()`** | Markdown = markdown-it + DOMPurify |
| D9 | **图片不做内联渲染；`/file` 端点先行屏蔽** | 后续文件浏览器经 `/slimapi/file`（listDir）实现，与 D9 屏蔽不冲突 |
| D10 | **project 收藏 + 近期任务** | localStorage MRU + 排序三态 + 跨目录状态徽标 |
| D11 | **轻量会话缓存三表所有权** | 请求代次/缓存代次/实例 pending，三闸门防交错 |
| D12 | **M4C 文件浏览已落地**（FilesTab/DiffTab + listDir + FilePreview + FolderPickerDialog） | 形态为 RightPane tab 面板，与原计划「独立右侧树」略有差异 |

D1–D11 经二轮代码核验仍全部有效。D12 已完成。

## 2. 环境事实（已核实，可直接采信）

- 服务器 **mar-ubuntu**（tailscale 1.98.4，tailnet `taild4b3b5.ts.net`）
- slimapi `:4097` 监听 `0.0.0.0`（稳态勿改）；opencode `:4096` loopback；stunnel `:14096/14097` 公网入口与 serve 零冲突
- node v24.13.0 / pnpm 11.21.0；无 caddy（LAN 入口另有 caddy 2.6.2）
- 契约权威：`oc-slimapi/docs/specs/v2-contract.md`；接口映射 `INTERFACE_MAP.md`

## 3. 源码级已核实事实（断言表）

| 事实 | 位置 | 状态 |
|---|---|---|
| getCommands 端点保留但 UI 零引用（M5 移除） | `endpoints.ts` | ✓ |
| Retry-After 双来源解析（头 + 错误体） | `client.ts:105-126` | ✓ |
| fail-closed：探测失败不降级、版本门闩 400 阻断 | `health.ts` / `protocol.ts` | ✓ |
| `X-Client-Name: oc-webui` 全局标识 | `client.ts` | ✓ |
| hash 路由是硬约束（serve 无 SPA fallback） | `router/index.ts` | ✓ |
| expandCache 纯函数 FIFO 50 | `chat/expandCache.ts` | ✓ |
| catalog 无前端 TTL（300s 全属 sidecar 侧） | grep 零命中 `catalog`/`TTL`/`setInterval` | ✓ |

## 4. 里程碑（M0–M7 全部完成）

| 里程碑 | 名称 | 测试数 | HEAD | 结论 |
|---|---|---|---|---|
| M0 | 脚手架 + 5 mount + API 层 + SSE + 启动状态机 | 79 | c174ee1 | PASS |
| M1 | v3-first 双模 API + 侧栏 + 消息主视图 | 302 | b57c3ba | PASS（rev-sgpt 11 轮） |
| M2 | 写路径 + Markdown 安全 + token 流 + q/p 卡片 + session_idle | 591 | 757596b | PASS（rev-sgpt 9 轮） |
| M3 | agent/command 选择器 + merged 首屏 + errorCopy + shiki | 659 | 193228d | PASS |
| M4 | M4A project 组织 + M4B 消息卡片折叠 | 787 | df71b97 | PASS（rev-sgpt 10 轮） |
| M5 | command 移除 + 限高内滚 + lazy load | 790 | 2cf2fe9 | PASS（双 lane） |
| M6 | slimapi 3.1.0 expand 适配（12 类 + ExpandCard 五态机） | 815 | 7883299 | PASS（rev-1 三轮） |
| M7 | 键位反转 + 三态按钮 + diffStats 语义色 + Fold 三态粘性 + 失效卡兜底 | 828 | 77a0aae | PASS（双评审） |

> 之后演进：v4-only 迁移、三栏布局重构、useSessionList 退役、RightPane 文件/差异面板。详情见 `docs/archive/v4-pending.md`、`docs/archive/mvp-plan.md`。

## 5. 风险红线

**已消除**：R2（SSE 缓冲实测通过）、R3（源码级低风险+实测）、R4（catalog 跨目录守卫）、R5（digest 消费双轨）、R7（证书供应正常）、R8（Markdown 四层防线）、R10（图片双重防御）。**余留**：R1（无客户端降级，`Accept-Encoding` fetch 禁改头）与 R6（catalog 目录切换才重拉）低风险；R9 OIDC 为设计约束非风险。

## 6. 未竟项（2026-08-23 转记）

1. **ChatView.vue:908 `sendError.value = errorCopy(err)` 类型丢失** — 补 `sendErrorCode`/`sendErrorFields` ref → `StatusSlot` props → `ProviderErrorCard` 接管结构化错误（来源 `docs/archive/PROVIDER_ERROR_REPORT.md`，已归档）
2. **DigestPayload.lastError 未以结构化形态展示** — protocol.ts:534 类型已定义、useRecentSessions.ts:1241 已存储；StatusSlot.vue:86-88/159 仅以纯文本渲染，未走 ProviderErrorCard 结构化展示（retryAfter/quotaResetAt 等字段丢失）
3. **time.ts:64-79 `formatCompactRelative` 输出英文单位** — sec/min/hr/day，与同文件中文 `formatRelativeTime` 双语并存（design-audit ⑦ 残留，P3）
4. **style.css:133-141 两条 body 抗锯齿规则并存** — `[data-theme='dark']` 与 `prefers-color-scheme` 各一条，待二选一（design-audit ⑪ 残留，P3）

## 7. 评审与本文档关系

- **一审**（v1.0/v1.1）PASS_WITH_CONDITIONS：4 条件 + 2 minor + NOTES → 已并入 `docs/archive/mvp-plan.md`
- **二审**（v1.2）PASS_WITH_CONDITIONS：2 MAJOR（F1 markdown 图片/F2 Accept-Encoding）+ 5 MINOR + 1 NOTE → 已并入 v1.3
- M0–M7 每轮评审均经 rev-gpt 分 lane + rev-sgpt stage 迭代，最终 PASS（详细链见 `docs/archive/` 各里程碑文档）

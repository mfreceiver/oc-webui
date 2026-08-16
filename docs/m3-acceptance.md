# M3 生产流量验收记录（F9）

- 日期：2026-08-17 02:31–02:35（UTC+8；三轮真实用户路径，第三轮关键请求落在 02:34 窗口）
- 环境：生产 tailnet（https://mar-ubuntu.taild4b3b5.ts.net），oc-webui dist=ac3419a（serve mount / → dist），slimapi v2.0.0（features.serverMerge=true, api_version=2）
- 方法：playwright-core + 系统 Chrome headless 真实用户路径三轮（启动→侧栏列表→进入会话 merged 首屏→catalog→输入发送）
- 数据源：`~/.config/oc-slimapi/logs/access-2026-08-17.jsonl`（v2.0.0 起日志迁至 XDG 配置目录，旧 `oc-slimapi/logs/` 为历史路径）

## 验收结论（对照 mvp-plan §8 M3 出口 + §9）

| 检查项 | 结果 | 证据 |
|---|---|---|
| 全部请求带 `X-Client-Name: oc-webui` + clientVer | ✅ 业务请求 51/51，缺失 0；另有 3 条 `/slimapi/versions` 探测按契约**裸发**（mvp-plan §6.2：versions 必须无任何头，避免鸡生蛋问题），不计入客户端标识覆盖分母 | log `client`/`clientVer` 字段（1589–1650 行窗口：51 条业务请求全量覆盖 + 3 条裸 versions） |
| passthrough 仅合法集 | ✅ 非法路径 0 | bucket 分布：health/directories/agent/command/questions/permissions/sessions(+status)/messages/events_sse/token_stream_sse/write_session |
| 无 `/file` 流量 | ✅ 0 条 | D9 屏蔽+renderer L3 纵深防御生效 |
| 无 command 执行流量 | ✅ 0 条（command 仅 GET catalog，文本预填不触发执行端点） | §9 红线保持 |
| 写路径形状 | ✅ 仅 1× `POST /slimapi/session/{sid}/prompt_async` → 204 | 写合法集=prompt_async/abort/q/p 应答 |
| merged 首屏省流画像 | ✅ 已记录 | messages GET 2 次：113,625B / 112,404B（mode=merged 服务端内联展开；client 单测验证 query 带 mode，生产 health serverMerge=true 链路成立）；catalog（agent+command）4,147B+5,060B（skeleton 投影，对比全量 250KB+292KB） |
| 整会话总下行 | 274.3KB | 51 请求合计 |

## 补充观察

- SSE 控制面 `/slimapi/events` 与 token stream `/slimapi/sessions/{sid}/stream` 各自独立计费 bucket（events_sse / token_stream_sse）。
- digest 触发的增量刷新走 sessions 304（ETag 复用，downOut=0），省流符合预期。
- 写请求 prompt_async 响应 204（0 字节体），正文经 SSE digest/token stream 增量到达——写路径零冗余下行。

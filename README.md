# oc-webui

[oc-slimapi](https://git.vectory.cn:18443/mfreceiver/oc-slimapi) 的 Web 前端——通过 tailscale serve 在私有 tailnet 内访问 opencode 会话，零本地安装、零证书导入、slimapi 零改动。

- **入口**：`https://mar-ubuntu.taild4b3b5.ts.net/`（需已加入 tailnet 的设备）
- **状态**：v4-only 生产运行中（历史阶段见 docs/archive/；当前版本见 CHANGELOG）

## 功能

- **会话浏览**：多目录切换、全局会话列表（搜索/状态徽标）、消息骨架分页加载、单条消息全文展开
- **增量同步**：SSE 控制面（digest 驱动列表/状态刷新）+ token 流（生成中逐 part 流式渲染，Last-Event-ID 断线续传；resync 分档恢复——连续性断裂权威重拉、token 内存超限主动重连）
- **写路径**：发送消息（prompt_async）、中止生成（abort）、会话回退/分叉，以及会话重命名/归档/删除
- **渲染**：聊天时间线按 v4 part 渲染文本、工具、patch/question/step 卡片；动作结果使用安全 Markdown + Shiki 双主题代码高亮
- **v4-only 启动门闩**：启动时一次性校验 `/slimapi/versions`，REST/SSE 全部固定 v4；响应通过 contracts/codecs 严格投影
- **省流**：消息骨架分页 + 按需全文展开、ETag/304 复用、catalog 骨架投影

## 技术栈

Vue 3（组合式 API）+ TypeScript + Vite + vue-router（Hash 模式）+ vitest。无 UI 组件库、无全局状态库。

## 快速开始

```bash
pnpm install
pnpm dev        # http://localhost:5173（dev proxy 转发 API 到生产 tailnet origin）
pnpm test       # vitest run
pnpm build      # vue-tsc -b + vite build → dist/（主分块约 1177 kB / gzip 约 273 kB）
```

要求：Node ≥ 24、pnpm ≥ 11（开发机实际：node v24.13.0 / pnpm 11.21.0）。

## 目录结构

```
src/
  api/         # transport/bootstrap/contracts/codecs/resources（v4-only）
  sse/         # 控制面与 token 流 parser/replay/adapter
  state/       # 会话、消息、pending、catalog 等权威状态
  features/    # chat/sessions/workspace controller 与渲染部件
  layouts/     # 应用布局
  ui/          # 基础 UI primitives
  components/  # 仍在使用的共享 chat 卡壳、pane 与对话框
  composables/ # pane/favorites/tick/resource query 等轻量跨组件逻辑
  views/       # 启动、工作区与设置入口
  styles/      # 分层样式；style.css 为兼容入口
  markdown/    # 安全渲染器（renderer.ts）+ codeCopy
```

分层约定见 [AGENTS.md](AGENTS.md)（F-026）。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | 部署与运维（serve 配置、发布流程、验收清单、故障排查） |
| [docs/REWRITE-PARITY.md](docs/REWRITE-PARITY.md) | v5 重写后的功能保留、移除与新增清单 |
| [docs/archive/v4-pending.md](docs/archive/v4-pending.md) | v4 契约消费台账（修订跟踪/基址探测/退役项销账） |
| [docs/archive/mvp-plan.md](docs/archive/mvp-plan.md) | MVP 方案（架构 E3、风险表 R1–R10；历史文档） |

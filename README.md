# oc-webui

[oc-slimapi](https://git.vectory.cn:18443/mfreceiver/oc-slimapi) 的 Web 前端——通过 tailscale serve 在私有 tailnet 内访问 opencode 会话，零本地安装、零证书导入、slimapi 零改动。

- **入口**：`https://mar-ubuntu.taild4b3b5.ts.net/`（需已加入 tailnet 的设备）
- **状态**：MVP（M0–M3）已完成并通过评审，生产运行中

## 功能

- **会话浏览**：多目录切换、会话列表（搜索/状态徽标）、消息骨架分页加载、单条消息全文展开
- **增量同步**：SSE 控制面（digest 驱动列表/状态刷新）+ token 流（生成中逐 part 流式渲染，Last-Event-ID 断线续传，冷启动恢复）
- **写路径**：发送消息（prompt_async）、中止生成（abort）、question/permission 卡片应答
- **agent/command 选择器**：按目录加载 catalog；command 仅文本预填（不执行）
- **渲染**：markdown 安全渲染（四层防线：html 转义/禁 image/链接白名单/DOMPurify 终检）+ shiki 双主题代码高亮
- **双模协议**：自动探测 slimapi 版本（v2 头协议 / v3 `?v=3` 查询参数），v3 优先
- **省流**：merged 首屏（服务端内联展开 placeholder）、ETag/304 复用、catalog 骨架投影

## 技术栈

Vue 3（组合式 API）+ TypeScript + Vite + vue-router（Hash 模式）+ vitest。无 UI 组件库、无全局状态库。

## 快速开始

```bash
pnpm install
pnpm dev        # http://localhost:5173（dev proxy 转发 API 到生产 tailnet origin）
pnpm test       # vitest run（659 tests）
pnpm build      # vue-tsc -b + vite build → dist/（约 226KB gzip）
```

要求：Node ≥ 24、pnpm ≥ 11（开发机实际：node v24.13.0 / pnpm 11.21.0）。

## 目录结构

```
src/
  api/         # slimapi 客户端（endpoints/protocol/health/errorCopy）
  composables/ # useSessionList / useMessages / useTokenStream / usePendingCards / useCatalogs / useControlSse
  components/  # MessageView / MessageInput / SessionList / PendingCards / AgentCommandPicker ...
  views/       # HomeView（启动状态机+SSE 接线）
  markdown/    # 安全渲染器（renderer.ts）
  sse/         # SSE 解析器（parse.ts）+ 控制面连接（connect.ts）
```

## 文档

| 文档 | 内容 |
|---|---|
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | 部署与运维（serve 配置、发布流程、验收清单、故障排查） |
| [docs/HANDOFF.md](docs/HANDOFF.md) | 开发交接（决策记录 D1–D9、源码级事实、M0–M3 执行与评审记录） |
| [docs/mvp-plan.md](docs/mvp-plan.md) | MVP 方案（架构 E3、风险表 R1–R10、双模设计 §6.2） |
| [docs/m3-acceptance.md](docs/m3-acceptance.md) | 生产流量验收记录（合法集/省流画像） |

# oc-webui 部署与运维

生产形态：单机静态部署——`pnpm build` 产物 `dist/` 由 tailscale serve 直接挂载，无应用服务器、无 Node 常驻进程。

- **服务器**：mar-ubuntu（tailnet 节点，tailscale 版本见 §8）
- **入口**：`https://mar-ubuntu.taild4b3b5.ts.net/`（仅 tailnet 内设备可达）
- **上游**：oc-slimapi（`127.0.0.1:4097`，监听 0.0.0.0——稳态勿改）；opencode 本体 `127.0.0.1:4096`（loopback）

## 1. 架构与路由（拓扑现状）

双入口并行（2026-08-17 起）——tailnet 路径与 LAN 路径互不干扰：

```
【tailnet 入口】
浏览器（tailnet 设备）
  └─ https://mar-ubuntu.taild4b3b5.ts.net/（tailscale serve :443，LE 证书自动管理）
       ├─ /            → dist/（静态文件）
       ├─ /slimapi     → http://127.0.0.1:4097/slimapi
       ├─ /session     → http://127.0.0.1:4097/session     ┐
       ├─ /question    → http://127.0.0.1:4097/question    │ 遗留 mount·结构性不命中：UI v4-only，
       └─ /permission  → http://127.0.0.1:4097/permission  ┘ 恒带 /slimapi 前缀，三条永不被命中

【LAN 入口（纯局域网，不经 tailscale）】
浏览器（192.168.3.0/24，如 192.168.3.3）
  └─ https://192.168.3.197:14095（caddy，bind 192.168.3.197，tls internal 自签）
        ├─ /slimapi → 127.0.0.1:4097（flush_interval -1 保 SSE）
        ├─ /session /question /permission → 127.0.0.1:4097   ┄ 遗留 mount·结构性不命中，同 tailnet 侧
        ├─ /file/*     → 404（D9 屏蔽与 serve 路径一致）
       └─ /           → /var/www/oc-webui 静态（encode zstd gzip）
```

- **caddy 关键配置**（/etc/caddy/Caddyfile）：`bind 192.168.3.197`（必带——caddy 默认绑通配 :443 会与 tailscale 的 443 冲突）；自签证书首次访问需浏览器点一次例外（彻底消警：把 `/var/lib/caddy/pki/ca.crt` 导入客户端信任库）。
- **/var/www/oc-webui** 归属 mar:mar——内容已改为指向仓库 `dist/` 的符号链接集（2026-08-21 起：`index.html`/`assets`/`favicon.svg`/`icons.svg` 四条 symlink，`pnpm build` 后两入口自动同步，无需 rsync）。前置条件：`/home/mar` 已加 `o+x` 穿越位（`chmod o+x /home/mar`，仅路径穿越不可列目录）——否则 caddy 用户解析 symlink 返回 403。重建链接（**先删后建**——若目标已被实文件/实目录覆盖，`ln -sf` 会解引用进目录内部创建子链接而非替换条目，必须先 rm）：`cd /var/www/oc-webui && for f in index.html assets favicon.svg icons.svg; do rm -rf "$f" && ln -s ~/personal_projects/oc-webui/dist/$f $f; done`。
- 共 5 条 mount（M0 验收基线）。**`/file` 刻意不挂载**（D9 决策：文件端点屏蔽，落静态 handler 404）——`/file/` 返回 404 是预期行为，不是故障。
- **[TODO-ops] `/session` `/question` `/permission` 三条 mount 移除待办**（F-036 删除依据已成立）：客户端现为 **v4-only**（`src/api/transport.ts` 固定 `?v=4`），全部请求恒带 `/slimapi` 前缀，这三条 mount 结构上永不被命中。实际移除属 **tailscale 运维操作、非本仓职责**（`tailscale serve --https=... off --set-path=/session` 等），本文档只记录事实不动 serve 存量配置。
- 历史实证（已过时，仅作脚注）：2026-08-17 时 slimapi 3.0.0 v3-only，UI 经 versions 裸探测自动判 v3 运行，Chrome 端到端冒烟全绿；现生产已 v4-only（2026-08-23 实测，现状见 §8）。
- stunnel 14096/14097 端口与本部署无关（遗留）。

## 2. 首次部署（从零复现）

前提：已装 tailscale 并 `tailscale up` 加入 tailnet；Node ≥ 24 + pnpm ≥ 11；oc-slimapi 已在 4097 运行。

```bash
git clone https://git.vectory.cn:18443/mfreceiver/oc-webui.git ~/personal_projects/oc-webui
cd ~/personal_projects/oc-webui
pnpm install
pnpm build          # vue-tsc -b + vite build → dist/

# 配置 serve（5 条，增量写入，幂等可重复执行；其中 /session /question /permission
# 三条为遗留 mount·结构性不命中（见 §1 [TODO-ops]），新部署可不配置这三条）
tailscale serve --bg --set-path=/           ~/personal_projects/oc-webui/dist
tailscale serve --bg --set-path=/slimapi    http://127.0.0.1:4097/slimapi
tailscale serve --bg --set-path=/session    http://127.0.0.1:4097/session    # 遗留·结构性不命中
tailscale serve --bg --set-path=/question   http://127.0.0.1:4097/question   # 同上
tailscale serve --bg --set-path=/permission http://127.0.0.1:4097/permission # 同上
```

注意：

- proxy target 自带路径前缀（`/slimapi` → `.../slimapi`）——tailscale 剥离 mount 前缀后由 target 路径拼回，**两条缺一不可**。
- 证书由 tailscale 自动向 Let's Encrypt 申请（R7：若申请失败，停下排查，勿降级方案）。
- serve 配置持久化于 tailscaled，重启服务不丢失（已验证）。

## 3. 日常发布

```bash
cd ~/personal_projects/oc-webui
git pull
pnpm build
# 双入口均消费 dist/：tailnet 入口 serve 直接挂载；
# LAN 入口 /var/www/oc-webui 为 dist/ 的符号链接集（见 §1）——构建完成两处即时生效
```

tailnet 入口：serve 挂载的是 `dist/` **目录**而非快照，构建完成即生效，无需 reload/重启。资源文件名带 hash，浏览器刷新自动取新版本。LAN 入口：`/var/www/oc-webui` 符号链接穿透到 `dist/`，同样即时生效（历史方案 rsync 已废弃，2026-08-21 起）。

**发布纪律（F-037，2026-08-21 补）**：release commit 应打对应 tag（`v<major.minor.patch>`，与 package.json 版本一致；历史 tag 见 `git tag -l 'v*'`）——版本线自 4.1.0 起已遵循；早期（≤4.0.x）未逐版打 tag 属历史事实，不回补。

**回滚**：`git checkout <旧提交> && pnpm build`——双入口经 dist/ 即时生效（LAN 为符号链接，无需 rsync）。

## 4. 验收清单（每次发布后）

```bash
ORIGIN=https://mar-ubuntu.taild4b3b5.ts.net
LAN=https://192.168.3.197:14095
curl -s -o /dev/null -w "root:%{http_code} "  $ORIGIN/                       # 期望 200
curl -s -o /dev/null -w "file:%{http_code} "  $ORIGIN/file/                  # 期望 404（屏蔽生效）
curl -s -H "X-Slimapi-Version: 4" -o /dev/null -w "health:%{http_code}\n" \
  $ORIGIN/slimapi/health                                                     # 期望 200
curl -s $ORIGIN/ | rg -o 'index-[^"]+\.js'                                   # 与 dist/assets/ 一致
# LAN 入口（caddy，-k 跳过自签校验）
curl -sk -o /dev/null -w "lan-root:%{http_code} "  $LAN/                     # 期望 200
curl -sk -o /dev/null -w "lan-file:%{http_code} "  $LAN/file/                # 期望 404
curl -sk -H "X-Slimapi-Version: 4" -o /dev/null -w "lan-health:%{http_code}\n" "$LAN/slimapi/health"  # 期望 200
# 上游 v4-only 核验（两入口共用同一 slimapi）
curl -s $ORIGIN/slimapi/versions | rg -o '"current":4,"available":\[4\]'     # 期望命中
```

版本探测（UI v4-only 依据：CLIENT_SUPPORTED_WIRE=[4]，恒带 `/slimapi` 前缀）：

```bash
curl -s $ORIGIN/slimapi/versions
# {"current":4,"available":[4],"capabilities":{…v4 能力集…},"sidecarVersion":"4.11.1"}
# current=4、available=[4] → 无版本协商空间，任一端偏离 v4 即 unsupported_version
```

`tailscale serve status` 可看挂载概览；`--json` 的结构随版本变化，**以功能探测为准**。

## 5. 监控与日志

UI 自身无服务端日志。流量侧观测用 slimapi 访问日志：

- **路径**：`~/.config/oc-slimapi/logs/access-YYYY-MM-DD.jsonl`（v2.0.0+；旧路径 `oc-slimapi/logs/` 为历史遗留）
- **过滤**：每条请求带 `client`/`clientVer` 字段（UI 发送 `X-Client-Name: oc-webui`+`X-Client-Version`），按 `client=="oc-webui"` 过滤即得 UI 流量画像。

```bash
# 例：今日 UI 请求按 bucket 汇总
python3 -c "
import json
from collections import Counter
rows=[json.loads(l) for l in open('$HOME/.config/oc-slimapi/logs/access-$(date +%F).jsonl') if l.strip()]
ui=[r for r in rows if r.get('client')=='oc-webui']
print(Counter(r['bucket'] for r in ui), f'{sum(r[\"downOut\"] for r in ui)/1024:.1f}KB down')
"
```

**异常信号**（见 docs/archive/mvp-plan.md §9 合法集，已归档）：UI 流量中出现 `/file` 或 `session/*/command` 写请求即为异常——正常流量只应包含 health/versions/directories/agent/command(仅 GET)/questions/permissions/sessions(+status)/messages(+full)/events(SSE)/stream(SSE)/prompt_async/abort/q·p 应答。

## 6. 故障排查

| 症状 | 排查 |
|---|---|
| 页面 200 但启动报「版本引导」类错误 | `curl -s -H "X-Slimapi-Version: 4" $ORIGIN/slimapi/health` 检查 slimapi 存活；生产 v4-only（versions 需 `current=4`）——不带版本头探测得 `{"code":"unsupported_version","supported":[4]}` 属正常协议行为，UI 侧报此错则两端版本错配（UI 恒发 v4，slimapi `available` 须含 4） |
| 页面打不开（超时/DNS） | 设备是否 `tailscale up`；`tailscale status` 看 mar-ubuntu 在线状态 |
| 证书错误 | `tailscale status`/`journalctl -u tailscaled`；证书由 tailscale 自动管理（R7：失败停下排查，勿降级） |
| API 400 `unsupported_version` | 正常协议行为（不带版本头才 400，返回 `{"code":"unsupported_version","supported":[4]}`），若 UI 触发则升级 UI |
| `/file/` 404 | 预期行为（D9 屏蔽），非故障 |
| 改动 serve 后行为怪异 | `tailscale serve status` 核对 5 条 mount；必要时 `tailscale serve reset` 后按 §2 重配（reset 清空全部，谨慎） |
| 需重启 tailscaled | 本机 sudo 需交互密码：`sudo systemctl restart tailscaled`（人工执行）；serve 配置持久，重启不丢 |

## 7. 变更拓扑时的联动项

- **启用 /file（未来）**：加 `tailscale serve --bg --set-path=/file http://127.0.0.1:4097/file` **之外**，还需：解除 renderer `/file` 前缀拒（src/markdown/renderer.ts L3）、docs/archive/mvp-plan.md §9 合法集修订（已归档）、前置安全评审。
- **slimapi 端口变更**：5 条 proxy mount 全部重配；slimapi 监听 0.0.0.0:4097 为稳态约定，勿单方改动。
- **UI 协议版本升级**：同步修改 `src/api/transport.ts` 的 selector、`src/api/bootstrap.ts` 的服务断言与 `src/api/contracts`/`codecs`（早期版本协商设计见 docs/archive/mvp-plan.md §6.2，已归档）。

## 8. 环境事实速查

| 项 | 值 |
|---|---|
| tailnet | taild4b3b5.ts.net |
| tailscale | 1.98.4（tailscaled 系统 service） |
| Node / pnpm | v24.13.0 / 11.21.0 |
| slimapi | v4-only（sidecar 4.11.1），`0.0.0.0:4097`（生产 current=4，available=[4]）——2026-08-23 实测，核验命令：`curl -s http://127.0.0.1:4097/slimapi/versions` |
| caddy（LAN 入口） | 2.6.2（apt），`/etc/caddy/Caddyfile`，bind `192.168.3.197:14095`（自签），根 `/var/www/oc-webui`（mar:mar） |
| opencode | `127.0.0.1:4096` loopback |
| git remote | vectory `https://git.vectory.cn:18443/mfreceiver/oc-webui.git`（唯一 remote） |
| bundle 体积 | ~226KB gzip（预算 300KB，docs/archive/mvp-plan.md §8，已归档） |

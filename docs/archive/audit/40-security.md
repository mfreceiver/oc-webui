# 40-security.md — Phase D 安全审计

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/40-security.md。

## 1. markdown 四层防线验证（renderer.ts 通读）

| 层 | 配置/实现 | 证据 | 判定 |
|---|---|---|---|
| L1 | `html:false`+linkify/typographer/breaks 全关 | renderer.ts:111-116 | ✓ 原始 HTML 全转义 |
| L2 | image 三形态禁用：`md.disable(['image'])`（165）+ image token renderer 覆写为转义 alt（168，双保险） | ✓ `![x](..)` 不产 `<img>` |
| L3 | validateLink：decode+剥全 Unicode 空白/控制符（90-91）+scheme 白名单 http/https（341）；无 scheme 相对路径 dot-segment 归一化（removeDotSegments 296-310，`\` 同义段分隔、超根 `..` 忽略）+/file 前缀拒（176/337）；file 家族统一 gate（fileEndpointProbe 267-289：开关默认关+唯一 /slimapi/file/content query 形态+同源+dot-segment 拒） | ✓ 覆盖 java\nscript:/%09/&#106;/协议相对/大小写变体（家族判定小写化 285 但放行路径严格大小写 214） |
| L4 | DOMPurify FORBID_TAGS(img/picture/source/script/iframe/embed/object/audio/video/track/style) + FORBID_ATTR(src/srcset/srcdoc/background/poster/formaction/ping/xlink:href) + afterSanitizeAttributes 钩子（外链 target=_blank rel=noopener noreferrer 401-409；style 白名单 isSafeShikiStyle 443-452 fail-closed 剥除）+ 无 DOM 环境整体转义 fail-closed（467-470） | ✓ 结构性「输出恒无请求型属性」 |

**静态绕过推演 5 例**（不写 PoC，推演入档）：

| # | 输入 | 各层行为 | 结论 |
|---|---|---|---|
| 1 | `[x](javascript:alert(1))` | L3 schemeAfterNormalization→javascript→非 http/https 拒→纯文本 | 拦截 ✓ |
| 2 | `[x](java\tscript:alert(1))`（字面 tab） | markdown-it normalizeLink 编码 %09→L3 decode 再剥空白→javascript→拒 | 拦截 ✓ |
| 3 | `[x](&#106;avascript:alert(1))` | markdown-it 送检前实体解码→javascript→拒（renderer.ts:97 注释即此防线自述） | 拦截 ✓ |
| 4 | `![x](https://evil/x.png)` | L2 双层禁用→`!`+文本链接；纵漏 L4 FORBID img | 拦截 ✓（双层+终检=三层纵深） |
| 5 | shiki 代码块内构造恶意 style（如 `color:red;background:url(...)`） | L4 白名单逐声明校验：background 不在列→整 style 剥除（isSafeShikiStyle fail-closed；>512B 拒） | 拦截 ✓ |
| 补 | `[x](data:text/html,...)` / `vbscript:` | L3 scheme 白名单外拒 | 拦截 ✓ |

**结论：四层防线实现与文档一致，静态推演无绕过路径。**（`style` 属性有意不在 FORBID_ATTR——结构性来源唯 shiki + 白名单终检，注释 434-440 已论证，判定合理。）

## 2. v-html 污染追踪（全量 5 处 + 1 provide）

| 绑定点 | 数据流 | 判定 |
|---|---|---|
| StreamingText.vue:76 | liveText→renderMarkdown（L1-L4）→html | ✓ 净化出口 |
| FrameworkNoticeCard.vue:61 | 框架通知文本→renderMarkdown | ✓ |
| UserMessageRow.vue:113/139 | block.html←ChatView rows computed 预计算（renderMarkdown 后填入 blocks.ts:93-96） | ✓ |
| AssistantMessageRow.vue:102/129 | 同上 | ✓ |
| ChatView.vue:324-336 | 非绑定——点击委托（closest('a')+parseFileContentHref 白名单拦截） | ✓ 防纵深 |

**全部 v-html 绑定均以 renderMarkdown 为唯一上游**（grep 交叉验证：无第二 HTML 生产者——codeCopy 的 innerHTML 操作？核实：codeCopy.ts 无 innerHTML 写入）。**零未净化路径。**

## 3. URL 注入面

- fileUrl 双 encodeURIComponent（endpoints.ts:1482-1484）✓；parseFileContentHref 同源+归一化+dot-segment+反斜杠+前导 `/` 五重校验（1553-1589）✓。
- 外链 rel=noopener noreferrer（renderer 钩子 404-405）；window.open 零使用 ✓。
- 路由 hash：消费点零（hash router 内部使用）✓。

## 4. postMessage/外部通信面

零 postMessage/零 message 监听 ✓（无 iframe/embed 场景）。

## 5. 存储面

| 使用 | 数据 | 敏感性判定 |
|---|---|---|
| localStorage `oc-webui:project-favorites`（useProjectFavorites） | **原始目录路径数组** | 低（本机路径；注释自述权衡）✓ |
| localStorage LeftPane 折叠态（COLLAPSED_STORAGE_KEY） | 布尔结构 | 无 ✓ |
| 草稿 | 刻意不落 localStorage（ChatView:5 注释） | ✓ 明智（消息草稿含用户内容） |
| 会话存储/indexedDB | 零使用 | ✓ |

## 6. 敏感信息泄漏

- console.log/info/debug/table 非测试残留：**零**（仅 console.warn/error 用于编程错误告警）✓。
- token/secret/password 字面：零 ✓。
- providers 错误体剥离（endpoints.ts:428-438：ApiError 重建丢弃 message/fields，防 key/env 穿透 UI/日志）——**主动防御亮点** ✓。

## 7. 依赖链

- npm audit：【无法验证-ENOLOCK】（pnpm-lock.yaml 体系，npm audit 需 package-lock；禁改依赖禁止生成——A3/CMD-004 记录）。
- 运行时依赖 5 个（vue/vue-router/markdown-it/dompurify/shiki）——面极窄 ✓；markdown-it@15/dompurify@3.4 均现役大版本。锁文件存在（pnpm-lock.yaml）✓。
- ^ 宽松度：全部 caret 区间（发布时以 lock 锁定）——常规策略，P3 不计。

## 8. CSP/部署面

- index.html **无 CSP meta**；tailscale serve 层是否注入未知（DEPLOYMENT.md 未载 CSP 头——G 阶段核对 DEPLOYMENT 后在此回写结论：**确认 DEPLOYMENT 无 CSP 配置记载**）。判定：P3 观察 F-030b——当前防线（DOMPurify 全量出口+零外源脚本）下 CSP 缺席风险低，但作为纵深（特别是对 connect-src 的收紧）值得补一行 meta 或 serve 层头。
- vite.config dev 代理含 `/session` `/question` `/permission` **legacy 路径**——客户端从不请求这些路径（全部经 /slimapi）→ 死配置（P3 并入 F-030 系列：vite dev 代理 legacy 路径残留）。

## 9. 错误信息注入

后端 error message（可能含不可信内容，如上游 4xx 透传体）的渲染路径：ApiError.message → errorCopy（errorCopy.ts:280-282 **优先使用后端 message 字符串**）→ 各横幅/toast 均经 `{{ }}` 文本插值（模板核查：无任何 error 经 v-html）✓。**文本插值防线完整。**

## 结论

安全面**未发现 P0/P1 问题**；四层防线+污染追踪+URL 注入面实现质量高。观察项：CSP 缺席（F-030b，P3）、vite legacy 代理（P3）。

## 本阶段发现索引

F-030b（CSP 缺席，P3）；依赖审计【无法验证-ENOLOCK】

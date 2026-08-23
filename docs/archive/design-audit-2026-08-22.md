# OC-WebUI 设计体系审计报告（第二轮）

> **[ARCHIVED @ 2026-08-23]** 整改 ~85%：①-⑥⑧⑨⑩ 已落地；余 ⑦ time.ts formatCompactRelative 英文单位、⑪ style.css 两条 body 抗锯齿规则并存（P3 随手级）——未竟项已转记 docs/HANDOFF.md。原路径 docs/design-audit-2026-08-22.md。
> 2026-08-22 · 五维并行探索（令牌体系与主题架构 / 字体排印 / 颜色与对比度 / 组件样式重复与硬编码 / i18n 文案）+ 编排者逐项复核。
> 本轮为 design-audit.md（2026-08-20，B1-B6 整改前基线）之后的全量复审；上轮 P0 项（--vp-* 旧变量、焦点系统、Markdown 视觉层、四套模态）已确认整改到位，不在本轮清单。

## 总体结论

该项目的**设计体系纪律性很强、令牌化程度很高**（字号令牌化率约 96%，font-weight/line-height/z-index/border-radius 接近 100%，38 个 Vue 文件中颜色硬编码字面量仅 2 处），语义化命名完整（Material 3 风格角色命名，无 `--blue-500` 式原始色阶混入）。但存在 **1 个功能性缺陷**（Shiki 代码高亮双主题变量无解析 CSS，高亮颜色疑似整体失效）、**1 个架构空转**（三套主题块中的显式深色块不可达——没有任何主题切换器）、**2 个组件整体游离于令牌体系之外**（PermissionCard/QuestionCard，是 bare-px 清扫的漏网文件）、以及**若干对比度不达标组合**。i18n 方面为纯中文硬编码、无任何国际化基建。

## 一、定义清单与来源（资产盘点）

### 1.1 样式文件与定义处

| 文件 | 规模 | 角色 |
|---|---|---|
| `src/style.css` | 474 行 | 唯一令牌源：49 颜色令牌 × 3 主题块 + 58 非颜色令牌 + 全局基础样式 |
| `src/styles/markdown.css` | 136 行 | Markdown 渲染专用（颜色 100% 走令牌，尺寸有少量硬编码） |
| 38 个 `.vue` SFC `<style scoped>` | — | 组件层，含少量局部变量（`--file-title-*`、`--context-kv-*` 等，均与全局不冲突） |
| `src/composables/useDirectoryColor.ts:7-24` | 16 色 | 目录 hash 色板（djb2），TS 常量，**不入 CSS 令牌体系，浅深主题共用** |

### 1.2 颜色令牌（49 个 × 3 主题块，`src/style.css`）

- **浅色块** `:root, :root[data-theme='light']`（10-76 行）：`--primary #3b5cf6`、`--bg #fafafa`、`--surface #ffffff`、`--on-surface-variant #5c5c5c`（muted）、`--error #b82d35`、`--state-success/info/warning-fg`、`--diff-*-fg` 四色、`--outline #808080`、`--outline-variant` 等
- **显式深色块** `:root[data-theme='dark']`（78-136 行）：`--primary #8fa3f8`、`--bg #080808`、`--surface #161616`、`--on-surface-variant #aeaeae`、`--error #f17471` 等
- **系统深色块** `@media (prefers-color-scheme: dark)`（143-209 行）：与显式深色块**逐行同值**

三块之间 49 个变量名完全对齐，**无"某主题漏定义导致回退浅色值"的缺口**——light/dark 覆盖在令牌层面是完整的。

### 1.3 非颜色令牌（58 个，`:root` 主题无关，218-294 行）

| 类别 | 令牌与值 |
|---|---|
| 字体族 | `--font-sans`（系统栈+PingFang SC/微软雅黑 CJK fallback）、`--font-mono`（ui-monospace+Noto Sans Mono CJK SC fallback） |
| 字号 | `--fs-caption 11 / small 12 / code 13 / body 14 / title 16 / large 20px / display clamp(2.5rem,8vw,7rem)` |
| 字重 | `--fw-regular 400 / medium 500 / semibold 600 / bold 700` |
| 行高 | `--lh-none 1 / tight 1.25 / body 1.55 / prose 1.6` |
| 字距 | `--ls-label 0.02em`（全库唯一值） |
| 间距 | `--sp-0…8`（2/4/8/12/16/20/24/32px）+ `--chat-measure 1080px` |
| 圆角 | `--r-xs 4 / sm 6 / md 8 / lg 10 / xl 12px / pill 999px` |
| 图标 | `--icon-xs 14 / sm 18 / md 24px` |
| 阴影 | `--elev-1/2` + `--shadow-menu/popover/modal`（两套刻度并存） |
| z-index | 内容阶梯 0/1/10/20/30/40/41 + 浮层 1200/1300/1400 |
| 动效 | `--dur-fast 120ms / dur-base 200ms / ease-out cubic-bezier(0.2,0,0,1)` |
| 其他 | `--opacity-disabled 0.45 / muted 0.65`、`--focus-ring-color`、`--scrim` |

### 1.4 主题架构

三套主题 = 2 种视觉模式 × 3 份定义副本，纯 CSS 声明式（`color-scheme` + 令牌重定义），优先级靠选择器特异性（`[data-theme]` 恒压 media 查询）。运行时注入类局部变量（`--spin-tint`、`--session-selected`、`--composer-accent`、`--message-directory-color` 等 9 个）均有 `var()` 回退，无透明风险。

## 二、复核确认的问题清单（按严重度排序）

### P0 — 功能性缺陷

**① Shiki 代码高亮双主题变量无解析 CSS，高亮颜色疑似整体失效。**
`src/markdown/renderer.ts:194` 设置 `defaultColor: false`，Shiki 因此只输出 `--shiki-light/--shiki-dark` CSS 变量而不输出 `color` 属性；但全库（style.css、markdown.css、所有 .vue、index.html）**没有任何规则消费 `var(--shiki-*)`**。结果是两种主题下代码块 token 颜色都退化为继承色（单色代码）。`renderer.ts:488` 的白名单允许该变量形态，说明解析层本在预期内但缺失。
**建议**：补两条解析规则（`[data-theme='dark']` 与 `@media (prefers-color-scheme: dark)` 各一条，浅色走默认），并加运行时冒烟验证。

### P1 — 架构问题

**② 主题切换器不存在，显式深色块是不可达代码。**
全仓无任何 JS 写入 `data-theme`（main.ts/App.vue/MainShell/composables 均无）。当前暗色只能靠 `prefers-color-scheme` 生效；`[data-theme='dark']` 块（58 行）与系统深色块人工保持同值（4 处注释 + 测试锁定），但无消费者。
**建议**：要么补一个极简切换器（写 `data-theme` + localStorage 持久化，三块令牌架构已经为此准备好了），要么删显式块、仅留 media 块，消除双副本同步成本。

**③ 目录色板 16 色在浅色主题下作前景色时对比度全军覆没。**
色板浅深共用、无暗色变体。作为背景/色条时安全（实测文字 on 色板 20% 混合底 CR 11-16，通过）；但作为**前景**时：
- `ContextTab.vue:487` 色板色直接作 todo ✓ 字符文字色（14px 加粗）：浅色主题下 16/16 色 CR 1.77-3.68，全部低于 4.5:1（最差 `#F4B942` 仅 1.77）；深色下 16/16 全过
- `SessionRow.vue:171` 色板色作 IconChat 图标色：浅色下 11/16 色低于图形件 3:1 要求

**建议**：色板仅作背景/装饰，或为浅色主题提供混黑 30-40% 的前景变体；现成的 `accentForeground()`（useDirectoryColor.ts:77，按 WCAG 择优前景）就是为此设计的，但目前**零消费者**。

### P2 — 对比度不达标（令牌误用）

**④ `--outline`（边框令牌）被用作正文文字色。** `ToolCardShell.vue:205` `.tool-card__status--pending` 用 `color: var(--outline)`（#808080）配 `background: var(--surface-c-high)`：浅色 CR 3.40、深色仅 2.75（11px caption 需 4.5:1）。`FilesTab.vue:315` 面包屑分隔符同样继承 outline。
**建议**：改 `--on-surface-variant`（同场景其他状态均用它，浅 6.4/深 8.1 达标）。

**⑤ 发送按钮"恒白"决策的可及性代价（有意决策，如实记录）。** `--composer-on-accent: #ffffff` 三块均为白（注释"发送图标依用户要求恒为白色"，commit 9fe5d8b）。当 `--composer-accent` 设为目录色时 12/16 色白图标 <3:1，深色主题默认 primary `#8fa3f8` 上白色仅 2.40。这是明确记录的产品决策，但 hover 混黑公式（`mix 85%, black`）对亮黄/亮青系仍不达标，且 `accentForeground()` 替代方案就在旁边未接入。**建议**：至少为 hover/active 态接入 accentForeground 或将深色默认 accent 换深色 primary；保持"恒白"的话在注释中补记对比度取舍。
（复核修正：停止按钮实际用 `color: var(--on-error)`，深色 #0f1a4e on #f17471 = 5.85，**达标**，探索代理的疑虑不成立。）

### P3 — 游离于令牌体系的组件

**⑥ PermissionCard 与 QuestionCard 整族硬编码 + 互相复制（bare-px 清扫漏网，git log 证实两文件未进 B3 改动清单）。**
- PermissionCard 16 处、QuestionCard 15 处 rem 系硬编码间距（`0.75rem/0.5rem/0.4rem…`），两处 `height: 36px` 按钮；全库其余 35 个 .vue 间距零硬编码
- 两文件间 `.btn-primary`/`.btn-danger` **逐字节相同**（仅 token 与颜色令牌不同），卡壳/badge/actions/error 行约 10 个样式块成对复制
- 二者也是仅有的两个未接 `ToolCardShell` 的问询类卡片（PartCards/SubAgentCard/FrameworkNoticeCard/ExpandCard 均已接壳）
- **建议**：补令牌化（0.75rem→`--sp-3`、0.5rem→`--sp-2` 等），并抽共享的问询卡基础层或接壳

### P4 — i18n / 文案

**⑦ 纯中文硬编码单语言 UI，无任何 i18n 基建。** package.json 无 i18n 依赖；文案分布：template 可见文本约 45%、TS 常量约 40%（含集中式错误文案层 `errorCopy.ts`——唯一的文案抽象，注释自述"固定 zh-CN"）、placeholder/title/aria-label 属性约 15%（73 处静态 + 10 处动态）。`index.html lang="zh-CN"` 与实际一致。具体瑕疵：
- `time.ts` **同文件双语**：`formatRelativeTime` 输出"刚刚/N 分钟前"，`formatCompactRelative` 输出 `Ns/Nm/Nh/Nd` 英文单位
- `ContextTab.vue:44`/`UsageRing.vue:34` 千分位用 `en-US`，与中文界面混用
- `ProviderErrorCard.vue:84` `<dt>Provider</dt>` 与相邻 `<dt>模型</dt>` 同列表中英混排
- **建议**：若维持单语言，至少统一 time.ts 双套相对时间与 Intl locale 为 zh-CN，消除同屏混排；若要国际化，errorCopy.ts 模式（集中文案层）是现成的扩展起点，需同时覆盖三类位置与 Intl 调用

### P5 — 死代码与冗余

**⑧ 死令牌 6 个**（复核 grep 确认零消费者）：`--z-sticky`、`--state-slim-fg`、`--inverse-surface`、`--inverse-primary`（成对死亡）、`--opacity-muted`、`--diff-untracked-fg`。注意 `--fs-code` 有 12 个消费者**不是**死令牌，但 `style.css:392` 的 `code,pre { font-size: 13px }` 硬编码了它的值，同值两处维护。**建议**：删或消费；392 行改 `var(--fs-code)`。

**⑨ 重复样式模式**（按收益排序）：

| 模式 | 出现处 | 建议 |
|---|---|---|
| 错误横幅（6 条声明相同） | ProviderErrorCard:92 / StatusSlot:214 / ChatMessageList:528 / MainShell(startup__error) | 抽全局 `.banner-error` |
| 迷你文字按钮 | 同上三家 | 抽共享类 |
| 单行省略三件套 | 23 处 / 16 文件 | 抽 `.truncate` 工具类 |
| `transition: transform 200ms ease-out` | ToolCardShell:219 / MainShell:1692 / DiffTab:385 | 换 `var(--dur-base) var(--ease-out)`——注意裸 `ease-out` 关键字与令牌的 cubic-bezier 曲线**不同**，目前散装动效里两种"ease-out"并存 |
| ActionsMenu 私有 spinner（463-479） | 全局已有 `.spinner` | 换全局类 |
| MainShell 状态横幅三胞胎（1753-1782） | 仅边框实/虚线之差 | 合并基类 |

**⑩ 其余散装硬编码**：`markdown.css:45` 行内 code `12px`（=`--fs-small` 同值未走令牌；且行内 12px 与块级 13px 相差 1px，视觉近随机）；`RecentSessionsSection.vue:457` `margin: 0 0 var(--sp-1) 30px` 混合字面量；`MainShell.vue:1438` `opacity: 0.5`（已有 `--opacity-disabled 0.45`）；11/12/13/14 四连号字号档的 1px 邻近问题（caption/small/code/body 语义边界大于视觉边界，可接受但值得留意）。

**⑪ 抗锯齿自相矛盾**：`style.css:347` `html { -webkit-font-smoothing: antialiased }` 无条件全局生效，使 B2 注释声称的"浅色保持默认渲染、仅暗色抗锯齿"（138-147 行两条 body 规则）沦为冗余死规则。**建议**：二选一——删 html 级规则兑现 B2 意图，或删两条 body 冗余规则并更新注释。

**⑫ 轻微代际并存**（非混乱，有维护成本）：表面体系三代命名（`--surface-container-high`/`--surface-c-*` 阶梯/`--surface-raised` 别名）已用别名令牌缝合；两套阴影前缀（`--elev-*` 与 `--shadow-*`）层级靠注释约定；`SessionRow.vue:88` 的 `${hash}2E` 字符串拼接 alpha 绕过 color-mix。属可留待渐进收敛项。

## 三、健康面（无需整改，实测达标）

正文/muted/on-container 全组合 CR 5.2-19.2 达标；全部 on-XXX-container 配对 4.9-15.0；outline 作**边框**用 3:1 达标（仅作文字色时出问题，见④）；toast 反色 17+；用户气泡色板 20% 混合底上文字 CR 11-16；diff 四色 4.55-5.75（added/deleted 贴线但过）；`accentForeground` 候选 `#1d2530` 全色板 4.19-8.73（若接入即达标）；z-index 14 处 100% 令牌化、无裸数字；模板静态 `style="..."` 零处、17 处 `:style` 绑定全部为动态必需；无孤儿样式类；CSP 无外链字体。

## 建议处置优先级

1. **立即**：① Shiki 解析 CSS（功能性 bug）→ ④ pending 状态改 `--on-surface-variant`（两行改动）→ ⑧ style.css:392 走令牌
2. **短期**：③⑥ 色板前景浅色变体 / PermissionCard+QuestionCard 补刀清扫 → ⑨ truncate/banner 抽类
3. **决策项**：② 主题切换器做不做（决定 58 行显式深色块去留）→ ⑤ 发送按钮恒白 vs accentForeground → ⑦ i18n 是否立项（不立项也建议先统一 time.ts/Intl 的 locale）
4. **随手**：死令牌 6 个、⑩⑪ 散装项

## 用户决策记录（2026-08-22）

- 整改范围：**全做**（含决策项）
- 主题架构（②）：**全面整理**（补切换器 + 激活显式深色块）
- ⑤：发送按钮 hover/active 接入 accentForeground，图标恒白本体保留
- ⑦：先统一 locale 为 zh-CN；完整 i18n 立项由方案批次承载
- 流程：方案落盘 → fixer-sgpt 整体完善 → oracle 美学整体规划 → 定稿报审

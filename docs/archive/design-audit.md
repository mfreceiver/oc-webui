# OC-WebUI 界面整体设计审计报告

> **[ARCHIVED @ 2026-08-23]** 已执行完毕，已被 design-audit-2026-08-22 替代，历史细节见 git log。原路径 docs/design-audit.md。
> 2026-08-20 · 三路并行只读审计汇总（des-1 主题与色彩 / des-2 控件样式 / des-3 字体与 Markdown）+ rev-1（rev-sgpt）审阅修订
> 审计代码基线 86f5718；当前 release HEAD e59c93d（v4.3.1）。暗色主题为主，仿微信/ocdroid 三栏布局。

## 一、总体结论

**基础盘已成，断层在旧组件与浮层。** 设计 token 层（4px 间距网格、`--r-*` 圆角、两档 elevation、全局 spinner、system-ui+中文字体栈）是当前最稳的一层；聊天核心区（Composer、会话行、文件列表）层级清晰。三路审计共同指向四个系统性缺口：

1. **PermissionCard/QuestionCard 是「旧 UI 活化石」**——三路全部命中：引用未定义的 `--vp-*`/`--warn` 旧变量回退浅色硬编码（深色下选中态对比度仅 **1.1:1**，P0 可读性破坏）；混用 `0.75/0.8/0.85rem` 碎字号（12/12.8/13.6px）脱节 token 体系；裸 `monospace` 绕开 `--font-mono`；按钮无规格。
2. **焦点系统缺失**——Composer 无 `:focus-within` 焦点态、StopConfirmDialog 无打开聚焦与 Tab 圈闭（键盘可穿透到被遮罩背景）、大量可点元素只有 hover 无 `:focus-visible`。
3. **Markdown 视觉层几乎未实现**——渲染管线能力完整（Shiki 六语言高亮、禁 HTML、外链安全）且安全性强，但标题/引用/列表/表格/链接/水平线全部回退浏览器默认样式，复杂回答排版失控；流式终态缺 `overflow-wrap`，长 URL/命令行可能撑破消息区。
4. **模态与浮层是四套系统**——遮罩 `.32/.45` 两档、面板 surface/surface-c-high 混用、圆角 10/12/14 各写各的、z-index `40/70/1200/1300` 无语义层级（菜单可能压在模态之上）。

---

## 二、交叉问题清单（按综合优先级）

### P0 — 破坏可读性/可用性

| # | 问题 | 位置 | 来源 |
|---|---|---|---|
| 1 | 权限/问题卡旧 `--vp-*` 体系：深色下 `#eef` 选中底+继承白字对比度 1.1:1；`--vp-border,#ccc`/`--vp-accent,#369`/不存在的 `--warn` 回退 | `src/components/PermissionCard.vue:128-218`、`src/components/QuestionCard.vue:159-251` | des-1+des-2+des-3 |
| 2 | Composer 移除原生 outline 后无 `:focus-within`，键盘用户无法判断输入焦点 | `src/components/chat/ChatComposer.vue:623-636` | des-2 |
| 3 | StopConfirmDialog 仅监听 Esc，无打开聚焦、无 Tab 圈闭 | `src/components/chat/StopConfirmDialog.vue:21-76` | des-2 |

### P1 — 明显不和谐/失衡

| # | 问题 | 位置 | 来源 |
|---|---|---|---|
| 4 | Markdown 容器样式只覆盖段落间距；h1-h3 仅重置 margin、h4+ 保留 UA 默认；无聊天场景标题缩放 | `src/components/chat/AssistantMessageRow.vue:255-266`、`src/style.css:216-221` | des-3 |
| 5 | 流式纯文本有 `word-break` 但终态 Markdown 无 `overflow-wrap`——长 URL/哈希撑破消息区 | `src/components/chat/StreamingText.vue:81-99` | des-3 |
| 6 | FrameworkNoticeCard Markdown 固定 12px 独立体，与主消息 14px 不共享容器规则 | `src/components/chat/FrameworkNoticeCard.vue:153-164` | des-3 |
| 7 | 四套模态不统一：遮罩 `.45/.32`、面板 surface/surface-c-high、有边框/无边框 | `FolderPickerDialog.vue:161`、`SessionConfirmDialog.vue:109-126`、`StopConfirmDialog.vue:80-97`、`LinkProjectDialog.vue:105-125` | des-1+des-2 |
| 8 | z-index `40/70/1200/1300` 无语义：popover 可压模态 | `LinkProjectDialog.vue:108`、`StopConfirmDialog.vue:83`、`SessionActionMenu.vue:157` | des-2 |
| 9 | 两种 popover 各自定义圆角/阴影/内边距（10px/7px 魔法数） | `SessionActionMenu.vue:155-188`、`ConnectionPopover.vue:104-105` | des-2 |
| 10 | 三栏 pane 与 shell 同用 `--bg`，深色层级过平，仅靠细边线分区 | `MainShell.vue:1175-1207`、`LeftPane.vue:203-210` | des-1 |
| 11 | diff 前景色固定值在浅色主题 1.9-3.5:1 对比度不足 | `src/style.css:51-54`、`DiffTab.vue:269-389` | des-1 |
| 12 | 连接状态色点：已连接与连接中同为 `--on-surface-variant`，不可扫读 | `ConnectionDiagnostics.vue:115-121` | des-1 |
| 13 | UsageRing 25-49% 用量标绿色「成功」，语义误导（资源消耗≠健康） | `UsageRing.vue:152-162` | des-1 |
| 14 | FolderPickerDialog 输入无边框/焦点/placeholder，主操作「连接此目录」无主按钮层级 | `FolderPickerDialog.vue:161-172` | des-2 |
| 15 | SubAgentCard hover 从 `surface-c-high` 下沉到 `surface-c`，交互态视觉反向 | `SubAgentCard.vue:61-80` | des-2 |
| 16 | type scale 混入 12.8/13/13.6/17px 碎台阶（应 11/12/13/14/16/20） | PermissionCard/QuestionCard/FolderPickerDialog | des-3 |

### P2 — 打磨项

| # | 问题 | 位置 | 来源 |
|---|---|---|---|
| 17 | toast 全反相中性色，无 success/warning/error 变体 | `MainShell.vue:1350-1361` | des-1 |
| 18 | danger 前景混用 `--on-primary`/硬编码白 | `StopConfirmDialog.vue:133-140`、`SessionConfirmDialog.vue:134` | des-1 |
| 19 | 成功色硬编码 `#2e9e5b` 绕过 `--state-success-fg` | `MainShell.vue:1145` | des-1 |
| 20 | 会话 ID/时间戳/`agent·model` 未统一 `tabular-nums`；RightPane tab 直写 14px | `ContextTab.vue:242`、`UserMessageRow.vue:227`、`RightPane.vue:132` | des-3 |
| 21 | 代码块无 language label 与复制按钮（Shiki 已具备语言信息） | `src/markdown/renderer.ts:126-146` | des-3 |
| 22 | chevron 展开两种节奏（.15s ease vs 200ms ease-out）；RunningPill 无 reduced-motion 降级；Send disabled .4 vs Stop .6 | `FrameworkNoticeCard.vue:142`、`RunningPill.vue:47`、`ChatComposer.vue:665-679` | des-2 |
| 23 | 根会话行 56px vs 子行 28px+缩进 30px，密度跳变大、子行可点面积小 | `SessionRow.vue:179-227` | des-2 |
| 24 | Linux 中文无明确回退（可补 'Noto Sans CJK SC'）；PermissionCard 裸 `monospace` | `src/style.css:186-189`、`PermissionCard.vue:157` | des-3 |

**正面确认（无需动）**：正文/次级文本/primary/error/warning 对比度 6.4-19.2:1 全部达标；项目色点 **16 色板**（style.css:147-150，djb2(path)%16，与 ocdroid agentPalette 一致）与主色和谐（继续限色点用途；对比度统计若未覆盖全部 16 色需补测后再保留区间结论）；4px 间距网格与 `--r-*` 消费率高（token 化圆角 44 处 vs 直写 19 处）；动画整体克制。

---

## 三、统一 token 方案（新增汇总，经 rev-1 修订为合法 CSS 结构）

**放置规则（RISK8）**：`src/style.css` 现有三套主题定义区（light `:root`、显式 dark、`prefers-color-scheme: dark`）——所有**主题相关** token（--on-error/--diff-*-fg/--usage-*-fg/--toast-*）必须三区同步定义；**主题无关** token（--focus-ring/--z-*/--scrim/--shadow-*/--fw-*）放公共 `:root` 一处。

```css
/* —— 公共 :root（主题无关）—— */
--z-popover: 1200;  --z-modal: 1300;  --z-toast: 1400;
--scrim: rgb(0 0 0 / 40%);
--shadow-popover: 0 12px 32px rgb(0 0 0 / 24%);
--shadow-modal: 0 18px 50px rgb(0 0 0 / 30%);
--fw-medium: 500;  --fw-semibold: 600;
/* 焦点环：现代浏览器（Chrome 111+/FF 113+/Safari 16.2+）用 color-mix；
   旧引擎 fallback 实色描边（RISK9，@supports 渐进增强，目标浏览器下限随之声明） */
--focus-ring-color: color-mix(in srgb, var(--primary) 55%, transparent);
```

```css
/* —— 主题相关（三区各一份值）—— */
/* 浅色区 */
--on-error: #ffffff;
--diff-modified-fg: #9a5a00;  --diff-added-fg: #2e7d32;
--diff-deleted-fg: #b3261e;   --diff-untracked-fg: #546e7a;
/* 深色区（显式 dark + prefers-color-scheme dark 同值） */
--on-error: #0f1a4e;
--diff-*-fg: 保持现值（#ffa726/#66bb6a/#ef5350/#90a4ae 拆为 -fg 变量）
/* usage 色序（浅/深各自适配，语义=资源消耗而非健康度） */
--usage-low-fg / --usage-medium-fg / --usage-high-fg / --usage-critical-fg:
  primary → info → warning → error
/* toast 变体 */
--toast-bg/--toast-fg + --toast-success|warning|error-container
```

**type scale 迁移矩阵（RISK11）**：定档 11/12/13/14/16/20。现值 11/12/14/14/15/18 → 变化项仅 **title 15→16、large 18→20**（13 为新增档=代码/工具输出）。重映射后必须对固定高度控件（24/28/30/34/36/40/48/56px 行高）与 17px 弹窗标题做换行/溢出回归检查；碎字号（12.8/13.6/17）在批次 C 清理时直接归档到最近 token。

## 四、关键规则建议

1. **焦点（RISK10 修订：阴影共存与裁切防御）**：统一 `:focus-visible` 基础形态为 `box-shadow: 0 0 0 2px var(--focus-ring-color)`，但——已有 elevation 阴影的组件（popover 菜单项、浮层按钮）必须**组合**原阴影（`var(--elev-1), 0 0 0 2px var(--focus-ring-color)`）而非覆盖；可能被 `overflow:hidden` 裁切的场景改用 `outline: 2px solid var(--primary); outline-offset: 1px`；仅当替代指示实际可见时才允许 `outline:none`。Composer 用 `.composer__row:focus-within`。
1b. **完整模态行为（RISK7 修订）**：打开时聚焦首个安全操作（取消按钮）；Tab/Shift+Tab 动态圈闭**当前可用**控件（确认按钮 aborting 禁用时跳过）；Escape 关闭；**关闭后将焦点还给触发元素**（Stop 按钮），触发元素已卸载则安全跳过；测试覆盖 Tab/Shift+Tab/Esc/取消/确认/disabled-confirm 六路径。
2. **按钮四规格**：primary/secondary/danger/icon；文字按钮 36px、icon 32/36/40 三档；圆角=按钮 8px/输入容器 10px/弹窗 12px/胶囊 pill；disabled 统一 `opacity:.45; cursor:not-allowed`。
3. **浮层**：popover=8px 圆角+8px padding+1px outline-variant 边框+`--shadow-popover`+`--z-popover`；modal=12px 圆角+`--scrim`+`--shadow-modal`+`--z-modal`。
4. **共享 Markdown 容器**：抽 `.markdown-content` 让 assistant/StreamingText 终态/FrameworkNoticeCard 共用——`overflow-wrap:anywhere`；h1 1.25em/h2 1.15em/h3 1.05em/h4 1em 均 600 字重；blockquote 左 3px 边线+弱底；inline code 12-13px 等宽浅底 4px 圆角；表格横向滚动+弱边框+表头强化；链接 `--primary` hover 下划线。主消息 14px/1.6，通知卡 12px/1.55 但继承同一元素规则。
5. **输入统一**：1px `--outline-variant` 边框+8px 圆角+8/12px padding+primary 焦点边框+`--on-surface-variant` placeholder。
6. **卡片收敛**：ToolCard/FrameworkNotice/SubAgent 共享状态色与 hover/focus 规则，差异只留「可否点击/可否展开」；SubAgentCard hover 改为升档 surface。
7. **数字等宽**：token 值/时间/会话 ID/耗时统一 `font-variant-numeric: tabular-nums`；ID/路径用 `--font-mono`。
8. **动效**：chevron 统一 `transform 180ms ease-out`；RunningPill 补 reduced-motion；持续动画只留 spinner/骨架/运行点三种。
9. **pane 层级**：center 保持 `--bg`，左/右 pane 改 `--surface-c-low`，形成 `#080808→#161616→#2e2e2e` 阅读层级。

## 五、建议实施路线（经 rev-1 修订：批次 A 拆三个独立可验证子批次）

- **批次 A1（token 定义+卡片纯视觉迁移）**：style.css 落 §三全部 token（三区同步规则）；PermissionCard/QuestionCard 迁移现行 token+按钮规格+字号收束——**纯样式替换，零行为变更**，独立提交。
- **批次 A2（QuestionCard 行为改造）**：下述「自定义选项化」——状态模型重写+测试矩阵更新，独立提交（回归时单独定位/回滚）。
- **批次 A3（焦点与模态）**：focus-ring token 消费+composer focus-within+StopConfirmDialog 完整模态行为（见 §四.1b），独立提交。
- **批次 B（P1 视觉层）**：#4-6 共享 Markdown 容器与暗色规则；#7-9 浮层/模态 token 统一——**z-index 消费作为协调迁移一次性完成**（overlay/modal/popover/toast 同批，验证「模态打开时背景浮层不可交互」，防分步迁移窗口期错压）；#10 pane 层级；#11-12 diff 色/连接色点语义修正；#13 相关 `--usage-*` token 仅在三区定义、不消费（行为待产品确认后批次 C 实施，见 §六，需先确认色序与 25/50/75 阈值）；#14-15 FolderPicker 输入规格+SubAgentCard hover 方向。
- **批次 C（P2 打磨）**：#13 UsageRing 色序重定义与 25/50/75 阈值（需产品确认后实施，见 §六）；#16 type scale 全局收束（按 §三迁移矩阵+固定高度控件回归检查）；#17-19 toast 变体/danger 前景/成功色引用；#20 tabular-nums；#21 代码块 label+复制（行为项见 §六）；#22-24 动效统一/reduced-motion/行密度/Linux 回退。

## 六、需产品确认的行为项（rev-1 RISK13，非纯样式迁移）

1. **#21 代码块复制按钮**：新增 Clipboard API 依赖+成功/失败反馈+权限拒绝行为——需定义失败反馈文案与降级（无 clipboard 权限时隐藏按钮或提示）。
2. **#13 UsageRing 色序重定义**：primary→info→warning→error 改变用户对资源状态的理解——需确认各阈值含义（25/50/75% 分档语义）。

### 追加需求（用户 2026-08-20，经 rev-1 审阅修订）：QuestionCard「自定义」升级为正式选项

现状（`src/components/QuestionCard.vue`）：custom 是独立文本框（:121-129），与选项无选择联动——可同时选中选项 A 并填自定义文本，两者一并提交；`isAnswered`（:58-66）把纯非空文本也算已作答。

**状态模型（BLOCKER1 修订：禁用字符串哨兵）**：
- `selected: Record<number, Set<string>>`（listed 选项）+ 独立 `customSelected: Record<number, boolean>` + 既有 `customText`。**payload 永不包含任何内部标记**。
- 判据精确化：`isAnswered(qi) = hasListedSelection(qi) || (customSelected[qi] === true && customText[qi].trim() !== '')`。纯未勾选文本不算已作答（现状行为变更，明确记录）。

**payload 语义（BLOCKER2 修订：不再称「不变」）**：
- wire shape 仍为 `string[][]`（上游契约 `QuestionEntry`/`Answer` 不变）。
- **UI 产品规则**（非 schema 强制）：单选子问题提交恰好一个 listed label 或一个 custom 文本；多选可含若干 listed labels + 至多一个 custom 文本。
- 这是行为变更：现有测试 `QuestionCard.test.ts:176-183`（单选同时提交 `['JSON','extra']`）需更新为新语义。与上游官方 CLI「单选替换、多选共存」行为一致。

**编辑/去重语义（BLOCKER3 修订）**：custom 文本编辑采用**替换**语义——修改文本时旧值不进 payload；取消勾选清除文本；提交时 custom 文本（trim 后）只追加一次；与已选 listed label 完全相同的 custom 文本**去重**（不产生 `['foo','foo']`）。

**交互规则**：
1. **选项行化**：custom 升级为完整选项行——radio（`info.multiple !== true`）/checkbox（multiple）+「自定义」label+文本输入框，name=`${card.id}-${qi}` 同组、同样式；`info.custom === false` 时整行不渲染；**字段缺失（custom===undefined）时必须显示**（schema default:true；现状代码 `:122` 已按 `!== false` 判断，保持不变并加测试锁定）。
2. **互斥（单选）**：选 custom 清空 listed 选中；选 listed 取消 custom 勾选**并清空其文本**。
3. **独立（多选）**：custom checkbox 独立切换；勾选时文本计入，取消时清空文本。
4. **输入即选中（RISK2 修订）**：仅在 **input 事件或指针激活**（click 行）时自动勾选 custom——纯键盘 Tab 经过焦点**不**改变答案；单选下输入互斥清 listed。
5. **空白边界（RISK3 修订）**：判定与提交一律 `trim()`；「listed 已选 + custom 勾选但空文本」→ 子问题整体可提交，空 custom 不进 payload；「仅 custom 勾选且空」→ 不可提交。
6. **状态重置（RISK4 修订）**：card.id 变化 → 重置 selected+customSelected+customText 三者；同 ID 内容刷新（options 变化）→ **保留**用户已选状态（不重置）。
7. **disabled 传播（RISK5 修订）**：selector、文本框、选项行点击、提交按钮全部 disabled；disabled 下点击/聚焦/输入均不改状态、不产 payload。
8. **测试矩阵**（≥12 例）：单选双向互斥（选 custom 清 listed/选 listed 清 custom+文本）；多选独立切换；输入自动勾选（input 事件）；**Tab 经过不改答案**；取消勾选清文本；编辑替换语义（改文本旧值不残留）；同名去重；canSubmit 三态（纯空文本不可/listed+空 custom 可/仅勾空不可）；提交组装（勾选含 trim 文本/未勾不含/custom=false 无行）；custom 缺省显示+显式 false 隐藏；card.id 切换三态重置；disabled 全控件锁定。
9. 样式随批次 A1 token 迁移统一（`accent-color: var(--primary)`，选项行 hover/选中态同其它选项）。
- **批次 B（P1 视觉层）**：#4-6 共享 Markdown 容器与暗色规则；#7-9 浮层/模态 token 统一+z-index 语义化；#10 pane 层级；#11-12 diff 色/连接色点语义修正；`--usage-*` token 仅定义不消费（#13 行为批次 C，见 §六，需先确认色序与 25/50/75 阈值）；#14-15 FolderPicker 输入规格+SubAgentCard hover 方向。
- **批次 C（P2 打磨）**：#13 UsageRing 色序与 25/50/75 阈值（需产品确认后实施，见 §六）；#16 type scale 全局收束；#17-19 toast 变体/danger 前景/成功色引用；#20 tabular-nums；#21 代码块 label+复制；#22-24 动效统一/reduced-motion/行密度/Linux 回退。

---

### 附：各路审计原始要点索引

- **des-1（主题色彩）**：token 全量清单与对比度实测、灰阶层级图、硬编码热点、diff/UsageRing/连接色/toast 语义建议、项目色点正面评价。
- **des-2（控件）**：控件族全树（按钮/卡片/输入/浮层/列表行五族）、圆角/阴影/间距/动画实测分布表、P0×2+P1×7+P2×6、按钮四规格与浮层 token 方案。
- **des-3（字体/Markdown）**：字体栈评价、font-size/行高/字重分布表、Markdown 能力盘点（Shiki 六语言/禁 HTML/图片禁用/外链安全）、共享容器与暗色规则方案、type scale 定档。

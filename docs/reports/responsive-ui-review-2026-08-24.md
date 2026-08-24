# oc-webui 响应式 UI 评审报告（手机 / 平板）

- **日期**：2026-08-24
- **评审构建**：`index-Ei-aQq8i.js`（含本轮 fix-1~5：右栏驻留/pin、弹层定位回退、agent 菜单三态、单行工具卡、命令菜单键盘导航）
- **视口**：phone 390×844（@2x, mobile/touch）、tablet-port 820×1180、tablet-land 1180×820（≥1080，左栏常驻）
- **方法**：Playwright + Chrome 151 真实浏览器，按真实用户路径（开抽屉→选会话→输入 `/`→开 agent 菜单→滚动→开右栏三 tab）逐视口截图 27 张 → 多模态视觉评审 → **全部 P0/P1 缺陷另做代码级取证（probe3~8 + codec 审读），现象均升级为精确根因**
- **证据资产**：截图 `docs/reports/assets/responsive-ui-2026-08-24/`（27 张 PNG）；探针脚本 `/tmp/opencode/uitest/probe{3..8}.mjs`；测试会话 ses_fcdac89c2ffe0Obz9ngoWzx9AL（gptquota 目录，内容丰富）

---

## 1. 总评

视觉语言成熟一致：白底、浅灰分隔、粉色强调、圆角卡片与 composer 在三档视口间保持稳定；响应式骨架合理——手机/竖屏遮罩抽屉、横屏常驻左栏；聊天内容三档均无横向溢出，composer 固定可见；右栏（文件/会话信息/Diff 三 tab）结构稳定、指标对齐清晰。

但**两类核心交互在全部三个视口重复失效**：agent/model 菜单错位到左上角（P0，根因已定位到一行 CSS 语法），slash 命令补全菜单完全不出现（P1，根因已定位到 codec 对真实数据的 null 字段抛错被静默吞掉）。两者叠加意味着**手机端当前几乎无法完成「切 agent / 发命令」两个关键操作路径**。另有手机抽屉选会话后不自动关闭（遮罩残留挡住 composer，双探针实证）。

## 2. 缺陷清单（根因已实证）

### P0-1 浮层菜单定位失效：`position-area` 语法在 Chrome 无效【全部视口】

- **现象**：`*_chat-agentmenu.png` ×3——菜单固定视口左上角，与底部触发 chip 相距整屏。agent/model 两菜单同源失效（MenuRoot 均用 `placement="bottom-start"`）。
- **实测几何**（probe3/probe5，390×844）：trigger rect `(x:8, y:730)`，panel rect `(x:8, y:8)`。
- **根因**（probe5+probe6 证据链）：
  1. 锚接线正确：anchor 计算值 `anchor-name: --oc-popover-anchor-v-3`，panel `position-anchor` 同名匹配 ✅；
  2. 但 panel 的 `position-area` 计算值为 **`none`**——`src/ui/overlays/PopoverRoot.vue:303` 写的是 `position-area: bottom start`，而 Chrome 151 实测 `CSS.supports('position-area','bottom start') === false`（合法值为物理关键字：`bottom left` ✅、`bottom center` ✅、`bottom` ✅；`start`/`end`/`inline-start` 均不解析）→ 整条声明丢弃；
  3. 能力探测（`PopoverRoot.vue:28`）只测 `css.supports('anchor-name: --a')`（Chrome 为 true）→ JS 回退路径从未启用 → panel 以 `position:fixed; inset:auto` 落在左上角。
- **为何测试全绿**：happy-dom 中 `supportsAnchor` 为 false，走的是 JS 回退路径（该路径正确）；真实 Chrome 走"原生"路径才暴露。测试环境与真机能力差异的典型案例。
- **修复方向**（二选一，建议 a）：
  - a. 12 个 placement 类的 `position-area` 第二轴改物理关键字（LTR 下 `start→left`、`end→right`，`PopoverRoot.vue:287-334`）；
  - b. 能力探测改为测实际使用的值 `CSS.supports('position-area','bottom start')`——Chrome 将落入已验证正确的 JS 回退。
- **附注**：菜单内仅 1 项 `orchestrator` **不是缺陷**——`/slimapi/agent` 端点实际只返回 1 个 primary 模式条目，其余均为 subagent 模式被前端按设计过滤（`useResourceQueries.ts:115`）。

### P1-1 slash 命令补全菜单不渲染【全部视口】

- **现象**：`*_chat-cmdmenu.png` ×3——输入 `/` 后发送键激活但无任何补全菜单。
- **实测**（probe7/probe8）：`/slimapi/command` 端点 200、45 条命令；页面上下文 fetch 同样 200；但 `.composer__command-menu` **DOM 不存在**、`aria-expanded="false"`。
- **根因**：`src/api/codecs/catalogs.ts` 的 `decodeCommands` 对真实数据抛错——
  - 21 条命令 `agent: null`（ocmar-exec/restart/loop 等）：`optionalString`（`core.ts:54-62`）遇 `null` 调 `string(null)` → throw；后端语义「无 agent」用 `null` 表达，codec 只接受缺省键；
  - 9 条 ocmar-* 命令 `description: null`：`nonEmptyString(null)` → throw；
  - 抛错 → `listCommands` reject → `useCatalogs.ts:109-128` 的 `Promise.allSettled` 捕获 → `commands: []`，`commandMatches` 恒空 → `commandOpen=false` → `v-if` 不渲染（`ChatComposer.vue:31,50,225`）。`catalogs.error` 已置值但无任何 UI/console 呈现，**静默失败**。
- **修复方向**：codec 防御性宽容（`agent===null`→视为缺省；`description===null`→允许缺省或回落空串），或按 AGENTS.md 协议流程同步 oc-slimapi 修契约（`agent`/`description` 缺省而非 null）。**另建议**：catalog 加载失败时至少 `console.warn` 或 UI 提示，避免整类功能静默消失。fix-5 的键盘导航实现本身正确，但菜单从未有机会打开。

### P1-2 手机/竖屏抽屉选会话后不自动关闭

- **现象+实证**：probe2/probe3 双确认——390×844 选会话后 `.side-sheet__scrim` 全屏遮罩残留，`elementFromPoint` 于 composer/顶栏位置返回 `left-pane__sections`，**所有点击被拦截**（probe3 即因此超时）。tablet-port 同构风险。
- **修复方向**：compact 模式下会话选择成功回调中关闭左抽屉（SideSheet）；tablet-land 常驻左栏不受影响。

### P2（视觉评审结论，按建议优先级）

| # | 问题 | 证据截图 | 建议 |
|---|------|----------|------|
| 1 | 会话 ID 尾字符 `L` 孤立折行 | `phone_rightpane-context.png` | ID 容器 `white-space:nowrap` + 省略/横滑，复制钮独立 |
| 2 | 右栏仅图钉无显式关闭钮，关闭依赖遮罩不够可发现 | `phone_rightpane-diff.png` 等 | 标题区加 ≥44px 关闭钮（`--icon-*`/`--sp-*`/`--r-*` tokens） |
| 3 | 文件行/次级行触控行高 ~40px 偏紧 | `*_rightpane-files.png` ×3 | 可点击行最小块高 44px |
| 4 | tablet-land 首页品牌标题与左栏重复、版本号权重过高 | `tablet-land_home.png`、`phone_home.png` | 空态主栏去重品牌，版本降为次级信息 |
| 5 | 验收缺口：`*_chat-scrolled.png` 均未拍到工具卡，本轮「单行卡」改动无法在移动端视觉验收 | ×3 | 补拍含超长工具名/副标题/状态图标的卡片，覆盖 390/820/1180 |

### 记录（非缺陷）

- **SSE 503**：`/slimapi/events` 目录级订阅上限 8（`sse_subscriber_limit_directory`），截图连击打满——后端既定约束，测试自伤，仅记录。
- **深链**：router 为 hash 模式（`src/router/index.ts:29` `createWebHashHistory`），真实 URL `/#/s/<id>`；早前"深链 404/空态"结论系测试方法错误，深链功能本身待用正确 URL 复验后再评。
- tablet-land 正文"行宽较长"：`--chat-text-width: 880px` 上限在 ~880px 主区内刚好填满，属设计边界而非溢出，建议观察。

## 3. 修复优先级路线

1. **P0-1**（一行级 CSS 修正，解锁 agent/model 菜单全部视口）
2. **P1-1**（codec null 宽容 + catalog 错误可见性，解锁 slash 补全）
3. **P1-2**（compact 抽屉自动关闭，解锁手机端主流程）
4. P2 按表序

修完后建议用本次管线（`shots3.mjs` 系脚本 + probe 复跑）回归：三视口 × {agent 菜单锚定、命令菜单出现、抽屉自动关} 应全绿，并补 P2-5 工具卡截图。

## 4. 跨视口一致性结论

- Design tokens（粉激活线/浅灰描边/圆角/composer）三档一致，方向正确。
- 响应式结构清晰：竖屏抽屉省空间、横屏常驻左栏提升浏览效率；右栏宽度随设备合理变化（手机近全宽→平板固定 400px），tab 结构三档稳定。
- 两类菜单故障跨视口同构重复，定位为"与断点无关的组件级缺陷"（P0-1/P1-1），修复一次全视口受益。

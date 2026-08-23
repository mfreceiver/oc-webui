# oc-webui 审计整改执行方案（REMEDIATION-PLAN v1.2）

> **[ARCHIVED @ 2026-08-23]** 审计整改 43 项全部关闭（39 implemented + 1 external + 3 intentional），零未竟项。原路径 docs/audit/REMEDIATION-PLAN.md。
> v1.2（门控终版）：落实第二轮门控 2 项 MUST-FIX（commit 计数规则统一；交付自阻塞消除——本方案文件由编排层以**控制面 commit 单独入库，不计入六批整改 commit**，执行以 clean worktree 启动）与 6 项 SUGGEST。审阅人裁定：修复后直接批准执行，无需再复审。

> 依据：`docs/audit/`（AUDIT-PLAN v1.4 + 17 报告 + 90-findings-register）。
> **发现总数更正（rev 门控 MF-1 机械核验）**：台账实际 **43 项顶层发现**（`### F-` 条目：F-001~037 + F-040~045；F-038/F-039 不存在），P1=2 / P2=15 / **P3=26**。REPORT.md 与台账统计表所写「44 / P3=27」为审计期算术误差——审计报告正文按 §5 冻结不改，更正记入 REMEDIATION-LOG 与 REPORT 追加附录。执行与对账一律以 43 为基数、按顶层 ID 集合做相等校验。
> 用户决策（已全部固定，执行中不再提问）：全量 43 项；6 批**每非空批恰一个原子 commit**；批闸=test 全绿+build 通过；零新依赖；补验证已完成（pnpm audit 通过 / health+SSE 双基址实测入 live-probe 附录；行级覆盖率豁免）；事故文件已删；不追溯补 tag；**门控通过后暂停，等外部会话完成通知后才执行**。
> 基线漂移已知项：冻结基线 3089980(v4.5.1) → 现实 HEAD 已含 v4.5.2(d1ae7b4, 含 F-001 修复 c33574b) → v4.6.0(b03a4ba) → 执行时点 HEAD 以 §2 重验为准。MainShell/ChatView 为外部热区。

## 0. 启动前置条件（三项全满足才开工）

1. 已收到外部并发会话完成通知；`git status --porcelain` 输出为空并已记录进 REMEDIATION-LOG；记录起始 HEAD。**若工作区仍有外部改动：停止并报告用户，禁止自行 stash/reset/checkout/discard/覆盖任何非本任务产生的改动。**
2. 本方案所在轮次的门控结果为 APPROVE（不指定审阅代理身份）。
3. 批闸基线空转：`npm test` 与 `npm run build` 各跑一次，记录用时与用例数作对照基线（此期间零源码改动）。

## 1. 全局守则（每批适用，违反即停）

1. **零新依赖**：不新增 runtime/dev 依赖；F-040 只能用原生 `import()`。类型检查用 `npm run build`（若构建脚本不含 vue-tsc，则用 `node_modules/.bin/vue-tsc --noEmit`，禁裸 `npx`）。
2. **零行为回退**：不改变用户可见行为，除非发现条目明文要求（F-015/F-020/F-028/F-007/F-008 等显式行为修正，须附回归用例）。
3. **批闸**：每批收尾 `npm test` + `npm run build` 全绿才 commit。**失败处置：不提交；只在当前批范围内修复；若修复必须触碰其他批范围或新增范围 → 回退本批全部工作区改动、停止、记录原因等用户裁决。**
4. **提交模型**：**每个非空批次恰一个原子 commit**（批内多个工作区检查点允许，但不产生中间 commit）。drift 表并入批 1 commit；最终日志/台账对账并入批 6 commit。**全程 commit 数 = 实际非空批次数（≤6）**：批 1、批 6 因含 drift 表/终稿日志必为非空，其余批次若全部内容已被外部实现等效覆盖则为零 commit 批（记 resolved-by-external-commit）；**禁止为凑数创建空 commit**。提交信息 `type(scope): 中文描述`；每个实际产生的批次 commit 的正文引用发现编号；整批可 `git revert` 单独回退。
5. **并发防重入**：每批开始与提交前各校验一次——当前 HEAD 等于上一批 commit 后的预期 HEAD，且 `git status --porcelain` 中无非本批产生的改动；发现并发漂移立即停止并重新执行 §2 重验，禁止静默合并外部改动。
6. **锚点规则**：台账 file:line 仅为参考；执行一律以导出符号/组件名/测试名/文本锚点重新定位。
7. **护栏十条**（AUDIT-PLAN §1.5）继续生效：尤其护栏③（F-040 只做模块级懒加载，不引入路由级 code-split）、护栏⑩（F-023 只做文案映射不改错误处理流）。

## 2. 执行前重验协议（一次性，产出 drift 表并入批 1 commit）

对 43 项逐项判定，记入新建 `docs/audit/REMEDIATION-LOG.md` 的 drift 表：

- **存续**：符号/文本锚点仍在且问题仍在 → 按批次执行。
- **已消解(外部)**：外部提交已修复 → **核验完整性**（不只看 diff 存在：须覆盖该发现全部位置与建议要点，如 F-001 须确认覆盖 F-018 类型族 protocol.ts:331/372/460 与全部消费点，及数字/ISO/非法三态回归用例）；完整→记终态；不完整→「部分消解」列残差任务归入对应批。
- **语义漂移**：结构已变 → 按最新结构重映射，但**等价性约束**：新实现必须仍满足原发现的预期结果、风险边界与验收项，否则只能记「部分消解」或停止上报，禁止自行改写任务目标。
- **前提失效**：必须附反证链（证明原问题在最新 HEAD 已不存在，或护栏前提经证据核实不再成立），禁止仅凭「文件/符号消失」关闭。
- **新发现处置**：新 P0/P1 → 记录证据、暂停当前批、上报用户，**不自动扩项修复**（推翻 v1.0 的「P1 立即修复」规则）；新 P2/P3 → 仅记入日志「新发现」节，不入本轮六批。

drift 表含机械对账：台账 ID 集 ⊆ 方案归宿集，双侧集合相等（43 项）。

## 3. 六批次明细

### 批 1（B1）— P1 双修 + drift 表：F-001 核验收口 / F-018 / F-016

| ID | 任务 | 验收 |
|---|---|---|
| — | drift 表（§2）+ 批闸基线记录 | ID 集合相等校验通过 |
| F-001 | ①读 c33574b 完整 diff，对照台账四链结论核验 toTs 方案；②覆盖面核查：useRecentSessions 与 useSessionList（若尚存）全部消费点 + protocol.ts `SessionSkeleton.time` 类型改 number；③回归核查：数字/ISO/非法三态解析用例存在，缺则补 | 类型层 number；消费点统一 toTs；三态用例在 |
| F-018 | 类型族收尾：protocol.ts:331/372/460（time / DirectoryEntry.lastUpdated / DigestPayload.archived）+ FileDiff 开放列按契约 §13.1/INTERFACE_MAP 收紧 number 系（F-001 外部修复未覆盖的残差在此补齐） | build 类型检查零新错 |
| F-016 | 两步走（批内检查点，不拆 commit）：①新建 `useDirectories()`（directories/directoriesState/onDigest/onResync 四出口，自 useSessionList 剥离），MainShell 改接线；②删除 useSessionList 其余部分，目录相关用例迁 useDirectories.test.ts。**onDigest 出口约束**：执行时先核验现 useSessionList 的 onDigest 是否实际触发目录刷新——若不触发则删除该出口；若确需保留，只允许触发目录端点且附节流测试，禁止重新引入每 digest 冗余请求 | 全仓 `useSessionList` 零引用；**启动与 resync 不再发出死会话列表请求**（测试断言 getSessions 调用次数）；useDirectories 仅含目录 API；全绿 |

### 批 2（B2）— v3-clean 收尾 + 死代码清理（17 项 ID）

批内检查点顺序（不拆 commit）：纯改名 → 死代码 → 注释/mock → 类型 → 行为修正（F-015/F-025/F-022）。

- **F-002**：`V3_QUERY→WIRE_QUERY_KEYS`、`V3_ENVELOPE→PAGE_ENVELOPE_KEYS`（值不变，全引用点同步；注释改并修正「status 不 envelope 化」）。
- **死代码**：F-011（normalizeStatusMap 防御分支+foldStatusEntries）、F-012（pickErrorPayload 嵌套防御）、F-013（PromptInput 别名）、F-017（apiRequest/apiGet）、F-024（withRetry）、F-029（getCachedMode）。每删前 grep 证零引用（含测试）。
- **过时注释**：F-003（protocol.ts「恒 3」句删除）、F-004（health.ts:59-64 重写 v4 单视图，示例 JSON 改 `api_version:4/accepted:[3,4]`，以 live-probe 实测为准）、F-005（connect.ts）、F-006（useTokenStream 三处）。
- **mock 失真**：F-010（ChatMessageList.test `selectedWireVersion:2→4`；MainShell.test health fixture 改 v4 形状，断言同步）。
- **类型**：F-014（SessionsPage.degraded `?: true → : boolean`，运行时校验不动，注释更新）。
- **行为修正（附用例）**：F-015（projectProviders limit 三子键 {context,input,output} 逐子键 int-else-omit；删 ChatView「等恢复」注释；补「limit 无 context」「limit 无 output」用例）、F-025（ChatView limit 解析提取纯函数 + session_idle 交接门可测化——仅提取不改逻辑）、F-022（getExpand URL 键序 v 第一）、F-030a（契约节号成批校正，对照 evidence/contract-notes.md）、F-030c（vite.config 删 /session /question /permission 死代理）。
- 验收：批闸 + grep `V3_QUERY|V3_ENVELOPE` 零命中 + 死代码符号零引用证明入日志。

### 批 3（B3）— 协议深度防御 + 行为锁定测试（8 项 ID：7 项实施 + 1 项确认）

- **F-007（契约 §3.3 逐字实现）**：endpoints.ts 协商层新增**共享单点** readiness/capability 分类函数（新建 `readiness.ts` 或等价模块，单一事实源，消费者不得各自宽松判断）：
  - U 十项全集常量（**规范来源=冻结契约 C-030**：selector.v4 / session.list.global.v4 / session.single.projection.v4 / messages.expand.v4 / providers.redacted.v4 / events.global.replay.v4 / events.token.replay.v4 / representation.vary.v4 / method.boundary.v4 / session.post-actions.v4；live-probe 仅作运行时观测佐证，不定义 U）。
  - **七矛盾条件逐字**（C-033）：①ready 与 f(required)⊆f(satisfied) 判定不一致；②required≠U；③任一数组含未知 ID(∉U)；④数组非 string[]/形状不可解析；⑤expand 键与 messages.expand.v4∈satisfied 任一方向不一致（含 readiness 缺席而 expand 存在）；⑥expand 键存在而形状非法；⑦session.post-actions.v4∈satisfied 而 method.boundary.v4∉satisfied。
  - 命中任一 → **全部修订面语义 fail-close**（不只 POST 路由）：POST 等效路由不启用（回 modeWrite 4.0.0 语义）+ v4 expand 消费不启用 + 不得从 current 推断 readiness；console.warn 上报提示（单用户部署无运维管道，warn 即上报）；opt-in 公式注释化（C-032）。
  - 测试：七条件逐条锁定 + 合法形状 + 无 readiness 键（4.0.0 旧 sidecar）分类正确。
- **F-008（expand 能力探测）**：规范来源 C-021/C-022——探测读 `capabilities["3"].expand`（12 类目+fragmentMaxBytes）；`capabilities["4"].expand` 仅作修订键且须与 messages.expand.v4∈satisfied 双向一致（复用 F-007 分类结果）。**全部 getExpand 消费点**：`src/components/ExpandCard.vue` + `src/components/panes/DiffTab.vue`（执行时以 grep getExpand 重验全集）。不可用或矛盾时：不发送 expand 网络请求、确定性 UI 降级、无未捕获异常。404 thin_route_not_found→/full 回退实现为防御分支+单测。测试覆盖两消费点。
- **F-019**：usePendingCards authoritativeDirectories 三条件自查 + 单测。
- **F-020**：useTokenStream resync 分档——token_memory_limit reason 改为重连（对照 design-token-stream/CLIENT_CHANGES 表）+ 该分支单测。
- **F-021**：固定实现 `sseReplay=false` 的用户可见降级状态（协商层记录+token 流 UI 降级提示）；三静态键容忍缺失注释化。**无主观关闭分支**——唯一关闭途径=§2「前提失效」反证（如漂移后目标组件不存在且存在等价已测试的状态展示）。
- **F-033**（自批 5 前移：协议防御批次的门闩直测，归位协议主题）：新建 health.test.ts，checkVersionGate 八用例边界表（区间内/边界值/区间外/词法非法/accepted 空/sidecar.ok=false/缺失字段/错类型），不 mock 被测函数。
- **F-034**（自批 5 前移，与 F-008 同批——DiffTab 是 getExpand 消费者）：DiffTab.vue + UserMessageRow.vue 渲染+错误分支用例（DiffTab 用例须覆盖 F-008 的降级态）。
- F-042 随批核对 mode-failed→recheck 路径仍在，日志记「确认」，零改动。

### 批 4（B4）— 文档销账（7 项 ID）

F-031 README 重写（v4-only 单模、用例数以执行时 `npm test` 实数、现组件名、包体以 build 实测、快速开始/目录结构刷新、保留 tailscale serve 说明）。F-032 v4-pending（changed 已消费、sidecar 4.4.0/十项、§六.1 退役、§六.2 随 F-016 关闭、基址 HTTPS）。F-035 HANDOFF 历史快照横幅 + D9/D12 标注。F-036 DEPLOYMENT 三条 legacy mount 删除依据 + 基址 HTTPS（只改文档不动 tailscale）。F-026 分层规则成文（「组件允许按需直连读端点」定为规范，不重构）。F-037 关闭确认：DEPLOYMENT 补发布纪律一句（release commit 应打 tag），不补历史 tag。**F-043**（v1.0 遗漏项）：核验前端确无 catalog TTL 代码 → 记有意决策确认；修正 HANDOFF 中易把 sidecar 300s TTL 误读为前端行为的措辞（与 F-035 同文件协同）。
验收：交叉引用一致（用例数/包体与实测一致）；批闸跑一次防意外。

### 批 5（B5）— UX 健壮性（4 项 ID + 2 确认）

- **F-009+F-023**：errorCopy 补 14+1 码中文文案（session_not_found / auxiliary_unavailable / invalid_cursor / upstream_http_N 模板 / response_too_large / request_too_large / expand 族五码 / directory_not_allowed / invalid_file_path；thin_route_not_found 单列「sidecar 版本过旧或路由不存在」并移出 MALFORMED_RESPONSE_CODES）。对照 24-§1 三列表全覆盖；每码至少一条映射断言。
- **F-028**：codeCopy 复用 utils/clipboard copyText；happy-dom 模拟 clipboard 不可用走 textarea 分支用例。
- **F-027**：抽 DialogShell（遮罩/面板/圆角/焦点圈闭/z-index 统一 var(--z-modal)）；四模态迁移；visual-contract 若断言旧结构同步更新（commit 正文注明）；每模态既有用例全绿。
- F-044/F-045 有意决策现状确认，零改动，记日志。

### 批 6（B6）— 性能与纵深（2 项 ID + 1 预设关闭项）+ 终稿日志

**批内规则：每项独立验收，验收失败→回退该项工作区改动、记终态，不阻塞批内其他项与批闸；禁带病入 commit。**

- **F-040（shiki 懒加载）**：renderer.ts 静态 import 改动态；**ChatView mount 与 StreamingText setup 中的 `ensureHighlighter()` 预热调用一并改造**——普通文本/无代码块页面零 loader 调用；首次遇到需高亮代码块才触发一次异步加载；加载前安全降级纯文本，就绪后重渲染。验收（全部机械）：①build 后 shiki 不在主 chunk（记录前后体积）；②单测断言 loader 调用次数：无代码块=0，出现代码块后=1（不重复）；③降级/就绪重渲染用例；④既有高亮用例绿（异步化调整允许）；⑤visual-contract 若断言静态 import 同步修订。
- **F-041（markdown 记忆化）**：ChatView rows 的 renderMarkdown 结果 LRU 缓存——**上限固定 500 条**，最旧先淘汰（确定性）；**缓存键 = 稳定消息标识 + 完整 Markdown 文本**（直接以全文入键，禁用可能碰撞的短哈希；若全文过长可与「全文哈希+命中后全文相等复核」双验，但不得只存短哈希）+ renderer 代次 + highlighter 就绪代次。**就绪切换的失效语义（如实声明）**：代次入键后切换会导致全部旧条目 miss（一次性全失效再重建），而非「仅高亮条目失效」——此为确定性取舍，须记日志并断言重建调用次数上限 = 缓存内条目数；无稳定 ID 的行（流式中间态）不缓存。验收数值：①无关响应式更新：未变消息新增 renderMarkdown 调用=0；②单条内容变化：仅该条重渲染（=1）；③highlighter 就绪翻转：全量重建且调用次数 ≤ 缓存条目数；④超容量：最旧条目确定性淘汰用例。
- **F-030b（CSP）——预设终态=「未实施：无可用浏览器验证环境」**：仅当执行环境存在可用浏览器时才实施：**逐个候选探测**（`command -v chromium`、`command -v chromium-browser`、`command -v google-chrome`……每次单独检测，任一命中即用该二进制），且能在零新依赖下完成浏览器级冒烟（页面加载+API+SSE+动态 shiki chunk 加载+零 CSP violation）时才实施并提交；否则不提交任何 CSP 改动，按预设终态记录。test/build 不作为 CSP 生效证据。
- **收尾（并入本批 commit）**：REMEDIATION-LOG 终稿（drift 表+每批记录/批闸摘要/验收证据+43 项终态：implemented / resolved-by-external-commit / intentional-close / blocked-unverifiable——实施终态与 §2 漂移分类分开记录）；REPORT.md 尾部追加「整改执行摘要」（含总数更正 44→43、P3 27→26 说明，不动审计正文）；全量 test+build 终跑入日志。

## 4. 收尾对账（批 6 内完成）

1. ID 集合相等校验：台账 43 ID ≡ 方案归宿 ≡ 日志终态（按顶层 ID；F-030 单终态+内部 a/b/c 子状态分行）。
2. 三方计数一致：日志终态表 == REPORT 附录 == commit 链覆盖。
3. commit 链 = 实际非空批次的批 commit（2–6 个；每批回退单元）；日志逐批列出 commit SHA 或 `zero-commit/resolved-by-external-commit` 状态；每个实际产生的批次 commit 正文含发现编号引用。

## 5. 事故与边界

- `docs/audit/` 既有 17 报告只读（审计事实冻结）；唯一例外=REPORT.md 追加摘要节。
- 执行期新发现按 §2 处置（P0/P1 停止上报，P2/P3 仅记录）。
- 若执行时点 HEAD 已含某批全部内容的等效外部实现，该批缩为「核验+日志」批（零 commit，记 resolved-by-external-commit，需 §2 完整性核验）。
- 回滚单位=批 commit；批闸失败处置见 §1.3。

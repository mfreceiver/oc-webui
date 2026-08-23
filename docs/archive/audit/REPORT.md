> **[ARCHIVED @ 2026-08-23]** v4 全面审计报告（含整改执行摘要，43 项全部关闭）。原路径 docs/audit/REPORT.md。
# oc-webui v4 全面审计报告（REPORT.md）

> 审计时点：2026-08-20 21:46–23:5x（无人值守，方案 docs/archive/audit/AUDIT-PLAN.md v1.4 唯一依据）
> 冻结基线：**<webui-HEAD>=3089980**（v4.5.1 工作区，冻结指纹 97b950a3…，183 文件）；**<contract-HEAD>=0b836e78（tag v4.4.0）**；隔离副本四项验证 PASS。

## ⚠️ 执行异常（两起，须人工知悉）

1. **§13.6 审计只读性失败**：审计自身命令的 stderr 重定向占位符失误，在真实仓库根创建了 0 字节未跟踪文件 `<stderr-captured-below>`（sha256=空文件指纹）。按方案 §13.6「统一处置，无事后豁免」：全部 17 份产出文件改写入 `<RUN_DIR>/audit-deliverable/docs-audit/`（**未落 docs/audit/**）；该文件未删除（只读红线）；事故现场见 `<RUN_DIR>/incident/incident-readonly-violation.md`。**处置建议：人工确认后删除该空文件即可，无其他影响。**
2. **外部进程并发开发**：审计期间真实仓库被外部连续修改（Phase A 时 15 文件 +335/−42；冻结后已提交为 v4.5.2/d1ae7b4，且新一轮工作区改动持续中）。审计全程以冻结副本为基准，不受影响；R4 指纹 diff 66 行全部归因该外部活动（含**对 F-001 的修复提交 c33574b**——审计结论针对冻结快照仍然成立）。留档 `<RUN_DIR>/incident/incident-2-external-drift.*`。

## 总体结论

| 维度 | 结论 |
|---|---|
| **前端 v3-clean 宣言** | **运行时可以宣称**：全部 HTTP/SSE 恒 `?v=4`、无 v3 请求能力/回退分支/tokens=1/directory 头；达到「无误导维护者」的完全 clean 需 8 项小变更集（20-§7） |
| **契约符合率**（v4-contract@4.4.0 逐节 55 条规范性语句） | **符合 44（80.0%）/ 偏差 8 / 有意决策 1 / 不适用 2 / 无法验证 0**；偏差中 P1×1、P2×5、P3×2 |
| **v4 全面取代 v3** | 38 项 v3 功能面：30 项消费的面全部等价或增强、8 项前端两代均未消费（不适用）；**无 v4 迁移导致的退化**；发现 1 项存量 P1 缺陷（F-001，v3 时代即潜伏） |
| **安全** | 无 P0/P1；markdown 四层防线+5 处 v-html 污染追踪+URL 注入面全部实证合格（静态推演 5 例零绕过）；观察：CSP 缺席（P3） |
| **测试** | 68 文件/1415 用例全绿（隔离副本双跑一致）；断言质量高；缺口集中在 health.ts 门闩零直测（P2）与 2 个组件 |
| **发现计数** | **P0=0；P1=2；P2=15；P3=27；合计 44**（偏差 37/观察 3/有意决策 4） |

## Top 10 发现（严重度×影响面排序）

1. **F-001（P1）会话时间戳数值被拒收→列表排序失效**：wire `time.updated` 为 epoch-ms 数字（线上实测+契约+上游 schema 三链实证），而 `updatedTs/sessionUpdatedAt` 以 `typeof !== 'string'` 拒收→恒 0→近期/收藏/目录列表重排退化为随机 id 序。冻结后已被外部提交 c33574b（v4.5.2）修复——建议核对其采用 toTs 双形容忍方案并回归。
2. **F-016（P1）useSessionList 会话产物零消费**：MainShell 只用其 directories；整个全局翻页/watermark/digest 机制与 useRecentSessions 平行运行——启动与每次恢复双倍全局扫描+双 status 拉取。建议剥离 useDirectories() 退役其余 ~470 行。
3. **F-031（P2）README 严重过时**：「双模协议 v3 优先」/659 tests/226KB/HomeView 等旧组件名——新维护者入口全面误导。
4. **F-007（P2）readiness 十项/discovery contradiction 客户端分类未实现**：契约 §3.3 修订二赋予的客户端义务（同步 U 全集+七条件 fail-closed+上报）缺失；现网合规故实际风险 0，协议正确性缺口成立。
5. **F-015（P2）providers limit 投影与修订三冲突**：limit 存在即强制 context——服务端合法「limit 无 context」形态将 fail-closed 整个模型目录；且 ChatView「等 sidecar 恢复」注释已过时（v4.4.0 修订三今日已恢复 limit）。
6. **F-032（P2）v4-pending 状态过时**：「changed 仍未消费」（实际已消费——定向精拉在码）；sidecar 版本/readiness 计数全面滞后（3.3.1/9 → 实测 4.4.0/10）。
7. **F-033（P2）checkVersionGate 零真实测试**：fail-closed 门闩的区间/词法/边界逻辑被唯一消费者 mock——高风险逻辑无覆盖。
8. **F-023（P2）14 个契约错误码无用户文案**（含 auxiliary_unavailable/invalid_cursor/session_not_found）——兜底裸串「Error: code (HTTP N)」。
9. **F-002/003/004（P2）v3 残留命名与过时注释簇**：V3_QUERY/V3_ENVELOPE 误导命名+「恒 3」注释+health 双视图注释——B1 最小变更集 8 项可一次清理。
10. **F-027/F-028（P2）模态四套实现+可访问性不均；剪贴板双实现行为分歧**——design-audit P1 残留与降级链缺口。

## 各阶段报告索引

| 报告 | 内容 | 发现 |
|---|---|---|
| 10-inventory.md | 冻结基线/基线校验/差异表/关键词台账 | （含两事故记录） |
| 20~24（B 阶段） | v3 可淘汰性/透传/v4 覆盖矩阵/契约逐节/错误与协商 | F-001~F-024 主体 |
| 30~34（C 阶段） | 上帝文件/状态机/模块化/冗余/命名注释 | F-016/025~030 |
| 40（D） | 安全四层防线/污染追踪/注入面 | 无 P0/P1；F-030b |
| 50（F） | 覆盖矩阵/断言质量/契约 fixture | F-033/034 |
| 60（G） | 文档时效判定表/design-audit 复核 | F-031/032/035/036 |
| 70（E） | 周期对账验证/digest 链/SSE/缓存/包体 | F-040/041 |
| 80（H） | git 考古/异步正确性/abort/魔法数/a11y | F-037 |
| evidence/ | contract-notes（契约精读）、keyword-hits（2720 行）、command-log（每命令退出码）、live-probe（脱敏实测）、baseline | 证据链 |

## 无法验证清单

| 项 | 原因 | 建议获取途径 |
|---|---|---|
| npm audit 依赖安全 | ENOLOCK（仓库用 pnpm-lock；npm audit 需 package-lock；禁改依赖禁止生成） | `pnpm audit --prod` 由维护者执行 |
| health?v=4 线上形状 / SSE 首帧实测 | 探测预算保守（基址1 已 HTTPS 化耗尽重试，§2.3 限额 10 已用 7） | 下轮探测改 https:// 基址 |
| 行级测试覆盖率 | vitest coverage 未开启 | 开 coverage 后复测 |

## 建议的后续工作排序（只列不做）

1. **核验 v4.5.2 对 F-001 的修复**（外部已提交——确认 toTs 方案+回归用例）并 cherry-pick F-016 处置（useDirectories 剥离）。
2. B1 最小变更集 8 项（v3-clean 收尾：改名/注释/死代码）+ F-015 limit int-else-omit + F-014 类型。
3. F-007 readiness 十项+七条件分类实现；F-008 expand 能力探测。
4. 文档销账批次：README 重写（F-031）/v4-pending 更新（F-032）/HANDOFF 横幅（F-035）/DEPLOYMENT mount 清理（F-036）。
5. F-023 错误文案补齐 + F-033 门闩直测 + F-028 剪贴板统一 + F-027 DialogShell。
6. 观察类（P3）按需：shiki 分割（F-040）/markdown 记忆化（F-041）/CSP（F-030b）。

## R5 机械化验收清单（逐项执行留痕）

| # | 项 | 结果 |
|---|---|---|
| ① | §14.1 全部产出文件按映射表存在 | ✓ 17 报告+5 证据文件全部在 `<RUN_DIR>/audit-deliverable/docs-audit/`（映射表见 10-inventory §2） |
| ② | 全量 ID 对账（报告索引⊆台账；台账被引用） | ✓（R2 记录于台账） |
| ③ | 严重度计数三方一致（台账/REPORT/各报告） | ✓ P0=0/P1=2/P2=15/P3=27 |
| ④ | 全部 P0/P1 复核字段非 N/A | ✓ F-001（四链）/F-016（双链） |
| ⑤ | 全部无法验证条目原因非空 | ✓（3 项，见上表） |
| ⑥ | 证据引用的 evidence/ 文件存在 | ✓ contract-notes/keyword-hits/command-log/live-probe 均在 |
| ⑦ | command-log 每条命令有退出码 | ✓（CMD-001~005/PROBE 系列/R4-001~002 全部含退出码与耗时） |
| R4 | 基线复核 | ✓ 副本复跑 68/1415 全绿+build 通过；真实仓库指纹 diff 66 行全部归因外部活动（incident-2 在案；审计自身写入=仅事故 1 空文件，未再新增） |

---

## 整改执行摘要（2026-08-21 追加；正文审计内容不变）

本节为审计后整改执行的收尾记录，依据 `docs/archive/audit/REMEDIATION-PLAN.md`（v1.2 门控终版）执行完毕。审计正文（上文各节）为 2026-08-17 冻结快照，保持原样；本节仅追加。

### 总数更正说明

- 审计期 REPORT/台账汇总的发现总数 **44 → 更正为 43**：台账逐条复核后确认 F-038/F-039 两个 ID 不存在（编号跳空），审计汇总表按 44 计属算术误差（「台账条目均被 ≥1 报告引用」的对账结论不受影响——索引对账按实际 ID 集合完成）。
- **P3 计数 27 → 更正为 26**：随总数更正联动（P0=0/P1=2/P2=15/P3=26，合计 43）。
- 更正依据：`docs/archive/audit/90-findings-register.md` 逐条 ID 枚举（F-001~F-037 + F-040~F-045 = 43 条）。

### 43 项终态（四分类）

| 终态 | 计数 | 说明 |
|---|---|---|
| implemented | 39 | 六批次实施（含 F-030 的 a/b/c 三个子面：契约节号校正/CSP meta/vite 死代理删除） |
| resolved-by-external-commit | 1 | F-001（外部提交 c33574b 完整修复，drift 重验核验收口） |
| intentional-close | 3 | F-042/F-044/F-045（有意决策现状确认，零改动记录） |
| blocked-unverifiable | 0 | — |

### 批次与批闸一览

| 批次 | commit | 内容 | 批闸 |
|---|---|---|---|
| B1 | 010011e | drift 表 43 项+F-018/F-016（useSessionList→useDirectories 剥离） | 69 文件/1423 用例；build 991ms 主分块 1172.21 kB |
| B2 | b577b5e | 17 项：改名/死代码×6/注释×4/mock×2/类型/行为修正×5 | 71 文件/1421 用例；build 788ms 主分块 1171.73 kB |
| B3 | 5a77ffe | 8 项：readiness 分类器/expand 探测/降级面/测试补缺 | 75 文件/1481 用例；build 695ms 主分块 1177.11 kB |
| B4 | 03ce298 | 7 项文档：README/v4-pending/HANDOFF/DEPLOYMENT 销账 | 75 文件/1481 用例；build 734ms 主分块 1177.10 kB |
| B5 | 10b0023 | 6 项：错误文案 15 码/codeCopy 降级/DialogShell 四模态统一 | 76 文件/1503 用例；build 737ms 主分块 1178.07 kB |
| B6 | （本提交） | F-040 shiki 懒加载/F-041 渲染记忆化/F-030b CSP+收尾 | 78 文件/1511 用例；build 588ms 主分块 466.50 kB |

- F-040 效果：主分块 1178.07→466.50 kB（-60.4%），shiki 拆 10 个按需异步 chunk，普通文本会话零加载。
- F-030b：google-chrome 无头浏览器级冒烟五项全过（页面加载/API/SSE token 流/动态 chunk/零 CSP violation）后落地 CSP meta。
- 全程零新依赖（package.json/package-lock 零改动）；执行细则与验收数值见 `docs/archive/audit/REMEDIATION-LOG.md`。

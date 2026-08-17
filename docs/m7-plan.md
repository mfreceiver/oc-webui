# M7 — UI polish 批次实施方案（v2 定稿，oracle+rev-sgpt 双审已并入）

> v1 送 oracle（ora-1）+ rev-sgpt（rev-6）审阅，v2 汇总双方意见定稿。基线 815 tests / HEAD 5bfde52。
> 双审共识：2.2 砍除（oracle：误触发成本≈0 无实测问题；rev-6 的 lastMutationKind 方案一并不做）；1.5 砍半（仅留契约化应答失败兜底）；1.4 修两个机制漏洞后实施。

## 0. 现状（双方抽查修正后）

- `MessageInput.vue:51-55` 裸 Enter 发送/Shift+Enter 换行，isComposing 已防（新路径也要防）。
- `MessageView.vue:502` **aborting ref 已存在**（abort 请求在途态），三态按钮的 stopping 直接映射它。
- `PartCards.vue:113-114` diffStats 拼进 subtitle 纯字符串；`ToolCardShell.vue:38-40` 纯文本输出——**1.3 需结构化 slot 支持，非纯样式**。
- Fold 展开记忆=blocks.ts:351 模块级 **Set**（模板注释写 Map 不准确）。
- `QuestionEntry/PermissionEntry`（protocol.ts:349-374）**无时间戳字段**；permission resolved 帧按 (directory,id) 乐观移除（cardIsAlive）；question 无 resolved 帧（走 digest）。
- style.css 已有 --ok/--warn/--fail 明暗色变量。

## 1. Wave 1（P1 五项，三 lane 并行）

### 1.1 键位反转（Lane A）
- onKeydown 改：`Enter && (ctrlKey||metaKey) && !isComposing` → preventDefault+send；裸 Enter 完全不拦截（默认换行）。
- placeholder：「Ctrl+Enter 发送，Enter 换行」。
- 测试：既有 Enter 断言全部翻转（改动量集中在测试）；保留 IME 用例（composing 中 Ctrl+Enter 不发）。

### 1.2 三态发送按钮（Lane A）
- 单钮三态：idle=send（canSend 现有守卫）/ streaming=stop / aborting=「停止中…」disabled+降透明（**不加 spinner**——横幅体系无先例，oracle/rev 均同意文字态）。
- 两击式确认：首击钮变 warn 浅底描边「确认停止？」（**非实心红**，双方美学共识），3s 超时回退 stop。
- **reset 规则（oracle 漏洞修补）**：`streaming→false` 边沿、abortError 出现、组件卸载（onScopeDispose）、切会话四处清确认态+计时器——防误 abort 新 turn。
- N3 abortError 重试钮与确认态并存：有 abortError 时按钮跳过确认直接可点（停止语义）。
- aborting 结算后流未止的瞬态（rev-6）：按钮回 stop 确认态（可再点），可接受不做特殊处理。
- 纯展示边界保持：emit('abort') 上抛。

### 1.3 diffStats 语义色（Lane B）
- ToolCardShell 增可选 `metaSlot`（或 subtitle 片段数组）；PartCards EDITS 摘要拆两 span：`+N`→`var(--ok)`、`−M`→`var(--fail)`（保留 U+2212），正文仍 --text。

### 1.4 运行中 Fold 默认展开（Lane B，双漏洞已修）
- **三态语义（rev-6 修正，替代 v1 二态公式）**：blocks.ts 每 foldKey 状态 ∈ {auto-open, user-open, user-closed, unset}：
  - hasRunning false→true 边沿且状态 unset → 置 auto-open（**粘性**：运行结束不自动收起——oracle 漏洞修补）。
  - 显示=state∈{auto-open, user-open}。
  - toggle：auto-open|user-open 点击→user-closed；user-closed|unset 点击→user-open。
  - 切会话 resetFoldState 清全部（现有机制）。
- hasRunning=Fold 成员任一 part state.status==='running'（聚合进 block）。
- **跟底集成（oracle 漏洞修补）**：fold 自动展开（unset→auto-open 边沿）改变高度但不触发 rows.length/liveText watch——MessageView 增 watch「展开 fold 签名」（blocks 派生 computed），边沿时锁底态 nextTick 复查 atBottom 滚底（复用 M5 guard 模式：回调内再验 atBottom）。
- 测试（rev-6 要求）：运行中手动折叠→完成后保持折叠；再点→user-open 持久；auto-open 运行结束不收起；自动展开+锁底→滚底触发。

### 1.5 失效卡兜底（Lane C，砍半后）
- **只做契约化路径**：应答失败（questionReply/Reject/permissionReply）且错误为「不存在类」（4xx，code 含 not_found/not_found 语义——**不写死 404**，按 ApiError.code 判定）且卡片仍 alive（cardIsAlive——**防 permission resolved 帧先到、请求后失败的误报**，rev-6）→ 移除卡片+PendingCards 容器内**行内提示行**「一条待办已失效」（**banner 不存在，v1 有误**；不引入 toast）。
- **砍除**：10min 阈值淡化（无时间来源，双方一致 FAIL）；禁用按钮（false-stale 危险）。
- 顺手（可选，若 diff 小）：q/p 卡 --vp-* 变量收敛到 --panel-bg/--border/--text 核心调色板（rev-6 美学建议）。

## 2. Wave 2（P2 收窄，单 lane，Wave 1 后串行——与 B 同碰 MessageView 滚动段）

### 2.1 手动 toggle 锚点补偿（收窄版）
- 范围：**仅用户手动 fold toggle**（自动展开交给跟底集成；loadMore 前插维持原生 overflow-anchor）。
- 算法（rev-6 修正）：toggle 前记录锚元素（点击的 FoldBar）`getBoundingClientRect().top`（**非 offsetTop**——避免与原生锚定/视口坐标混淆）；nextTick+双 rAF 后测 Δviewport，非锁底时 `scrollTop += Δ`；连续 toggle 用代次 token 只应用最新；切会话/卸载重置。
- 测试：mock getBoundingClientRect/scrollTop/rAF 验证算法与代次；**真实布局不属单测能力**——stage 验收加 Chromium 人工/脚本检查（同 R8 先例）。

### 2.2 ~~重算指纹收窄~~ — 砍除（双方：无收益复杂度）。

## 3. 切分与评审

- Wave 1 三 lane 并行：A=MessageInput+MessageView 输入段（1.1/1.2）；B=PartCards+ToolCardShell+blocks+MessageView 渲染段（1.3/1.4）；C=usePendingCards+PendingCards（1.5）。
- Wave 2：D=MessageView 滚动段（2.1）。
- 实现=fixer（用户 m01090 指令）；rev-gpt 分 lane+rev-sgpt stage 照旧。
- 优先级（oracle 序）：1.3→1.1→1.4→1.5→1.2→2.1；lane 并行已覆盖。

## 4. v1→v2 变更记录（双审结果）

| 项 | v1 | v2 | 来源 |
|---|---|---|---|
| 1.2 | stopping=新增 prop | 映射现有 aborting ref | ora |
| 1.2 | 确认态无 reset | 四处 reset+N3 并存规则 | ora |
| 1.3 | 模板+样式 | ToolCardShell metaSlot 结构化 | rev-6 |
| 1.4 | 二态公式 | 三态+粘性 auto-open | 双方 |
| 1.4 | 无跟底感知 | 展开签名 watch+锁底滚底 | ora |
| 1.5 | 10min 阈值+404 banner | 仅 not_found 兜底+行内提示+cardIsAlive 防 | 双方 |
| 2.1 | offsetTop 单 rAF | rect.top 视口差+双 rAF+代次 | rev-6 |
| 2.2 | 尾部签名 | 砍除 | ora |

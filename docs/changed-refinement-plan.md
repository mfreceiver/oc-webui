# digest `changed` 定向刷新改造方案

> 背景：wire=4（sidecar 4.2.0）下 digest 帧恒带 `changed`（契约 §7.2 冻结裁决：帧出现即该 sid 变更，`changed` 恒单元素 `[帧sid]`，数组形状为未来聚合预留）。现状盘点（2026-08-20 代码核查）：
> - `useSessionList.discoverChanged`（useSessionList.ts:335）已做 per-sid 精拉 ✅
> - `useRecentSessions.handleDigest`：deleted 定点移除 ✅、authoritative status 定点写 ✅，但**内容变更仍走 `scheduleThrottled()` → 5s trailing → `refreshGlobal` 全量列表重拉** ❌ —— 本轮目标
> - messages 双轨对账已在前轮完成，不在范围
>
> 收益：活跃会话 digest 风暴下，近期会话/项目分组从「5s 一次全量 global 列表 body」变为「per-sid 单查 skeleton（KB 级）」，且 `useSessionList` 与 `useRecentSessions` 对同一帧的重复单查经共享层合并。

## 任务 1：skeleton 单查共享去重层

**Files:**
- Create: `src/composables/skeletonFetchCache.ts` + `.test.ts`
- Modify: `src/composables/useSessionList.ts`（`discoverChanged` 内裸 `getSessionSkeleton` 调用改经共享层；自身 seq/generation 守卫原样保留）

**接口：**
```ts
export function fetchSessionSkeletonCached(sid: string, directory: string): Promise<SessionSkeleton>
```

- 模块级单例（同 `sidDirectoryCache` 模式）：`Map<sid, Promise>` in-flight 合并——同 sid 并发调用只发一次网络请求（directory 以首调用者为准，两 store 的 directory 均源自 digest 帧/sid 目录缓存，一致性可接受）。
- 成功结果短 TTL 缓存（≈1s）：list/recent 同帧双查命中缓存；digest 风暴下同 sid 连续帧在 TTL 内不重复打网。失败**不缓存**（Promise reject 后清除 in-flight，下次重试）。
- 单测（≥5 例）：并发合并单请求、TTL 内命中、TTL 过期重发、失败透传且不缓存、不同 sid 不互相影响。

## 任务 2：useRecentSessions global 模式 changed 定向 upsert

**Files:**
- Modify: `src/composables/useRecentSessions.ts` + `.test.ts`

**handleDigest global 分支改造**（保留 deleted 提前返回与 status 定点写不动）：

1. `targets` 计算：`payload.changed` 为非空数组（去重、过滤非字符串/空串）→ targets；**缺省（旧 sidecar）→ 走现行 `scheduleThrottled()`**（fallback 保留）。
2. **全量 fallback 触发条件**（任一命中 → `scheduleThrottled()`，不精拉）：
   - targets 数量 > 20（与 `CHANGED_DISCOVERY_LIMIT` 一致，防聚合预留形状打爆单查）
   - `loading.value` 为 true（refresh 在途，落地自带新数据）
   - 任一 target 的 directory 解析失败：解析序 = `fullMerged` 中该 sid 条目 → `lookupSidDirectory(sid)` →（targets.length===1 且有 `payload.directory` 时用之）→ null
   - 精拉任一 reject（一次性兜底，不重试风暴）
3. 精拉经任务 1 共享层；apply 前 gen 守卫（捕获 `gen`，refresh()/favorites 变化后迟到结果整批丢弃）。
4. `applySessionUpsert(skeleton)`：
   - `time.archived` 真值 → 从 `fullMerged` 移除（归档语义，同 deleted 的移除路径）
   - 会话 directory 经 `normalizeDirKey` 不在收藏域 → 跳过不插入（**遵循 `settleGlobal` 现行收藏域过滤语义，不得引入域外会话**）
   - 存在同 id → 替换；不存在 → 插入；随后用与 `settleGlobal` **相同的排序规则**重排（提取共用 comparator 或复用现有函数，勿写第二套排序）
   - 原子重派生：`sessions.value = fullMerged.slice(0, top)`、`groupsByKey` 同步更新该 sid 所属键（global 模式为全量派生视图，参照 deleted 定点移除的更新方式）、`activityByKey` 若为独立状态则重派生
5. 测试矩阵（≥10 例）：upsert 替换+重排 / 收藏域内新 sid 插入 / 域外跳过 / archived 移除 / changed 缺失走全量节流 / 超限走全量 / 目录解析失败走全量 / 精拉失败走全量 / gen 作废迟到丢弃 / deleted 与 status 定点路径不回归。

## 任务 3（编排者）：终验+发版

- `pnpm build` 零错、`npx vitest run` 全绿、NUL clean、dev 冒烟 200。
- 提交 `feat(perf): digest changed 定向刷新——近期会话免全量重拉`；`pnpm version patch`（4.1.1）+ tag `v4.1.1`；rsync 部署双入口验收（X-Client-Version 将以 4.1.1 体现在 sidecar 日志）。
- 次日日志判据：global sessions 全量端点请求频次显著下降（目标：活跃时段 < 原 1/5），单查 `/slimapi/session/{sid}` 请求量上升但总字节下降。

## 明确不做

- 不新增周期对账 timer（sessions 侧无 messages 的两盲区：deleted 进 digest、SSE 断连由 v4 有界重放+resync barrier 覆盖）。
- 不做 `useSessionList` 的 scheduleRecovery('status') 补偿逻辑改动。
- 不动 messages 双轨（T5 前轮已交付）。

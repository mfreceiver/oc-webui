/**
 * sidDirectoryCache（micro-PR 预置，B5a-2 / B5a-5 共享依赖）：
 * 确定性 `sid → directory` 缓存——directory 三级降级的 L2（评审 B2：**仅查不推导**，
 * sid 是 opaque 不编码路径，禁 sid 前缀推断）。
 *
 * 写入源（B5a-2 lane 接线；均为「此前已见过该 sid 的目录」事实）：
 * - q/p asked 帧顶层 directory 命中（L1）时：properties.sessionID + frame.directory；
 * - q/p 聚合 envelope 条目：entry.sessionID + entry.directory（refresh 落地时）；
 * - digest 帧（payload.sessionID + payload.directory）与列表项——由消费方按需 record。
 *
 * 读取方：B5a-2 asked 帧 L2 降级（帧无顶层 directory 时查缓存）；B5a-5 digest
 * 缺 directory 时查同源缓存（无缓存 → 回退全量刷新）。
 *
 * 模块级单例（会话内跨组件共享）；上限截断防无界增长（FIFO 淘汰足够——目录
 * 映射是长期稳定事实，命中概率随会话时长单调不降）。
 */

const MAX_ENTRIES = 500

const cache = new Map<string, string>()

/** 记录一条确定性映射（sid/directory 非空字符串才记录；覆盖更新 + 触碰新鲜度）。 */
export function recordSidDirectory(sid: string, directory: string): void {
  if (typeof sid !== 'string' || sid === '' || typeof directory !== 'string' || directory === '') {
    return
  }
  cache.delete(sid) // 触碰（Map 迭代序 = 插入序 → FIFO 淘汰最旧）
  cache.set(sid, directory)
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

/** 查询映射；未命中返回 null（调用方走下一级降级，绝不推导）。 */
export function lookupSidDirectory(sid: string): string | null {
  const hit = cache.get(sid)
  return typeof hit === 'string' && hit !== '' ? hit : null
}

/** 测试隔离用：清空缓存。 */
export function clearSidDirectoryCache(): void {
  cache.clear()
}

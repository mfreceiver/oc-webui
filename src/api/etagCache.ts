/**
 * ETag 条件请求缓存（v3-traffic-plan 已清理，见 git history Task 1）——模块级单例，纯逻辑。
 *
 * 设计要点（T1 设计 §1）：
 * - cacheKey = 请求 path + 规范化排序 query（含 wire selector ?v=）+ directory 维度，
 *   保证不同 query 变体 / 目录 / wire 版本的缓存互不命中；
 * - lookup 返回 structuredClone 快照（原子快照语义：同步函数内完成读+克隆，
 *   调用方持有的 body 副本与缓存内部条目零引用共享）；
 * - store 带 generation CAS 守卫：只有 capturedGeneration 与该 key 当前代次一致才落盘，
 *   乱序迟到的旧 200 会被直接丢弃，禁止覆盖新缓存；
 * - invalidate 与淘汰都会推进代次，防止被淘汰/失效后的迟到写复活旧条目；
 * - MAX_ENTRIES=64，按插入序淘汰最旧；
 * - epoch 维度（v4-adoption-plan 已清理，见 git history Task 2 / 审阅 B2）：模块级 globalGeneration，
 *   epochBump() 递增全局代次并清空全部条目；store 双 CAS（key 代次 + 全局代次
 *   都匹配才写）→ epoch 切换前发出的在途请求（无论 miss 还是命中）一律不能回填。
 */

/** 条件请求快照：lookup 时的缓存条目 + 捕获代次（供 store 的 CAS 守卫使用）。 */
export interface EtagSnapshot<T> {
  etag: string
  body: T
  generation: number
  /** lookup 时刻的全局代次（epoch）——store 双 CAS 的第二把锁。 */
  globalGeneration: number
}

/** 缓存条目上限；超出按插入序淘汰最旧。 */
export const MAX_ENTRIES = 64

interface CacheEntry {
  etag: string
  body: unknown
  /** 落盘时的代次（落盘成功后 key 的当前代次 = generation）。 */
  generation: number
  /** 落盘时的全局代次（条目存活期间必等于当前 globalGeneration——bump 会清空条目）。 */
  globalGeneration: number
}

/** 插入序条目表（Map 迭代序 = 插入序，淘汰取第一个 key）。 */
const entries = new Map<string, CacheEntry>()

/** 每 key 独立代次计数：store 成功 / invalidate / 淘汰均会推进。 */
const generations = new Map<string, number>()

/** 全局代次（epoch）：SSE epoch 变化时递增——切换前的在途条件请求全部作废。 */
let globalGeneration = 0

/**
 * 规范化缓存 key：path + 排序后的编码 query 对 + directory 维度。
 * query 顺序不敏感（排序归一）；directory 为 v2 目录头/ v3 directory query 的等价维度。
 */
export function cacheKey(
  path: string,
  query: ReadonlyArray<readonly [string, string]>,
  directory?: string,
): string {
  const pairs = query.map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
  pairs.sort()
  const dir = directory === undefined ? '' : `#${encodeURIComponent(directory)}`
  return `${path}?${pairs.join('&')}${dir}`
}

/** 读取该 key 的当前代次（lookup miss 时调用方据此捕获 CAS 基准）。 */
export function peekGeneration(key: string): number {
  return generations.get(key) ?? 0
}

/** 读取当前全局代次（epoch）——modeGet 在 lookup miss 时捕获双 CAS 基准。 */
export function peekGlobalGeneration(): number {
  return globalGeneration
}

/**
 * epoch 切换（SSE meta epoch 变化）：递增全局代次并清空全部条目。
 * 之后以旧 epoch 捕获值的 store 一律被双 CAS 拒绝（key 代次可能巧合一致，
 * 全局代次不会——epoch 前在途的 miss/命中请求均不能回填）。
 */
export function epochBump(): void {
  globalGeneration += 1
  entries.clear()
  generations.clear()
}

/**
 * 原子快照读取：命中返回 { etag, structuredClone(body), generation }，miss 返回 null。
 * 同步执行保证快照原子性；克隆保证调用方改副本不污染缓存。
 */
export function lookup<T>(key: string): EtagSnapshot<T> | null {
  const entry = entries.get(key)
  if (entry === undefined) return null
  return {
    etag: entry.etag,
    body: structuredClone(entry.body) as T,
    generation: entry.generation,
    globalGeneration,
  }
}

/**
 * 双 CAS 写入：capturedGeneration（key 代次）与 capturedGlobalGeneration（epoch）
 * 都与当前值一致才落盘——乱序迟到的旧 200（key 代次被作废）与 epoch 切换前发出的
 * 在途请求（全局代次被作废）一律丢弃。第 5 参省略时按当前 epoch 校验（同代写）。
 * 写入体同样走 structuredClone，缓存条目与调用方对象零引用共享。
 */
export function store<T>(
  key: string,
  etag: string,
  body: T,
  capturedGeneration: number,
  capturedGlobalGeneration: number = globalGeneration,
): boolean {
  if (peekGeneration(key) !== capturedGeneration) return false
  if (capturedGlobalGeneration !== globalGeneration) return false
  if (!entries.has(key) && entries.size >= MAX_ENTRIES) {
    // 插入序淘汰最旧；淘汰同样推进代次，防被淘汰 key 的迟到写复活条目。
    const oldest = entries.keys().next()
    if (!oldest.done) {
      entries.delete(oldest.value)
      generations.set(oldest.value, (generations.get(oldest.value) ?? 0) + 1)
    }
  }
  const generation = capturedGeneration + 1
  entries.set(key, { etag, body: structuredClone(body), generation, globalGeneration })
  generations.set(key, generation)
  return true
}

/**
 * 失效条目（200 无 ETag 等场景）：清除 entry 并推进代次，
 * 使以旧代次捕获的在途 200 无法再写回。
 */
export function invalidate(key: string): void {
  entries.delete(key)
  generations.set(key, (generations.get(key) ?? 0) + 1)
}

/** 清空全部缓存与代次（测试用）。 */
export function clear(): void {
  entries.clear()
  generations.clear()
}

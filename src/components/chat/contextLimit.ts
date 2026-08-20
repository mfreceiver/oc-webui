/**
 * 上下文上限解析（F-025 自 ChatView.vue 提取的纯函数，逻辑零改动）。
 *
 * providers v4 投影（providers-projection-v2，F-015）的 limit 三子键
 * {context,input,output} 逐子键可选；本解析只消费 context：
 *   精确模型 context → 同 provider 任意模型 max（estimated）→ 200k 兜底（estimated）。
 * ContextUsage.estimated=true 时圆环 tooltip 显示「约」前缀。
 */

/** 兜底分母：行内模型与同 provider 均无 limit.context 时以 200k 估算。 */
export const FALLBACK_CONTEXT_LIMIT = 200_000

/** 行内 limit 解析：精确模型 → 同 provider 任意模型（取 max）→ 200k 常量。 */
export function resolveContextLimit(
  provider: { models: Array<{ id: string; limit?: { context?: number; input?: number; output?: number } }> } | undefined,
  modelId: string,
): { limit: number; estimated: boolean } {
  const own = provider?.models.find((entry) => entry.id === modelId)?.limit?.context
  if (typeof own === 'number' && Number.isFinite(own) && own > 0) {
    return { limit: own, estimated: false }
  }
  let providerMax = 0
  for (const entry of provider?.models ?? []) {
    const context = entry.limit?.context
    if (typeof context === 'number' && Number.isFinite(context) && context > providerMax) {
      providerMax = context
    }
  }
  if (providerMax > 0) return { limit: providerMax, estimated: true }
  return { limit: FALLBACK_CONTEXT_LIMIT, estimated: true }
}

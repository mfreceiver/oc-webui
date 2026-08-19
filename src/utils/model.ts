/**
 * 窄化会话模型字段：接受字符串直接返回；接受对象时返回 model.id ?? model.modelID；
 * 其余返回 null。
 *
 * 后端 live sidecar v3 返回的 session.model 可能是对象形态
 * `{ id: "glm-5.3", providerID: "zhipuai-coding-plan", variant: "default" }`，
 * 而 SessionSkeleton.model 类型标注为 `string?`，需要运行时窄化。
 */
export function narrowSessionModel(raw: unknown): string | null {
  if (typeof raw === 'string' && raw !== '') return raw
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    const id = obj.id
    if (typeof id === 'string' && id !== '') return id
    const modelID = obj.modelID
    if (typeof modelID === 'string' && modelID !== '') return modelID
  }
  return null
}

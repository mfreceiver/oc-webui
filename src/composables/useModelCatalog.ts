/**
 * 目录级模型 catalog（Wave 2 §2.2）：按需 refresh，目录切换后自动重拉，
 * 跨目录立即清空旧数据；同目录刷新失败保留旧数据并暴露 error 供 UI 重试。
 */
import { ref, watch, type Ref } from 'vue'
import { getProviders } from '../api/endpoints'
import { errorCopy } from '../api/errorCopy'
import type { ProviderEntry } from '../api/protocol'

export interface SelectedModel {
  providerID: string
  modelID: string
}

export interface UseModelCatalogReturn {
  providers: Ref<ProviderEntry[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  refresh(): Promise<void>
  /** 首次按需加载（已启动则 no-op——目录切换重拉由内部 watch 接管）。 */
  ensure(): void
}

export function useModelCatalog(directoryRef: Ref<string>): UseModelCatalogReturn {
  const providers = ref<ProviderEntry[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const loadedDirectory = ref<string | null>(null)
  let seq = 0
  let started = false

  async function refresh(): Promise<void> {
    const directory = directoryRef.value
    started = true
    const current = ++seq
    if (loadedDirectory.value !== directory) {
      loadedDirectory.value = null
      providers.value = []
    }
    loading.value = true
    error.value = null
    try {
      const next = await getProviders(directory)
      if (seq !== current) return
      providers.value = next.filter((provider) => provider.models.length > 0)
      loadedDirectory.value = directory
    } catch (err) {
      if (seq !== current) return
      // T3（R3）：错误链经 errorCopy() 转文案（ApiError 三码/网络/重试语义统一）。
      error.value = errorCopy(err)
    } finally {
      if (seq === current) loading.value = false
    }
  }

  watch(directoryRef, () => {
    if (started) void refresh()
  })

  /** T3（ContextTab 消费）：首次按需加载；已启动后目录切换由上方 watch 自动重拉。 */
  function ensure(): void {
    if (!started) void refresh()
  }

  return { providers, loading, error, refresh, ensure }
}

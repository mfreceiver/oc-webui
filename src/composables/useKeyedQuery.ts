import { onScopeDispose, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue'

export interface KeyedQueryOptions<K, T> {
  key: Ref<K>
  initial: () => T
  fetcher: (key: K, signal: AbortSignal) => Promise<T>
  clearOnKeyChange?: boolean
}

export interface KeyedQuery<T> {
  data: Ref<T>
  loading: Ref<boolean>
  error: Ref<string | null>
  pending: ShallowRef<Promise<void>>
  load(): Promise<void>
  refresh(): Promise<void>
}

export function useKeyedQuery<K, T>(options: KeyedQueryOptions<K, T>): KeyedQuery<T> {
  const data = ref(options.initial()) as Ref<T>
  const loading = ref(false)
  const error = ref<string | null>(null)
  const pending = shallowRef(Promise.resolve())
  let owner = 0
  let started = false
  let active: { key: K; promise: Promise<void>; controller: AbortController } | null = null

  function execute(force: boolean): Promise<void> {
    started = true
    const key = options.key.value
    if (!force && active !== null && Object.is(active.key, key)) return active.promise
    const current = ++owner
    active?.controller.abort()
    const controller = new AbortController()
    loading.value = true
    error.value = null
    const promise = options.fetcher(key, controller.signal).then((value) => {
      if (owner === current) data.value = value
    }).catch((reason: unknown) => {
      if (owner === current && !controller.signal.aborted) error.value = reason instanceof Error ? reason.message : String(reason)
    }).finally(() => {
      if (owner === current) {
        loading.value = false
        active = null
      }
    })
    active = { key, promise, controller }
    pending.value = promise
    return promise
  }

  watch(options.key, () => {
    ++owner
    active?.controller.abort()
    active = null
    if (options.clearOnKeyChange !== false) data.value = options.initial()
    error.value = null
    loading.value = false
    if (started) void execute(true)
  }, { flush: 'sync' })

  onScopeDispose(() => { ++owner; active?.controller.abort() })
  return { data, loading, error, pending, load: () => execute(false), refresh: () => execute(true) }
}

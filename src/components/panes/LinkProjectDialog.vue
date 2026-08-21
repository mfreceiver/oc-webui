<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getDirectories } from '../../api/endpoints'
import type { DirectoryEntry } from '../../api/protocol'
import { directoryColor } from '../../composables/useDirectoryColor'
import { useProjectFavorites, normalizeDirKey } from '../../composables/useProjectFavorites'
import { dirBasename } from '../../utils/path'

/**
 * 关联项目对话框（redesign §2.4）：打开时 getDirectories() 过滤已关联项目，
 * 行 = 色点 + basename + 完整路径 + rootSessionCount；点击 = 幂等收藏并关闭；
 * 空态「没有更多可关联的项目」。
 */
const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  /** 关联成功后通知上层（directory 已 toggle 进 favorites）。 */
  linked: [directory: string]
}>()

const { favoriteKeys, addFavorite } = useProjectFavorites()

const loading = ref(false)
const error = ref<string | null>(null)
const directories = ref<DirectoryEntry[] | null>(null)

/** 候选目录：未 favorite 的目录。 */
const candidates = computed(() =>
  (directories.value ?? []).filter((d) => !favoriteKeys.value.has(normalizeDirKey(d.directory))),
)

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    directories.value = await getDirectories()
  } catch (err) {
    directories.value = null
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
  { immediate: true },
)

function onPick(directory: string): void {
  addFavorite(directory)
  emit('linked', directory)
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="dialog-overlay" @click.self="emit('close')">
      <div class="dialog" role="dialog" aria-modal="true" aria-label="关联项目">
        <h3 class="dialog__title">关联项目</h3>

        <p v-if="loading" class="dialog__state"><span class="spinner" /> 加载目录…</p>
        <template v-else-if="error">
          <p class="dialog__state dialog__state--error">目录加载失败：{{ error }}</p>
          <button type="button" class="dialog__retry" @click="load">重试</button>
        </template>
        <p v-else-if="candidates.length === 0" class="dialog__state">没有更多可关联的项目</p>

        <div v-else class="dialog__list">
          <button
            v-for="d in candidates"
            :key="d.directory"
            type="button"
            class="dialog__row"
            @click="onPick(d.directory)"
          >
            <span
              class="dialog__dot"
              :style="{ backgroundColor: directoryColor(d.directory) }"
              aria-hidden="true"
            />
            <span class="dialog__text">
              <span class="dialog__name">
                {{ dirBasename(d.directory) }}
                <span v-if="d.rootSessionCount != null" class="dialog__count">
                  {{ d.rootSessionCount }} 会话
                </span>
              </span>
              <span class="dialog__path">{{ d.directory }}</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.dialog-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: var(--scrim);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--sp-4);
}

.dialog {
  width: 100%;
  max-width: 480px;
  max-height: 70dvh;
  display: flex;
  flex-direction: column;
  background: var(--surface-raised);
  border: 1px solid var(--outline-variant);
  border-radius: var(--r-xl);
  box-shadow: var(--shadow-modal);
  padding: var(--sp-4);
  gap: var(--sp-3);
}

.dialog__title {
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
}

.dialog__state {
  font-size: var(--fs-small);
  color: var(--on-surface-variant);
  text-align: center;
  padding: var(--sp-4) 0;
}

.dialog__state--error {
  color: var(--error);
}

.dialog__retry {
  align-self: center;
  font-size: var(--fs-small);
  color: var(--primary);
  padding: var(--sp-1) var(--sp-3);
  border-radius: var(--r-pill);
}

.dialog__retry:hover {
  background: var(--surface-c);
}

.dialog__list {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
}

.dialog__row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  text-align: left;
}

.dialog__row:hover {
  background: var(--surface-c);
}

.dialog__dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.dialog__text {
  display: flex;
  flex-direction: column;
  gap: var(--sp-0);
  min-width: 0;
}

.dialog__name {
  font-size: var(--fs-body);
  font-weight: var(--fw-medium);
  color: var(--on-surface);
}

.dialog__count {
  font-size: var(--fs-caption);
  font-weight: var(--fw-regular);
  color: var(--on-surface-variant);
  margin-left: var(--sp-1);
}

.dialog__path {
  font-size: var(--fs-caption);
  color: var(--on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>

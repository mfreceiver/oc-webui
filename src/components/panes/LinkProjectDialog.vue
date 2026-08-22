<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { getDirectories } from '../../api/endpoints'
import type { DirectoryEntry } from '../../api/protocol'
import { directoryColor } from '../../composables/useDirectoryColor'
import { useProjectFavorites, normalizeDirKey } from '../../composables/useProjectFavorites'
import { dirBasename } from '../../utils/path'
import { IconAdd, IconClose } from '../chat/icons'

/**
 * 关联项目对话框（redesign §2.4）：打开时 getDirectories() 过滤已关联项目，
 * 行 = 色点 + basename + 完整路径 + 活跃会话计数（activeRootSessionCount，
 * 全归档目录标注「N 会话已归档」）；点击 = 幂等收藏并关闭；
 * 空态「没有更多可关联的项目」。
 */
const props = defineProps<{
  open: boolean
}>()

const emit = defineEmits<{
  close: []
  /** 切换至 FolderPickerDialog，避免同时存在两个 modal。 */
  browseDirectory: []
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

/**
 * 计数语义与关联后的展示对齐（LinkedProjectsSection/projectGroups 均只计
 * 未归档根会话）：优先用 activeRootSessionCount；全归档目录如实标注
 * 「N 会话已归档」，避免「弹窗 3 会话、关联后 0」的口径落差。
 */
function countLabel(d: DirectoryEntry): string | null {
  if (d.rootSessionCount == null) return null
  if (d.activeRootSessionCount != null) {
    if (d.activeRootSessionCount > 0) return `${d.activeRootSessionCount} 会话`
    if (d.rootSessionCount > 0) return `${d.rootSessionCount} 会话已归档`
    return '0 会话'
  }
  return `${d.rootSessionCount} 会话`
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="dialog-overlay" @click.self="emit('close')">
      <div class="dialog" role="dialog" aria-modal="true" aria-label="关联项目">
        <header class="dialog__header">
          <h3 class="dialog__title">关联项目</h3>
          <div class="dialog__actions">
            <button
              type="button"
              class="dialog__header-action"
              data-testid="link-project-browse"
              title="浏览目录选取"
              aria-label="浏览目录选取"
              @click="emit('browseDirectory')"
            >
              <IconAdd :size="18" />
            </button>
            <button
              type="button"
              class="dialog__header-action"
              data-testid="link-project-close"
              aria-label="关闭"
              @click="emit('close')"
            >
              <IconClose :size="16" />
            </button>
          </div>
        </header>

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
                <span v-if="countLabel(d) != null" class="dialog__count">
                  {{ countLabel(d) }}
                </span>
              </span>
              <span class="dialog__path truncate-single">{{ d.directory }}</span>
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

.dialog__header {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.dialog__title {
  min-width: 0;
  flex: 1;
  font-size: var(--fs-title);
  font-weight: var(--fw-semibold);
  color: var(--on-surface);
}

.dialog__actions {
  display: flex;
  flex: none;
  gap: var(--sp-1);
}

.dialog__header-action {
  width: var(--control-height);
  height: var(--control-height);
  display: grid;
  place-items: center;
  border-radius: var(--r-md);
  color: var(--on-surface-variant);
}

.dialog__header-action:hover {
  background: var(--surface-c);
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
}
</style>

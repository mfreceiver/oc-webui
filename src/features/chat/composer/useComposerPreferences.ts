import { ref, type Ref } from 'vue'

export interface ComposerModelSelection {
  providerID: string
  modelID: string
}

interface StoredSelection {
  agent: string | null
  model: ComposerModelSelection | null
}

interface StoredPreferences {
  version: 1
  directories: Record<string, StoredSelection>
}

export interface ComposerPreferences {
  readonly selectedAgent: Ref<string | null>
  readonly selectedModel: Ref<ComposerModelSelection | null>
  selectAgent(value: string | null): void
  selectModel(value: ComposerModelSelection | null): void
}

const STORAGE_KEY = 'oc-webui:composer-selection:v1'

function emptyPreferences(): StoredPreferences {
  return { version: 1, directories: {} }
}

function readPreferences(): StoredPreferences {
  if (typeof localStorage === 'undefined') return emptyPreferences()
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '')
    if (typeof parsed !== 'object' || parsed === null) return emptyPreferences()
    const source = parsed as Partial<StoredPreferences>
    if (source.version !== 1 || typeof source.directories !== 'object' || source.directories === null) {
      return emptyPreferences()
    }
    return { version: 1, directories: { ...source.directories } }
  } catch {
    return emptyPreferences()
  }
}

function validSelection(value: unknown): StoredSelection {
  if (typeof value !== 'object' || value === null) return { agent: null, model: null }
  const source = value as Partial<StoredSelection>
  const agent = typeof source.agent === 'string' && source.agent.trim() !== '' ? source.agent : null
  const modelSource = source.model
  const model = typeof modelSource === 'object' && modelSource !== null
    && typeof modelSource.providerID === 'string' && modelSource.providerID !== ''
    && typeof modelSource.modelID === 'string' && modelSource.modelID !== ''
    ? { providerID: modelSource.providerID, modelID: modelSource.modelID }
    : null
  return { agent, model }
}

export function useComposerPreferences(directory: string): ComposerPreferences {
  const stored = readPreferences()
  const initial = validSelection(stored.directories[directory])
  const selectedAgent = ref<string | null>(initial.agent)
  const selectedModel = ref<ComposerModelSelection | null>(initial.model)

  function persist(): void {
    if (typeof localStorage === 'undefined') return
    try {
      const preferences = readPreferences()
      preferences.directories[directory] = {
        agent: selectedAgent.value,
        model: selectedModel.value === null ? null : { ...selectedModel.value },
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
    } catch {
      // Storage can be unavailable (privacy mode/quota). Selection remains valid in-memory.
    }
  }

  return {
    selectedAgent,
    selectedModel,
    selectAgent(value) { selectedAgent.value = value; persist() },
    selectModel(value) { selectedModel.value = value; persist() },
  }
}

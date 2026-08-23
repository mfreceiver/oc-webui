import type { JsonObject, MessagePart, PartFile } from '../api/contracts'
import type { PartEntity, ToolCategory } from './domain'

export type UiPartPhase = 'live' | 'settled'

interface UiPartBase {
  id: string
  messageID: string
  phase: UiPartPhase
}

export interface TextUiPart extends UiPartBase {
  kind: 'text' | 'reasoning'
  text: string
}

export interface ToolUiPart extends UiPartBase {
  kind: 'tool'
  toolName: string | null
  toolCategory: ToolCategory
  state: JsonObject | null
}

export interface PatchUiPart extends UiPartBase {
  kind: 'patch'
  files: readonly PartFile[]
  filesTotal: number | null
  state: JsonObject | null
}

export interface QuestionUiPart extends UiPartBase {
  kind: 'question'
  state: JsonObject | null
}

export interface StepUiPart extends UiPartBase {
  kind: 'step'
  state: JsonObject | null
}

export interface UnknownUiPart extends UiPartBase {
  kind: 'unknown'
  wireType: string
  raw: MessagePart
}

export type UiPart =
  | TextUiPart
  | ToolUiPart
  | PatchUiPart
  | QuestionUiPart
  | StepUiPart
  | UnknownUiPart

export function buildBlocks(parts: readonly PartEntity[], phase: UiPartPhase): readonly UiPart[] {
  return parts.map((part): UiPart => {
    const base = { id: part.id, messageID: part.messageID, phase }
    switch (part.kind) {
      case 'text':
      case 'reasoning':
        return { ...base, kind: part.kind, text: part.text ?? '' }
      case 'tool':
        return {
          ...base,
          kind: 'tool',
          toolName: part.toolName,
          toolCategory: part.toolCategory ?? 'other',
          state: part.state,
        }
      case 'patch':
        return {
          ...base,
          kind: 'patch',
          files: part.files,
          filesTotal: part.filesTotal,
          state: part.state,
        }
      case 'question':
        return { ...base, kind: 'question', state: part.state }
      case 'step':
        return { ...base, kind: 'step', state: part.state }
      case 'unknown':
        return { ...base, kind: 'unknown', wireType: part.wireType, raw: part.raw }
    }
  })
}

import { onScopeDispose, type InjectionKey } from 'vue'
import { ErrorStore } from '../../state/ErrorStore'
import { WorkflowStore } from '../../state/WorkflowStore'
import { sessionKey } from '../../state/domain'
import { createChatSessionController, type ChatSessionController } from '../chat/controllers/useChatSessionController'

export interface WorkspaceControllers {
  readonly errors: ErrorStore
  readonly workflow: WorkflowStore
  chat(directory: string, sessionID: string): ChatSessionController
  find(directory: string, sessionID: string): ChatSessionController | null
  dispose(): void
}

export const WORKSPACE_CONTROLLERS: InjectionKey<WorkspaceControllers> = Symbol('WorkspaceControllers')

export function createWorkspaceControllers(): WorkspaceControllers {
  const chats = new Map<string, ChatSessionController>()
  const errors = new ErrorStore()
  const workflow = new WorkflowStore()
  let disposed = false
  const controllers: WorkspaceControllers = {
    errors,
    workflow,
    chat(directory, sessionID) {
      if (disposed) throw new Error('WorkspaceControllers is disposed')
      const key = sessionKey(directory, sessionID)
      const existing = chats.get(key)
      if (existing !== undefined) return existing
      const controller = createChatSessionController({ directory, sessionID })
      chats.set(key, controller)
      return controller
    },
    find(directory, sessionID) { return chats.get(sessionKey(directory, sessionID)) ?? null },
    dispose() {
      if (disposed) return
      disposed = true
      for (const controller of chats.values()) controller.dispose()
      chats.clear()
      errors.dispose()
      workflow.dispose()
    },
  }
  onScopeDispose(controllers.dispose)
  return controllers
}

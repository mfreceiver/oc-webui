import { inject, type InjectionKey } from 'vue'

export interface WorkspacePaneController {
  toggleLeft(): void
  toggleRight(): void
}

export const WORKSPACE_PANE_CONTROLLER: InjectionKey<WorkspacePaneController> = Symbol('WorkspacePaneController')

export function useWorkspacePaneController(): WorkspacePaneController {
  const controller = inject(WORKSPACE_PANE_CONTROLLER)
  if (controller === undefined) throw new Error('Workspace pane controls require WorkspacePaneController')
  return controller
}

import { canvasService } from '@main/services/CanvasService'
import type { canvasRequestSchemas } from '@shared/ipc/schemas/canvas'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const canvasHandlers: IpcHandlersFor<typeof canvasRequestSchemas> = {
  'canvas.open': async (input) => canvasService.open(input.workspacePath, input.relativePath),
  'canvas.create': async (input) => canvasService.create(input.workspacePath),
  'canvas.import_image': async (input) => canvasService.importImage(input.workspacePath, input.sourcePath),
  'canvas.import_media': async (input) => canvasService.importMedia(input.workspacePath, input.sourcePath, input.kind),
  'canvas.import_svg': async (input) => canvasService.importSvg(input.workspacePath, input.sourcePath),
  'canvas.apply_patch': async (input) => canvasService.applyPatch(input, 'ui')
}

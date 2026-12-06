import { canvasService } from '@main/services/CanvasService'
import { ListCanvasesQuerySchema, type CanvasSchemas } from '@shared/data/api/schemas/canvases'
import type { HandlersFor } from '@shared/data/api/types'

export const canvasHandlers: HandlersFor<CanvasSchemas> = {
  '/canvases': {
    GET: async ({ query }) => canvasService.list(ListCanvasesQuerySchema.parse(query).workspaceId)
  },
  '/canvases/:id': {
    GET: async ({ params }) => canvasService.getById(params.id)
  }
}

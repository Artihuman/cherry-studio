import * as z from 'zod'

export const ListCanvasesQuerySchema = z.strictObject({
  workspaceId: z.string().min(1)
})
export type ListCanvasesQuery = z.infer<typeof ListCanvasesQuerySchema>

export interface CanvasEntity {
  id: string
  workspaceId: string
  relativePath: string
  title: string
  revision: number
  contentHash: string
  itemCount: number
  createdAt: string
  updatedAt: string
}

export type CanvasSchemas = {
  '/canvases': {
    GET: {
      query: ListCanvasesQuery
      response: CanvasEntity[]
    }
  }
  '/canvases/:id': {
    GET: {
      params: { id: string }
      response: CanvasEntity
    }
  }
}

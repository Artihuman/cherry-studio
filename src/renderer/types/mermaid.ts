import type { MermaidLayout, MermaidTheme } from '@cherrystudio/ui/mermaid'

/** One render, posted to `mermaid.worker`. */
export interface MermaidRenderRequest {
  id: number
  source: string
  theme: MermaidTheme
  diagramId: string
}

export type MermaidRenderResponse = { id: number; svg: string } | { id: number; error: string }

/** One parse+layout pass, posted to `mermaid.worker`; the result feeds the canvas importer. */
export interface MermaidLayoutRequest {
  id: number
  kind: 'layout'
  source: string
}

export type MermaidLayoutResponse =
  | { id: number; kind: 'layout'; layout: MermaidLayout }
  | { id: number; kind: 'layout-error'; error: string }

export type MermaidWorkerRequest = MermaidRenderRequest | MermaidLayoutRequest
export type MermaidWorkerResponse = MermaidRenderResponse | MermaidLayoutResponse

export function isMermaidLayoutRequest(request: MermaidWorkerRequest): request is MermaidLayoutRequest {
  return 'kind' in request && request.kind === 'layout'
}

export function isMermaidLayoutResponse(response: MermaidWorkerResponse): response is MermaidLayoutResponse {
  return 'kind' in response && (response.kind === 'layout' || response.kind === 'layout-error')
}

import { layoutMermaid, renderMermaidSvg } from '@cherrystudio/ui/mermaid'
import { isMermaidLayoutRequest, type MermaidWorkerRequest, type MermaidWorkerResponse } from '@renderer/types/mermaid'

/** Merman rejects with plain objects that are not `Error` instances, so the message is read defensively. */
function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return String(error)
}

async function handle(request: MermaidWorkerRequest): Promise<MermaidWorkerResponse> {
  if (isMermaidLayoutRequest(request)) {
    try {
      return { id: request.id, kind: 'layout', layout: await layoutMermaid(request.source) }
    } catch (error) {
      return { id: request.id, kind: 'layout-error', error: toMessage(error) }
    }
  }
  try {
    return {
      id: request.id,
      svg: await renderMermaidSvg(request.source, { theme: request.theme, diagramId: request.diagramId })
    }
  } catch (error) {
    return { id: request.id, error: toMessage(error) }
  }
}

self.onmessage = async ({ data }: MessageEvent<MermaidWorkerRequest>) => {
  self.postMessage(await handle(data))
}

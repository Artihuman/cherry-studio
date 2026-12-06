import { createFileRoute } from '@tanstack/react-router'

import CanvasPage from '@renderer/pages/canvas/CanvasPage'

export const Route = createFileRoute('/app/canvas')({
  component: CanvasPage
})

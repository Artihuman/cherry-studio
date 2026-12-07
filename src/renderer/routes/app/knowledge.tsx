import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'

import { KnowledgePage, parseKnowledgeRouteSearch } from '@renderer/features/knowledge'

export const Route = createFileRoute('/app/knowledge')({
  validateSearch: (search) => parseKnowledgeRouteSearch(search),
  component: KnowledgeRoute
})

function KnowledgeRoute() {
  const { baseId } = Route.useSearch()
  const navigate = Route.useNavigate()
  const handleBaseIdChange = useCallback(
    (nextBaseId?: string) => void navigate({ search: nextBaseId ? { baseId: nextBaseId } : {}, replace: true }),
    [navigate]
  )
  return <KnowledgePage baseId={baseId} onBaseIdChange={handleBaseIdChange} />
}

import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

import { createUpdateTimestamps, uuidPrimaryKey } from './_columnHelpers'
import { agentWorkspaceTable } from './agentWorkspace'

/** Derived index for a workspace-owned `.canvas.json` file. File bytes remain authoritative. */
export const canvasTable = sqliteTable(
  'canvas',
  {
    id: uuidPrimaryKey(),
    workspaceId: text()
      .notNull()
      .references(() => agentWorkspaceTable.id, { onDelete: 'cascade' }),
    relativePath: text().notNull(),
    title: text().notNull(),
    revision: integer().notNull().default(0),
    contentHash: text().notNull(),
    itemCount: integer().notNull().default(0),
    ...createUpdateTimestamps
  },
  (table) => [
    uniqueIndex('canvas_workspace_path_unique_idx').on(table.workspaceId, table.relativePath),
    index('canvas_workspace_updated_idx').on(table.workspaceId, table.updatedAt)
  ]
)

export type CanvasRow = typeof canvasTable.$inferSelect

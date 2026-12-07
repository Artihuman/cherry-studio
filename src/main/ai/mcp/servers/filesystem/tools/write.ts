import fs from 'fs/promises'
import path from 'path'

import type { CallToolResult } from '@modelcontextprotocol/server'
import * as z from 'zod'

import { canvasService } from '@main/services/CanvasService'
import { AbsoluteFilePathSchema } from '@shared/types/file'

import { logger, validatePath } from '../types'

// Schema definition
export const WriteToolSchema = z.object({
  file_path: z.string().describe('The path to the file to write'),
  content: z.string().describe('The content to write to the file')
})

// Tool definition with detailed description
export const writeToolDefinition = {
  description: `Write a workspace file, overwriting it. Read the existing file first and prefer edit for small changes.`,
  inputSchema: WriteToolSchema
}

// Handler implementation
export async function handleWriteTool(args: z.infer<typeof WriteToolSchema>, baseDir: string): Promise<CallToolResult> {
  const filePath = args.file_path
  const validPath = await validatePath(filePath, baseDir)

  // Create parent directory if it doesn't exist
  const parentDir = path.dirname(validPath)
  try {
    await fs.mkdir(parentDir, { recursive: true })
  } catch (error: any) {
    if (error.code !== 'EEXIST') {
      throw new Error(`Failed to create parent directory: ${error.message}`)
    }
  }

  // Check if file exists (for logging)
  let isOverwrite = false
  try {
    await fs.stat(validPath)
    isOverwrite = true
  } catch {
    // File doesn't exist, that's fine
  }

  // Write the file
  const absolutePath = AbsoluteFilePathSchema.parse(validPath)
  // A canvas document that does not parse is worse than a missing file: it
  // would be committed here and then dropped from every canvas list, leaving
  // bytes on disk that nothing can open. Reject it before the write.
  await canvasService.assertWritableCanvasContent(absolutePath, args.content)
  try {
    await fs.writeFile(validPath, args.content, 'utf-8')
  } catch (error: any) {
    throw new Error(`Failed to write file: ${error.message}`)
  }

  // Keep the canvas mirror in step with the file. Without this a canvas
  // written here never gets a mirror row and never shows up in the canvas
  // list; `syncFileWrite` ignores paths that are not canvas documents.
  canvasService.syncFileWrite(absolutePath, new TextEncoder().encode(args.content))

  // Log the operation
  logger.info('File written', {
    path: validPath,
    overwrite: isOverwrite,
    size: args.content.length
  })

  // Format output
  const relativePath = path.relative(baseDir, validPath)
  const action = isOverwrite ? 'Updated' : 'Created'
  const lines = args.content.split('\n').length

  return {
    content: [
      {
        type: 'text',
        text: `${action} file: ${relativePath}\n` + `Size: ${args.content.length} bytes\n` + `Lines: ${lines}`
      }
    ]
  }
}

/**
 * Renderer entry point for the canvas document helpers.
 *
 * The implementation lives in `@shared/types/canvasDocument` so the Editor and the
 * main-process Agent tools run the exact same code. This file stays as the module the
 * CanvasEditor components import — keep it a pure re-export barrel and do not add
 * implementations here, or the two processes will drift apart again. The export list is
 * explicit on purpose: it is the renderer's public surface and must not silently grow.
 */

export {
  addCanvasItem,
  appearanceSchema,
  applyAppearanceToItems,
  applyCanvasOperations,
  bumpCanvasRevision,
  CANVAS_AUDIO_EXTENSIONS,
  CANVAS_DUPLICATE_OFFSET,
  CANVAS_FILE_SUFFIX,
  CANVAS_IMAGE_EXTENSIONS,
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CANVAS_SCHEMA_VERSION,
  CANVAS_SVG_EXTENSIONS,
  CANVAS_VIDEO_EXTENSIONS,
  createConnectorItem,
  createDiagramNodeItem,
  createEmptyCanvasDocument,
  createFrameItem,
  createImageItem,
  createMediaItem,
  createRectangleItem,
  createSvgItem,
  createTextItem,
  duplicateCanvasItem,
  duplicateCanvasItems,
  isCanvasFilePath,
  isCanvasPositionedItem,
  moveCanvasItem,
  moveCanvasItems,
  nudgeCanvasItem,
  nudgeCanvasItems,
  parseCanvasDocument,
  removeCanvasItem,
  removeCanvasItems,
  reorderCanvasItem,
  resizeCanvasItem,
  sanitizeCanvasAppearance,
  serializeCanvasDocument,
  updateCanvasText,
  type CanvasAppearance,
  type CanvasDocument,
  type CanvasItem,
  type CanvasPositionedItem
} from '@shared/types/canvasDocument'

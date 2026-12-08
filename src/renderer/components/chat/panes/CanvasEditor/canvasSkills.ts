/**
 * Renderer entry point for the canvas skill recipes.
 *
 * The implementation lives in `@shared/types/canvasSkills` so the Editor toolbar and the
 * Agent's `canvas` tool (`action: 'skill'`) build identical layouts. Keep this file a pure
 * re-export barrel.
 */

export { buildCanvasSkill, CANVAS_SKILLS, type CanvasSkill, type CanvasSkillParams } from '@shared/types/canvasSkills'

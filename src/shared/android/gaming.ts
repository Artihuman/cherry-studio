import * as z from 'zod'

import { androidKeyCodeSchema } from '@shared/ipc/schemas/android'

export const androidKeymapTapBindingSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal('tap'),
  key: z.string().min(1).max(24),
  label: z.string().min(1).max(24),
  xRatio: z.number().min(0).max(1),
  yRatio: z.number().min(0).max(1)
})

export const androidKeymapDpadBindingSchema = z.strictObject({
  id: z.string().min(1),
  type: z.literal('dpad'),
  upKey: z.string().min(1).max(24),
  downKey: z.string().min(1).max(24),
  leftKey: z.string().min(1).max(24),
  rightKey: z.string().min(1).max(24),
  centerXRatio: z.number().min(0).max(1),
  centerYRatio: z.number().min(0).max(1),
  radiusRatio: z.number().min(0.03).max(0.35)
})

export const androidKeymapBindingSchema = z.discriminatedUnion('type', [
  androidKeymapTapBindingSchema,
  androidKeymapDpadBindingSchema
])

export const androidKeymapProfileSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1).max(64),
  bindings: z.array(androidKeymapBindingSchema).max(40)
})

export type AndroidKeymapTapBinding = z.infer<typeof androidKeymapTapBindingSchema>
export type AndroidKeymapDpadBinding = z.infer<typeof androidKeymapDpadBindingSchema>
export type AndroidKeymapBinding = z.infer<typeof androidKeymapBindingSchema>
export type AndroidKeymapProfile = z.infer<typeof androidKeymapProfileSchema>

export const androidMacroStepSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('tap'),
    x: z.number().min(0),
    y: z.number().min(0)
  }),
  z.strictObject({
    type: z.literal('long_press'),
    x: z.number().min(0),
    y: z.number().min(0),
    durationMs: z.number().int().min(300).max(5000).optional()
  }),
  z.strictObject({
    type: z.literal('swipe'),
    fromX: z.number().min(0),
    fromY: z.number().min(0),
    toX: z.number().min(0),
    toY: z.number().min(0),
    durationMs: z.number().int().min(50).max(5000).optional()
  }),
  z.strictObject({
    type: z.literal('key'),
    key: androidKeyCodeSchema
  }),
  z.strictObject({
    type: z.literal('text'),
    text: z.string().min(1).max(1000)
  }),
  z.strictObject({
    type: z.literal('wait'),
    ms: z.number().int().min(50).max(30000)
  })
])

export const androidMacroSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1).max(64),
  repeat: z.number().int().min(1).max(20).optional(),
  steps: z.array(androidMacroStepSchema).min(1).max(100)
})

export type AndroidMacroStep = z.infer<typeof androidMacroStepSchema>
export type AndroidMacro = z.infer<typeof androidMacroSchema>

export const DEFAULT_KEYMAP_PRESETS: AndroidKeymapProfile[] = [
  {
    id: 'moba-arpg',
    name: 'MOBA / ARPG (WASD)',
    bindings: [
      {
        id: 'dpad-wasd',
        type: 'dpad',
        upKey: 'w',
        downKey: 's',
        leftKey: 'a',
        rightKey: 'd',
        centerXRatio: 0.18,
        centerYRatio: 0.74,
        radiusRatio: 0.12
      },
      { id: 'skill-q', type: 'tap', key: 'q', label: 'Q', xRatio: 0.74, yRatio: 0.78 },
      { id: 'skill-e', type: 'tap', key: 'e', label: 'E', xRatio: 0.8, yRatio: 0.66 },
      { id: 'skill-r', type: 'tap', key: 'r', label: 'R', xRatio: 0.88, yRatio: 0.56 },
      { id: 'attack-space', type: 'tap', key: ' ', label: 'Space', xRatio: 0.88, yRatio: 0.82 }
    ]
  },
  {
    id: 'fps-shooter',
    name: 'FPS / Shooter',
    bindings: [
      {
        id: 'dpad-wasd',
        type: 'dpad',
        upKey: 'w',
        downKey: 's',
        leftKey: 'a',
        rightKey: 'd',
        centerXRatio: 0.16,
        centerYRatio: 0.75,
        radiusRatio: 0.12
      },
      { id: 'fire-f', type: 'tap', key: 'f', label: 'F', xRatio: 0.86, yRatio: 0.72 },
      { id: 'jump-space', type: 'tap', key: ' ', label: 'Jump', xRatio: 0.9, yRatio: 0.58 },
      { id: 'reload-r', type: 'tap', key: 'r', label: 'R', xRatio: 0.76, yRatio: 0.86 }
    ]
  },
  {
    id: 'custom',
    name: 'Custom',
    bindings: []
  }
]

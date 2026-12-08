/**
 * SF Symbols-style icon specification.
 *
 * Editor toolbars should use one consistent outline language instead of
 * per-tool one-off stroke widths. This module is a spec encoded as constants:
 * it has no React dependency and is fully tree-shakeable.
 *
 * Rules:
 * 1. Stroke width stays in the 1.5–2px range; 1.75px is the default.
 * 2. Size ladder is 18 / 20 / 24px. Never invent in-between sizes.
 * 3. Outline is the default variant. Use the filled variant ONLY for the
 *    selected/active state of the same glyph — never as the only form of an
 *    icon, and never fake fill with opacity or CSS filters.
 * 4. Icons inherit `currentColor`; they do not own a brand color.
 * 5. Decorative icons must stay `aria-hidden`; add an accessible name on the
 *    interactive parent (button) instead of on the SVG.
 */

/** Accepted outline stroke widths for SF Symbols-style glyphs (px). */
export const SF_SYMBOL_STROKE_WIDTH = {
  /** Default for the 18/20/24px ladder. */
  regular: 1.75,
  /** Thinnest permitted stroke. */
  minimum: 1.5,
  /** Thickest permitted stroke. */
  maximum: 2
} as const

/** Canonical icon size ladder (px). */
export const SF_SYMBOL_SIZES = {
  /** Inline/secondary actions. */
  small: 18,
  /** Toolbar default. */
  medium: 20,
  /** Primary actions and empty states. */
  large: 24
} as const

/** Named step in {@link SF_SYMBOL_SIZES}. */
export type SfSymbolSize = keyof typeof SF_SYMBOL_SIZES

/** Options for {@link sfSymbolAttributes}. */
export interface SfSymbolProps {
  /** Named ladder step, or an explicit pixel size. Defaults to `medium`. */
  size?: SfSymbolSize | number
  /** Filled variant, reserved for selected/active states. Defaults to `false`. */
  filled?: boolean
  /** Stroke width override, clamped to the 1.5–2px range. */
  strokeWidth?: number
}

/** Ready-to-spread SVG attributes for an SF Symbols-style icon. */
export interface SfSymbolSvgAttributes {
  width: number
  height: number
  viewBox: string
  fill: 'none' | 'currentColor'
  stroke: 'currentColor'
  strokeWidth: number
  strokeLinecap: 'round'
  strokeLinejoin: 'round'
  'aria-hidden': true
  focusable: 'false'
}

/**
 * Builds consistent SVG attributes from the shared spec.
 *
 * @example
 * <svg {...sfSymbolAttributes({ size: 'small' })}>
 *   <path d="..." />
 * </svg>
 */
export function sfSymbolAttributes(props: SfSymbolProps = {}): SfSymbolSvgAttributes {
  const { size = 'medium', filled = false, strokeWidth = SF_SYMBOL_STROKE_WIDTH.regular } = props
  const pixels = typeof size === 'number' ? size : SF_SYMBOL_SIZES[size]
  const clampedStroke = Math.min(
    SF_SYMBOL_STROKE_WIDTH.maximum,
    Math.max(SF_SYMBOL_STROKE_WIDTH.minimum, strokeWidth)
  )

  return {
    width: pixels,
    height: pixels,
    viewBox: '0 0 24 24',
    fill: filled ? 'currentColor' : 'none',
    stroke: 'currentColor',
    strokeWidth: clampedStroke,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    focusable: 'false'
  }
}

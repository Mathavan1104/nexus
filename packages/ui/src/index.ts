/**
 * @nexus/ui — the NEXUS design system.
 *
 * Tokens first, components second: the score ramps, elevation ladder, and motion scale
 * are the contract, and the components are just the first consumers of it. Charts,
 * screens, and future surfaces read the same constants rather than re-deriving colours,
 * which is what keeps the product looking like one system.
 *
 * Per boundaries.js this package may import @nexus/core only — never db or ai. A
 * component that can query is a component that can be slow in a way no one can see.
 */

export * from './tokens.ts'
export * from './color.ts'
export * from './scores.ts'
export * from './motion.ts'
export * from './types.ts'
export { cn } from './cn.ts'

export { Kbd, keyCap, parseCombo, type KbdProps, type KbdSize, type KeyCap } from './primitives/Kbd.tsx'
export { ScoreBadge, type ScoreBadgeProps } from './primitives/ScoreBadge.tsx'
export {
  ScoreRing,
  SCORE_RING_SIZES,
  type ScoreRingProps,
  type ScoreRingSize,
  type NumeralPlacement,
} from './primitives/ScoreRing.tsx'

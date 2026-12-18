'use client'

/**
 * Motion: spring configs, the reduced-motion mapping, and the hook every animated
 * component asks first — doc 07 §2.8 and §7.
 *
 * §7 requires the reduced-motion mapping to be "centralized in motion.ts, not
 * per-component ad-hoc", and that requirement is doing real work: the failure mode of
 * per-component handling is not that one component animates when it shouldn't, it is that
 * *most* components respect the preference and a few do not, which is worse than none —
 * the user cannot predict the product, so they stop trusting it.
 *
 * Two inputs, one answer. The OS preference and the Settings override (doc 07 §5.10) both
 * feed `useMotionSafe()`, and the same pair drives the CSS variables in tokens.css, so
 * JS-driven and CSS-driven animation can never disagree.
 */

import { createContext, useContext, useSyncExternalStore } from 'react'
import { DURATION_MS, EASING, REDUCED_MOTION, type DurationName } from './tokens.ts'

/**
 * Spring configs for the Motion library (ADR-015).
 *
 * Nothing bounces: damping is set so overshoot stays ≤ 1%. A bouncing panel in a tool
 * someone uses for eight hours is a novelty for the first day and an irritant thereafter.
 */
export const springs = {
  /** Command palette, peeks — appears fast, settles immediately. */
  snappy: { type: 'spring', stiffness: 550, damping: 42, mass: 0.9 },
  /** Dock, panels — visible travel, no impatience. */
  gentle: { type: 'spring', stiffness: 260, damping: 32, mass: 1 },
  /** Graph layout — slow enough that the eye can follow nodes to their new positions. */
  settle: { type: 'spring', stiffness: 170, damping: 26, mass: 1 },
} as const

export type SpringName = keyof typeof springs

/**
 * The single reduced-motion substitute for every spring above (§7). One replacement, not
 * three, because the point is to remove travel — three differently-timed fades would be
 * re-introducing the choreography the preference asked us to drop.
 */
export const reducedTransition = {
  type: 'tween',
  duration: REDUCED_MOTION.fadeMs / 1000,
  ease: 'linear',
} as const

export type MotionTransition = (typeof springs)[SpringName] | typeof reducedTransition

/** The transition a component should hand to Motion, given the resolved preference. */
export function motionTransition(name: SpringName, motionSafe: boolean): MotionTransition {
  return motionSafe ? springs[name] : reducedTransition
}

/* ───────────────────────────── Duration resolution ─────────────────────────────── */

/** A fade or opacity change: shortened under reduced motion, never removed. */
export function resolveDurationMs(name: DurationName, motionSafe: boolean): number {
  if (motionSafe) return DURATION_MS[name]
  return Math.min(DURATION_MS[name], REDUCED_MOTION.fadeMs)
}

/**
 * Travel — an arc sweep, a slide, a scale. Cut to zero under reduced motion rather than
 * shortened: a faster sweep is still a sweep, and movement is what the preference is
 * about.
 */
export const resolveSweepMs = (motionSafe: boolean): number =>
  motionSafe ? DURATION_MS.slow : REDUCED_MOTION.sweepMs

export const resolveEasing = (name: keyof typeof EASING, motionSafe: boolean): string =>
  motionSafe ? EASING[name] : REDUCED_MOTION.easing

/* ───────────────────────────── The preference ──────────────────────────────────── */

export const MOTION_PREFERENCES = ['system', 'reduced', 'full'] as const
export type MotionPreference = (typeof MOTION_PREFERENCES)[number]

/**
 * The Settings override (§5.10 → Appearance → reduced-motion override). `system` defers to
 * the OS; the other two win over it in both directions, because a user who wants motion
 * off *in this app* should not have to change an OS-wide setting to get it.
 */
export const MotionPreferenceContext = createContext<MotionPreference>('system')

const REDUCE_QUERY = '(prefers-reduced-motion: reduce)'

function reduceQuery(): MediaQueryList | null {
  // Guarded for server rendering and for test environments (jsdom ships no matchMedia).
  // Treating "cannot ask" as "no preference expressed" keeps the shell renderable.
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  return window.matchMedia(REDUCE_QUERY)
}

const subscribeToReduceQuery = (onStoreChange: () => void): (() => void) => {
  const query = reduceQuery()
  if (query === null) return () => {}
  query.addEventListener('change', onStoreChange)
  return () => {
    query.removeEventListener('change', onStoreChange)
  }
}

const getReduceSnapshot = (): boolean => reduceQuery()?.matches ?? false

// Server render assumes no preference; the store corrects on hydration. Safe because
// nothing animates on mount (§4 ScoreRing: "never on mount"), so there is no first-frame
// animation for a mismatch to let slip through.
const getReduceServerSnapshot = (): boolean => false

/** Raw OS preference, ignoring the Settings override. Prefer `useMotionSafe()`. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeToReduceQuery,
    getReduceSnapshot,
    getReduceServerSnapshot,
  )
}

/** `true` when this render may animate. The one question components ask. */
export function useMotionSafe(): boolean {
  const preference = useContext(MotionPreferenceContext)
  const systemReduced = usePrefersReducedMotion()
  if (preference === 'reduced') return false
  if (preference === 'full') return true
  return !systemReduced
}

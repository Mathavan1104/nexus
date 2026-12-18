'use client'

import { useId, type CSSProperties, type KeyboardEvent, type ReactElement } from 'react'
import { cn } from '../cn.ts'
import { resolveEasing, resolveSweepMs, useMotionSafe } from '../motion.ts'
import {
  clampScore,
  confidenceDashArray,
  confidenceDashSegments,
  formatScore,
  scoreAriaText,
  scoreBand,
  scoreColorVar,
  trendGlyph,
  type ScoreTrend,
} from '../scores.ts'
import type { ScoreKind } from '../tokens.ts'
import type { EntityRef } from '../types.ts'

/**
 * ScoreRing — the canonical score display (doc 07 §1.3, §4.2).
 *
 * Importance, priority, and risk render through this component and its badge sibling
 * everywhere in the product. That is the point: one component family means one colour
 * system, one accessibility contract, and one place where "what does a 71 look like"
 * is decided.
 *
 * Three things are always true of a rendered ring:
 *
 *  1. **The numeral is printed.** Colour is never the sole channel (§2.3).
 *  2. **Uncertainty is visible.** Low confidence disintegrates the ring into dashes;
 *     a floor-only score draws as a thin outline. Neither is an error state — they are
 *     the honest states ADR-019 requires the UI to have designs for.
 *  3. **Provenance is one keystroke away.** Given `onWhy`, the ring is a real button
 *     bound to `W` (§3.4).
 */

export const SCORE_RING_SIZES = ['sm', 'md', 'lg'] as const
export type ScoreRingSize = (typeof SCORE_RING_SIZES)[number]

export type NumeralPlacement = 'auto' | 'inside' | 'beside'

interface RingGeometry {
  /** Outer box, px (§4.2: 16 / 24 / 40). */
  readonly box: number
  readonly stroke: number
  /** The floor-only outline. Deliberately under half the refined weight so the
   *  difference survives a glance at 16px. */
  readonly floorStroke: number
  readonly numeralFontPx: number
}

const GEOMETRY: Readonly<Record<ScoreRingSize, RingGeometry>> = {
  sm: { box: 16, stroke: 2, floorStroke: 0.75, numeralFontPx: 11 },
  md: { box: 24, stroke: 2.5, floorStroke: 1, numeralFontPx: 12 },
  lg: { box: 40, stroke: 3.5, floorStroke: 1.5, numeralFontPx: 13 },
}

export interface ScoreRingProps {
  /** 0–100. Out-of-range values are clamped rather than rejected — a score arriving
   *  malformed is a data bug worth seeing pinned at the rail, not a blank UI. */
  readonly value: number
  readonly kind: ScoreKind
  readonly size?: ScoreRingSize
  /** 0–1. Below 0.5 the ring dashes, with density rising as confidence falls. */
  readonly confidence?: number
  readonly trend?: ScoreTrend
  /** ADR-019: the algorithmic floor is showing and no LLM refinement exists yet. */
  readonly floorOnly?: boolean
  /** `W` / click → Inspector provenance chain. Presence makes the ring focusable. */
  readonly onWhy?: () => void
  /** Carried into `data-entity-*` so the Inspector deep-link needs no extra plumbing. */
  readonly entityRef?: EntityRef
  /** `auto` prints the numeral inside at `lg` and beside the ring below it — two digits
   *  inside a 16px circle would be unreadable, and an unreadable numeral is not a
   *  redundant channel. */
  readonly numeralPlacement?: NumeralPlacement
  readonly className?: string
}

export function ScoreRing(props: ScoreRingProps): ReactElement {
  const {
    value,
    kind,
    size = 'md',
    confidence,
    trend,
    floorOnly = false,
    onWhy,
    entityRef,
    numeralPlacement = 'auto',
    className,
  } = props

  const motionSafe = useMotionSafe()

  // useId is unique per component instance but contains characters (":" in React 18,
  // "«»" in 19) that are legal in an id attribute yet awkward in a url(#…) reference.
  // Stripping them keeps the mask reference portable across React versions.
  const instanceId = `nx-ring-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  const geometry = GEOMETRY[size]
  const strokeWidth = floorOnly ? geometry.floorStroke : geometry.stroke
  const center = geometry.box / 2
  const radius = (geometry.box - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius

  const score = clampScore(value)
  const band = scoreBand(score)
  const arcLength = (score / 100) * circumference
  const dashArray = confidence === undefined ? null : confidenceDashArray(confidence, circumference)
  const dashSegments = confidence === undefined ? 0 : confidenceDashSegments(confidence)

  const placement: Exclude<NumeralPlacement, 'auto'> =
    numeralPlacement === 'auto' ? (size === 'lg' ? 'inside' : 'beside') : numeralPlacement

  const ariaText = scoreAriaText({
    kind,
    value: score,
    ...(confidence === undefined ? {} : { confidence }),
    ...(trend === undefined ? {} : { trend }),
    floorOnly,
  })

  /**
   * The sweep animates on value change and not on mount — for free, and deliberately so.
   * A CSS transition has nothing to interpolate from on first paint, so the arc simply
   * appears; on a later render the dash offset moves and the transition engages. Driving
   * this from a mounted-ref would produce the same result with a hydration hazard.
   */
  const sweepStyle: CSSProperties = {
    transition: `stroke-dashoffset ${resolveSweepMs(motionSafe)}ms ${resolveEasing('out', motionSafe)}`,
  }

  const ring = (
    <svg
      width={geometry.box}
      height={geometry.box}
      viewBox={`0 0 ${geometry.box} ${geometry.box}`}
      aria-hidden="true"
      focusable="false"
      data-part="ring"
    >
      {/*
        The value arc is drawn as a full circle revealed through a mask, rather than as a
        partial path. Both stroke-dasharray (confidence density) and arc length want the
        same attribute; splitting them across two elements is what lets a ring show "62,
        and we are not sure" as two independently readable facts. The mask circle is also
        the only thing that animates, so the sweep never disturbs the dash pattern.
      */}
      <mask
        id={instanceId}
        maskUnits="userSpaceOnUse"
        x="0"
        y="0"
        width={geometry.box}
        height={geometry.box}
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="white"
          strokeWidth={strokeWidth}
          strokeDasharray={`${circumference.toFixed(3)} ${circumference.toFixed(3)}`}
          strokeDashoffset={(circumference - arcLength).toFixed(3)}
          transform={`rotate(-90 ${center} ${center})`}
          style={sweepStyle}
          data-part="sweep"
        />
      </mask>

      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="var(--color-border-subtle)"
        strokeWidth={strokeWidth}
        data-part="track"
      />

      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={scoreColorVar(kind, score)}
        strokeWidth={strokeWidth}
        strokeLinecap={dashArray === null ? 'round' : 'butt'}
        {...(dashArray === null ? {} : { strokeDasharray: dashArray })}
        mask={`url(#${instanceId})`}
        data-part="value"
      />

      {placement === 'inside' ? (
        <text
          x={center}
          y={center}
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily="var(--font-mono)"
          fontSize={geometry.numeralFontPx}
          fill="var(--color-text-primary)"
          className="nx-tnum"
          data-part="numeral"
        >
          {formatScore(score)}
        </text>
      ) : null}
    </svg>
  )

  const body = (
    <>
      <span
        role="meter"
        aria-valuenow={Math.round(score)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={ariaText}
        aria-label={ariaText}
        data-part="meter"
        className="inline-flex"
      >
        {ring}
      </span>
      {placement === 'beside' ? (
        <span
          className="nx-tnum font-mono text-xs text-text-primary"
          data-part="numeral"
          aria-hidden="true"
        >
          {formatScore(score)}
        </span>
      ) : null}
      {trend === undefined ? null : (
        <span className="text-2xs text-text-tertiary" data-part="trend" aria-hidden="true">
          {trendGlyph(trend)}
        </span>
      )}
    </>
  )

  const rootClass = cn('inline-flex items-center gap-1 align-middle', className)

  if (onWhy === undefined) {
    return (
      <span
        className={rootClass}
        data-score-kind={kind}
        data-score-band={band}
        data-floor-only={String(floorOnly)}
        data-dash-segments={dashSegments}
        data-entity-type={entityRef?.type}
        data-entity-id={entityRef?.id}
      >
        {body}
      </span>
    )
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    // Enter and Space are the button's own; `W` is the product-wide "why?" chord (§3.4),
    // and it works here so a keyboard user reaching a score by Tab has the same one-key
    // path to provenance as one reaching it by list selection.
    if (event.key === 'w' || event.key === 'W') {
      event.preventDefault()
      onWhy()
    }
  }

  return (
    <button
      type="button"
      onClick={onWhy}
      onKeyDown={handleKeyDown}
      aria-keyshortcuts="w"
      title="Why? (W)"
      className={cn(rootClass, 'nx-focusable cursor-pointer')}
      data-score-kind={kind}
      data-score-band={band}
      data-floor-only={String(floorOnly)}
      data-dash-segments={dashSegments}
      data-entity-type={entityRef?.type}
      data-entity-id={entityRef?.id}
    >
      {body}
    </button>
  )
}

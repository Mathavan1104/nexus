'use client'

import type { KeyboardEvent, ReactElement } from 'react'
import { cn } from '../cn.ts'
import {
  CONFIDENCE_SOLID_THRESHOLD,
  clampConfidence,
  clampScore,
  formatScore,
  scoreAriaText,
  scoreBand,
  scoreColorVar,
  scoreSubtleColorVar,
  scoreTextColorVar,
} from '../scores.ts'
import type { ScoreKind } from '../tokens.ts'
import type { EntityRef } from '../types.ts'

/**
 * ScoreBadge — the inline, text-context member of the score family (doc 07 §4.2).
 *
 * Same colour system and same accessibility contract as ScoreRing; different geometry,
 * because a table row and a sentence of briefing prose cannot host a 24px circle. It
 * announces itself to assistive technology identically to a ring, so a score reads the
 * same wherever the product puts it.
 *
 * Two details that are not decoration:
 *
 *  - The numeral colour comes from `scoreTextColorVar`, which drops to text-primary below
 *    band 4. Painting the numeral in its own ramp colour looks tidier and fails the §7
 *    contrast floor at bands 1–3.
 *  - Low confidence hollows the leading glyph (▮ → ▯). Shape, not colour, so it survives
 *    greyscale — the same argument the ramps themselves are built on.
 */

export interface ScoreBadgeProps {
  readonly value: number
  readonly kind: ScoreKind
  /** 0–1. Below 0.5 the badge's glyph hollows out. */
  readonly confidence?: number
  /** Drops the glyph and tightens padding, for dense table cells. */
  readonly compact?: boolean
  readonly floorOnly?: boolean
  /** `W` / click → Inspector provenance chain (§3.4). */
  readonly onWhy?: () => void
  readonly entityRef?: EntityRef
  readonly className?: string
}

export function ScoreBadge(props: ScoreBadgeProps): ReactElement {
  const { value, kind, confidence, compact = false, floorOnly = false, onWhy, entityRef, className } =
    props

  const score = clampScore(value)
  const band = scoreBand(score)
  const uncertain =
    confidence !== undefined && clampConfidence(confidence) < CONFIDENCE_SOLID_THRESHOLD

  const ariaText = scoreAriaText({
    kind,
    value: score,
    ...(confidence === undefined ? {} : { confidence }),
    floorOnly,
  })

  const body = (
    <>
      {compact ? null : (
        <span aria-hidden="true" style={{ color: scoreColorVar(kind, score) }} data-part="glyph">
          {uncertain ? '▯' : '▮'}
        </span>
      )}
      <span className="nx-tnum" data-part="numeral" aria-hidden="true">
        {formatScore(score)}
      </span>
    </>
  )

  const style = {
    backgroundColor: scoreSubtleColorVar(kind, score),
    color: scoreTextColorVar(kind, score),
    // A floor-only badge is outlined rather than filled: it is a provisional number, and
    // an outline is the same "not settled yet" grammar the floor-only ring uses (ADR-019).
    ...(floorOnly
      ? { boxShadow: `inset 0 0 0 1px ${scoreColorVar(kind, score)}`, backgroundColor: 'transparent' }
      : {}),
  }

  const rootClass = cn(
    'inline-flex items-center rounded-xs font-mono align-middle',
    compact ? 'gap-0 px-1 text-2xs' : 'gap-1 px-1.5 text-xs',
    className,
  )

  if (onWhy === undefined) {
    return (
      <span
        role="meter"
        aria-valuenow={Math.round(score)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={ariaText}
        aria-label={ariaText}
        className={rootClass}
        style={style}
        data-score-kind={kind}
        data-score-band={band}
        data-floor-only={String(floorOnly)}
        data-entity-type={entityRef?.type}
        data-entity-id={entityRef?.id}
      >
        {body}
      </span>
    )
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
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
      aria-label={ariaText}
      title="Why? (W)"
      className={cn(rootClass, 'nx-focusable cursor-pointer')}
      style={style}
      data-score-kind={kind}
      data-score-band={band}
      data-floor-only={String(floorOnly)}
      data-entity-type={entityRef?.type}
      data-entity-id={entityRef?.id}
    >
      {body}
    </button>
  )
}

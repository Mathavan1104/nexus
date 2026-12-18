/**
 * Score presentation rules — doc 07 §2.3, §4.2, §7.
 *
 * Pure functions, no React. Scores are the product's most-repeated visual element, and
 * "one component family, one colour system, everywhere" (§1.3) only holds if the rules
 * live somewhere a chart, a canvas, and a badge can all call. A rule re-implemented in
 * three places is three places to get the contrast floor wrong.
 */

import {
  SCORE_BANDS,
  SCORE_RAMPS,
  SCORE_TEXT_MIN_BAND,
  cssVar,
  type ScoreBand,
  type ScoreKind,
  type ScoreRampStop,
} from './tokens.ts'

/** Scores are 0–100 (ADR-019). Out-of-range input is clamped, never thrown. */
export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value < 0 ? 0 : value > 100 ? 100 : value
}

/** Confidence is 0–1 (ADR-019). */
export function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0
  return value < 0 ? 0 : value > 1 ? 1 : value
}

/**
 * Which of the five ramp bands a score falls in: 0–19, 20–39, 40–59, 60–79, 80–100.
 *
 * The top band is one wider on purpose — 100 is a real value, and giving it a band of its
 * own would make a 100 look categorically different from a 99 when it is not.
 */
export function scoreBand(value: number): ScoreBand {
  const clamped = clampScore(value)
  const index = Math.min(4, Math.floor(clamped / 20))
  const band = SCORE_BANDS[index]
  // SCORE_BANDS has exactly five entries and `index` is clamped to 0–4, so this is
  // unreachable; it exists because noUncheckedIndexedAccess is honest about array access.
  return band ?? 5
}

export function scoreRampStop(kind: ScoreKind, value: number): ScoreRampStop {
  return SCORE_RAMPS[kind][scoreBand(value)]
}

/** The ramp colour for a score, as a CSS `var(...)` reference. */
export const scoreColorVar = (kind: ScoreKind, value: number): string =>
  cssVar(scoreRampStop(kind, value).cssVar)

/** The `-subtle` wash for a score — the ScoreBadge fill. */
export const scoreSubtleColorVar = (kind: ScoreKind, value: number): string =>
  cssVar(scoreRampStop(kind, value).subtleCssVar)

/**
 * The colour a numeral printed on that score's `-subtle` wash must use.
 *
 * The ramp colour itself is only legible from band 4 up: measured over every elevation in
 * both themes, band 4 bottoms out at 5.15:1 and band 3 falls to 4.17:1 for importance —
 * under the §7 floor of 4.5:1. Below the threshold the numeral is text-primary, which
 * clears 10.7:1 on every wash. Callers never make this judgement themselves.
 */
export const scoreTextColorVar = (kind: ScoreKind, value: number): string =>
  scoreBand(value) >= SCORE_TEXT_MIN_BAND
    ? cssVar(scoreRampStop(kind, value).cssVar)
    : cssVar('--color-text-primary')

/** The numeral. Always rendered — colour is never the sole channel (§2.3). */
export const formatScore = (value: number): string => String(Math.round(clampScore(value)))

/* ───────────────────────────── Confidence as dash density ──────────────────────── */

/**
 * Below this, the ring is dashed. Above it, solid.
 *
 * Confidence is not a ramp because it is not a magnitude of the same thing — it qualifies
 * the score rather than being one. Encoding it as colour would make "we are unsure this is
 * a 90" look like "this is a 40". Dash density is a separate channel, so the two facts
 * stay separately readable.
 */
export const CONFIDENCE_SOLID_THRESHOLD = 0.5

const MIN_DASH_SEGMENTS = 8
const MAX_DASH_SEGMENTS = 28
/** Fraction of each dash period that is painted. Below ~0.5 the arc stops reading as an arc. */
const DASH_DUTY_CYCLE = 0.55

/**
 * Number of dashes around the full ring. 0 means solid.
 *
 * Density rises with (1 − confidence): a barely-uncertain score gets a few long dashes, a
 * near-guess gets many short ones, and the ring visibly disintegrates as the machine's
 * certainty does.
 */
export function confidenceDashSegments(confidence: number): number {
  const c = clampConfidence(confidence)
  if (c >= CONFIDENCE_SOLID_THRESHOLD) return 0
  const uncertainty = (CONFIDENCE_SOLID_THRESHOLD - c) / CONFIDENCE_SOLID_THRESHOLD
  return Math.round(MIN_DASH_SEGMENTS + uncertainty * (MAX_DASH_SEGMENTS - MIN_DASH_SEGMENTS))
}

/**
 * The SVG `stroke-dasharray` for a confidence level, or `null` when the ring is solid.
 * `circumference` is the full ring, not the drawn arc — the dash pattern must stay
 * constant as the value changes, or the ring would appear to change confidence when only
 * the score moved.
 */
export function confidenceDashArray(confidence: number, circumference: number): string | null {
  const segments = confidenceDashSegments(confidence)
  if (segments === 0) return null
  const period = circumference / segments
  const on = period * DASH_DUTY_CYCLE
  return `${on.toFixed(3)} ${(period - on).toFixed(3)}`
}

/* ───────────────────────────── Accessible description ──────────────────────────── */

export type ScoreTrend = 'up' | 'down' | 'flat'

const KIND_LABEL: Readonly<Record<ScoreKind, string>> = {
  importance: 'Importance',
  priority: 'Priority',
  risk: 'Risk',
}

const TREND_WORD: Readonly<Record<ScoreTrend, string>> = {
  up: 'rising',
  down: 'falling',
  flat: 'steady',
}

export interface ScoreAriaOptions {
  readonly kind: ScoreKind
  readonly value: number
  readonly confidence?: number
  readonly trend?: ScoreTrend
  readonly floorOnly?: boolean
}

/**
 * The screen-reader sentence for a score, per §7: "Priority 94 of 100, confidence 0.7,
 * rising".
 *
 * `floorOnly` is announced, not just drawn. An honest state that only exists visually is
 * not an honest state — a non-sighted user has the same right to know the number has not
 * been refined by a model yet (ADR-019).
 */
export function scoreAriaText(options: ScoreAriaOptions): string {
  const parts = [`${KIND_LABEL[options.kind]} ${formatScore(options.value)} of 100`]
  if (options.confidence !== undefined) {
    parts.push(`confidence ${clampConfidence(options.confidence).toFixed(2)}`)
  }
  if (options.trend !== undefined) parts.push(TREND_WORD[options.trend])
  if (options.floorOnly === true) parts.push('algorithmic floor, model refinement pending')
  return parts.join(', ')
}

/** The glyph beside the numeral. Decorative: the trend is already in the aria text. */
export const trendGlyph = (trend: ScoreTrend): string =>
  trend === 'up' ? '▲' : trend === 'down' ? '▼' : '—'

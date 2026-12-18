/**
 * The token scales as typed constants — doc 07 §2.
 *
 * `tokens.css` is the runtime source of truth for *painting*. This file is the source of
 * truth for *reasoning*: charts pick series colours, the graph canvas paints nodes on a
 * 2D context, and the token test suite measures contrast — none of which can parse CSS.
 * Two representations of one scale is a duplication we accept deliberately, and pay for
 * with `tokens.test.ts`: every value here is measured, so a drift between the two files
 * shows up as a failing contrast or monotonicity assertion rather than as a UI that looks
 * subtly wrong on one surface.
 *
 * Colours are stored as OKLCH components, not strings. A hex string cannot be checked for
 * monotonic lightness, and monotonic lightness is the entire colourblind-safety argument
 * for the score ramps (§2.3).
 */

/** An OKLCH colour: lightness 0–1, chroma, hue in degrees. */
export interface Oklch {
  readonly l: number
  readonly c: number
  readonly h: number
}

export type ThemeName = 'dark' | 'light'
export const THEMES = ['dark', 'light'] as const

/* ───────────────────────────── Elevation ladder (§2.1, §2.6) ───────────────────── */

export const ELEVATION_LEVELS = [0, 1, 2, 3] as const
export type ElevationLevel = (typeof ELEVATION_LEVELS)[number]

export interface ElevationStep {
  readonly level: ElevationLevel
  readonly cssVar: string
  readonly purpose: string
  readonly dark: Oklch
  readonly light: Oklch
}

/**
 * Elevation is a lightness step before it is anything else. On a near-black canvas a drop
 * shadow reads as nothing, so `bg-N` is the primary elevation tool and shadow is reserved
 * for overlays. In light theme the ladder flattens to white on a tinted canvas — cards
 * darker than the canvas would read as holes, so the canvas is what moves.
 */
export const ELEVATION: Readonly<Record<ElevationLevel, ElevationStep>> = {
  0: {
    level: 0,
    cssVar: '--color-bg-0',
    purpose: 'app canvas',
    dark: { l: 0.135, c: 0.012, h: 270 },
    light: { l: 0.975, c: 0.004, h: 270 },
  },
  1: {
    level: 1,
    cssVar: '--color-bg-1',
    purpose: 'panels, sidebar',
    dark: { l: 0.165, c: 0.013, h: 270 },
    light: { l: 1, c: 0, h: 0 },
  },
  2: {
    level: 2,
    cssVar: '--color-bg-2',
    purpose: 'cards, tiles, rows',
    dark: { l: 0.195, c: 0.014, h: 270 },
    light: { l: 1, c: 0, h: 0 },
  },
  3: {
    level: 3,
    cssVar: '--color-bg-3',
    purpose: 'popovers, menus',
    dark: { l: 0.225, c: 0.015, h: 270 },
    light: { l: 1, c: 0, h: 0 },
  },
}

/* ───────────────────────────── Glass (§2.6) ────────────────────────────────────── */

export const GLASS_TIERS = ['sm', 'md', 'lg'] as const
export type GlassTier = (typeof GLASS_TIERS)[number]

/**
 * Three blur tiers, and the surfaces each is licensed for. Glass appears only on things
 * that float over content and will leave; the `surfaces` field is that rule written down
 * where a reviewer can check a new use against it.
 */
export const GLASS_BLUR_PX: Readonly<Record<GlassTier, number>> = { sm: 10, md: 18, lg: 28 }

export const GLASS_SURFACES: Readonly<Record<GlassTier, readonly string[]>> = {
  sm: ['EntityPeek', 'tooltip'],
  md: ['Dock', 'CaptureBar', 'Dialog', 'Sheet'],
  lg: ['CommandPalette'],
}

/* ───────────────────────────── Text hierarchy (§2.1, §7) ───────────────────────── */

export const TEXT_ROLES = ['primary', 'secondary', 'tertiary', 'disabled'] as const
export type TextRole = (typeof TEXT_ROLES)[number]

export const TEXT_COLORS: Readonly<Record<TextRole, { readonly dark: Oklch; readonly light: Oklch }>> =
  {
    primary: { dark: { l: 0.94, c: 0.005, h: 270 }, light: { l: 0.22, c: 0.01, h: 270 } },
    secondary: { dark: { l: 0.74, c: 0.008, h: 270 }, light: { l: 0.45, c: 0.01, h: 270 } },
    tertiary: { dark: { l: 0.58, c: 0.01, h: 270 }, light: { l: 0.58, c: 0.01, h: 270 } },
    disabled: { dark: { l: 0.42, c: 0.01, h: 270 }, light: { l: 0.7, c: 0.01, h: 270 } },
  }

/** WCAG floors from §7. `disabled` is exempt — it is never load-bearing text. */
export const CONTRAST_FLOOR: Readonly<Record<TextRole, number | null>> = {
  primary: 7,
  secondary: 4.5,
  tertiary: 4.5,
  disabled: null,
}

/**
 * text-tertiary clears 4.5:1 on bg-0 and bg-1 and misses it on bg-2 (4.27:1) and bg-3
 * (3.99:1). Rather than silently shipping meta text that fails the floor on cards, the
 * limit is a named constant components can assert against — and tokens.test.ts proves
 * both halves: that it passes at or below this level, and that it would fail above it.
 */
export const TEXT_TERTIARY_MAX_ELEVATION: ElevationLevel = 1

/* ───────────────────────────── Accent & semantics (§2.2) ───────────────────────── */

export const ACCENT: Readonly<Record<ThemeName, Oklch>> = {
  dark: { l: 0.7, c: 0.155, h: 278 },
  light: { l: 0.56, c: 0.19, h: 278 },
}

export const SEMANTIC_INTENTS = ['success', 'warn', 'danger', 'info'] as const
export type SemanticIntent = (typeof SEMANTIC_INTENTS)[number]

export const SEMANTIC_COLORS: Readonly<
  Record<SemanticIntent, { readonly dark: Oklch; readonly light: Oklch }>
> = {
  success: { dark: { l: 0.74, c: 0.145, h: 160 }, light: { l: 0.52, c: 0.14, h: 160 } },
  warn: { dark: { l: 0.8, c: 0.14, h: 85 }, light: { l: 0.58, c: 0.13, h: 85 } },
  danger: { dark: { l: 0.68, c: 0.185, h: 25 }, light: { l: 0.53, c: 0.19, h: 25 } },
  info: { dark: { l: 0.74, c: 0.12, h: 230 }, light: { l: 0.53, c: 0.12, h: 230 } },
}

/** The alpha every `-subtle` wash is composited at. Mirrors the `/ 0.13` in tokens.css. */
export const SUBTLE_WASH_ALPHA = 0.13

/* ───────────────────────────── Score ramps (§2.3) ──────────────────────────────── */

export const SCORE_KINDS = ['importance', 'priority', 'risk'] as const
export type ScoreKind = (typeof SCORE_KINDS)[number]

export const SCORE_BANDS = [1, 2, 3, 4, 5] as const
export type ScoreBand = (typeof SCORE_BANDS)[number]

export interface ScoreRampStop {
  readonly band: ScoreBand
  /** Inclusive lower bound of the score range this stop paints. */
  readonly min: number
  /** Inclusive upper bound. */
  readonly max: number
  readonly cssVar: string
  readonly subtleCssVar: string
  readonly dark: Oklch
  readonly light: Oklch
}

/**
 * The hue family each score dimension owns. Hue answers "which dimension", never "how
 * much" — that is lightness's job, and keeping the two channels separate is what lets a
 * dichromatic or greyscale reader still rank two scores correctly.
 *
 * Violet / cyan / orange were chosen because they stay mutually separable under both
 * common dichromacies; red-vs-green does not, which is why neither appears here even
 * though "risk = red" is the reflex.
 */
export const SCORE_HUE_FAMILY: Readonly<
  Record<ScoreKind, { readonly name: string; readonly hueDegrees: number; readonly prefix: string }>
> = {
  importance: { name: 'violet', hueDegrees: 297, prefix: 'imp' },
  priority: { name: 'cyan', hueDegrees: 220, prefix: 'pri' },
  risk: { name: 'amber-orange', hueDegrees: 57, prefix: 'risk' },
}

const rampStop = (
  prefix: string,
  band: ScoreBand,
  dark: Oklch,
  lightLightness: number,
): ScoreRampStop => ({
  band,
  min: (band - 1) * 20,
  max: band === 5 ? 100 : band * 20 - 1,
  cssVar: `--color-${prefix}-${band}`,
  subtleCssVar: `--color-${prefix}-${band}-subtle`,
  dark,
  // Light theme inverts lightness and keeps hue and chroma: "more" stays "more saturated
  // and darker" against paper. Monotonic in the other direction, same guarantee (§2.3).
  light: { l: lightLightness, c: dark.c, h: dark.h },
})

/** The light-theme lightness ladder, descending where dark ascends. */
export const LIGHT_RAMP_LIGHTNESS = [0.75, 0.65, 0.55, 0.45, 0.35] as const

export const SCORE_RAMPS: Readonly<Record<ScoreKind, Readonly<Record<ScoreBand, ScoreRampStop>>>> = {
  importance: {
    1: rampStop('imp', 1, { l: 0.42, c: 0.02, h: 295 }, 0.75),
    2: rampStop('imp', 2, { l: 0.52, c: 0.06, h: 295 }, 0.65),
    3: rampStop('imp', 3, { l: 0.62, c: 0.1, h: 296 }, 0.55),
    4: rampStop('imp', 4, { l: 0.72, c: 0.14, h: 298 }, 0.45),
    5: rampStop('imp', 5, { l: 0.83, c: 0.17, h: 300 }, 0.35),
  },
  priority: {
    1: rampStop('pri', 1, { l: 0.42, c: 0.02, h: 230 }, 0.75),
    2: rampStop('pri', 2, { l: 0.53, c: 0.07, h: 225 }, 0.65),
    3: rampStop('pri', 3, { l: 0.63, c: 0.1, h: 220 }, 0.55),
    4: rampStop('pri', 4, { l: 0.73, c: 0.12, h: 215 }, 0.45),
    5: rampStop('pri', 5, { l: 0.84, c: 0.13, h: 210 }, 0.35),
  },
  risk: {
    1: rampStop('risk', 1, { l: 0.42, c: 0.02, h: 70 }, 0.75),
    2: rampStop('risk', 2, { l: 0.52, c: 0.06, h: 65 }, 0.65),
    3: rampStop('risk', 3, { l: 0.63, c: 0.1, h: 58 }, 0.55),
    4: rampStop('risk', 4, { l: 0.74, c: 0.14, h: 50 }, 0.45),
    5: rampStop('risk', 5, { l: 0.84, c: 0.17, h: 45 }, 0.35),
  },
}

/**
 * The lowest band whose ramp colour may itself carry text on a `-subtle` wash.
 *
 * Measured (src/color.ts, over every elevation in both themes): band 4 bottoms out at
 * 5.15:1 and band 5 at 7.02:1, while band 3 falls to 4.17:1 for importance — under the
 * §7 floor. Below this band the numeral is painted in text-primary instead, which the
 * wash always clears comfortably. Bands 1–2 never carry text at all (§7).
 */
export const SCORE_TEXT_MIN_BAND: ScoreBand = 4

/* ───────────────────────────── Motion (§2.8, §7) ───────────────────────────────── */

export const DURATION_MS = {
  instant: 80,
  fast: 120,
  base: 180,
  slow: 240,
  deliberate: 320,
} as const
export type DurationName = keyof typeof DURATION_MS

export const EASING = {
  out: 'cubic-bezier(0.25, 1, 0.5, 1)',
  inOut: 'cubic-bezier(0.65, 0, 0.35, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)',
} as const
export type EasingName = keyof typeof EASING

/**
 * The reduced-motion mapping, in one place (§7 requires exactly that — "centralized in
 * motion.ts, not per-component ad-hoc"; this is the data half, `useMotionSafe()` is the
 * hook half).
 *
 * Note the asymmetry, which is the whole design: a *fade* shortens to 120ms, a *sweep or
 * travel* is cut to 0ms. Speeding up movement is not removing movement, and vestibular
 * triggers care about the movement, not its duration.
 */
export const REDUCED_MOTION = {
  fadeMs: 120,
  sweepMs: 0,
  pulseMs: 0,
  shimmerMs: 0,
  easing: 'linear',
  transformScale: 0,
} as const

/** Composite motion tokens, mirroring the `--motion-*` CSS variables. */
export const MOTION_SWEEP_MS = DURATION_MS.slow
export const MOTION_PULSE_MS = 2000
export const MOTION_SHIMMER_MS = 1800

/* ───────────────────────────── Radius (§2.5) ───────────────────────────────────── */

export const RADIUS_PX = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
  full: 9999,
} as const
export type RadiusName = keyof typeof RADIUS_PX

/** 4px base grid. Tailwind derives its spacing scale from this. */
export const SPACING_BASE_PX = 4

/* ───────────────────────────── Helpers ────────────────────────────────────────── */

/** `cssVar('--color-bg-2')` → `'var(--color-bg-2)'`. */
export const cssVar = (name: string): string => `var(${name})`

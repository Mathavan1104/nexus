/**
 * OKLCH → sRGB conversion and WCAG contrast, with no dependency.
 *
 * This exists so the token scales can be *measured* rather than asserted. Doc 07 §7 makes
 * a build-blocking promise — "a Vitest token test computes contrast of every
 * text/background token pair and fails the build under floor" — and a promise like that
 * cannot be kept by a library that only produces strings. It is ~60 lines of arithmetic
 * with a fixed, published matrix; the alternative was a colour library in the dependency
 * graph of the one package that must stay cheap to build.
 *
 * Also used at runtime by the graph canvas, which paints into a 2D context and needs real
 * channel values rather than `var(--color-imp-4)`.
 */

import type { Oklch } from './tokens.ts'

/** Gamma-encoded sRGB, each channel 0–1. */
export interface Srgb {
  readonly r: number
  readonly g: number
  readonly b: number
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

/** sRGB transfer function (linear → gamma-encoded). */
const encodeGamma = (c: number): number =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055

/** Inverse sRGB transfer function (gamma-encoded → linear). */
const decodeGamma = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)

/**
 * OKLCH → sRGB (Björn Ottosson's OKLab matrices).
 *
 * Out-of-gamut results are clamped per channel after encoding rather than gamut-mapped.
 * That is the honest model of what a display actually shows, which is what a contrast
 * measurement needs — a chroma the screen cannot reproduce does not contribute contrast
 * the user cannot see.
 */
export function oklchToSrgb(color: Oklch): Srgb {
  const hRad = (color.h * Math.PI) / 180
  const a = color.c * Math.cos(hRad)
  const bb = color.c * Math.sin(hRad)

  const lms1 = color.l + 0.3963377774 * a + 0.2158037573 * bb
  const lms2 = color.l - 0.1055613458 * a - 0.0638541728 * bb
  const lms3 = color.l - 0.0894841775 * a - 1.291485548 * bb

  const l = lms1 * lms1 * lms1
  const m = lms2 * lms2 * lms2
  const s = lms3 * lms3 * lms3

  return {
    r: clamp01(encodeGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    g: clamp01(encodeGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    b: clamp01(encodeGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  }
}

/** WCAG 2.1 relative luminance. This is the number "survives greyscale" is measured in. */
export function relativeLuminance(color: Srgb): number {
  return (
    0.2126 * decodeGamma(color.r) + 0.7152 * decodeGamma(color.g) + 0.0722 * decodeGamma(color.b)
  )
}

/** WCAG 2.1 contrast ratio, 1–21. Order-independent. */
export function contrastRatio(a: Srgb, b: Srgb): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Composite `foreground` at `alpha` over `background`, in gamma-encoded sRGB.
 *
 * Gamma-encoded is deliberate and matches browsers: `oklch(... / 0.13)` over an opaque
 * backdrop is blended by the compositor in the destination colour space, not in linear
 * light. Blending linearly here would report contrasts for the `-subtle` washes that no
 * user will ever see.
 */
export function alphaOver(foreground: Srgb, background: Srgb, alpha: number): Srgb {
  const a = clamp01(alpha)
  return {
    r: foreground.r * a + background.r * (1 - a),
    g: foreground.g * a + background.g * (1 - a),
    b: foreground.b * a + background.b * (1 - a),
  }
}

/** `#rrggbb`, for canvas fills and anywhere a CSS variable cannot reach. */
export function srgbToHex(color: Srgb): string {
  const channel = (v: number): string =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`
}

/** Convenience: OKLCH straight to a hex string. */
export const oklchToHex = (color: Oklch): string => srgbToHex(oklchToSrgb(color))

/** The CSS `oklch()` serialisation of a token, for inline styles. */
export function oklchToCss(color: Oklch, alpha?: number): string {
  const base = `${color.l} ${color.c} ${color.h}`
  return alpha === undefined ? `oklch(${base})` : `oklch(${base} / ${alpha})`
}

/**
 * Retry backoff (doc 02 §8): exponential, capped at one hour, with full jitter.
 *
 *   delay = min(3_600_000, 5_000 × 2^(attempts-1)) × uniform(0.5, 1.5)
 *
 * The jitter is the part that matters and the part usually skipped. Without it, a
 * transient failure that hits twenty queued enrichment jobs at once makes all twenty
 * retry at the identical millisecond, reproducing the overload that caused the failure.
 * Full jitter spreads them across the window instead.
 *
 * `random` is injectable so tests can assert the schedule deterministically rather than
 * asserting a range and hoping.
 */

export const BASE_DELAY_MS = 5_000
export const MAX_DELAY_MS = 3_600_000

export function backoffDelayMs(attempts: number, random: () => number = Math.random): number {
  if (attempts < 1) throw new RangeError(`attempts must be >= 1, got ${attempts}`)
  // 2^(attempts-1) overflows into Infinity well before this matters, and Infinity * 0.5
  // is still Infinity — so cap the exponent before multiplying, not after.
  const exponent = Math.min(attempts - 1, 40)
  const uncapped = BASE_DELAY_MS * 2 ** exponent
  const capped = Math.min(MAX_DELAY_MS, uncapped)
  const jitter = 0.5 + random() // uniform(0.5, 1.5)
  return Math.round(capped * jitter)
}

export function nextRunAt(
  attempts: number,
  now: Date,
  random: () => number = Math.random,
): Date {
  return new Date(now.getTime() + backoffDelayMs(attempts, random))
}

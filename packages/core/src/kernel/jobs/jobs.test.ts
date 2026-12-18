import { describe, expect, it } from 'vitest'
import { BASE_DELAY_MS, MAX_DELAY_MS, backoffDelayMs } from './backoff.ts'
import { CronParseError, nextOccurrence, occurrencesBetween, parseCron } from './cron.ts'

describe('retry backoff (doc 02 §8)', () => {
  it('doubles per attempt, with jitter pinned for the assertion', () => {
    const mid = () => 0.5 // uniform(0.5,1.5) -> exactly 1.0
    expect(backoffDelayMs(1, mid)).toBe(BASE_DELAY_MS)
    expect(backoffDelayMs(2, mid)).toBe(BASE_DELAY_MS * 2)
    expect(backoffDelayMs(3, mid)).toBe(BASE_DELAY_MS * 4)
  })

  it('applies full jitter across the 0.5–1.5 band', () => {
    expect(backoffDelayMs(3, () => 0)).toBe(BASE_DELAY_MS * 4 * 0.5)
    expect(backoffDelayMs(3, () => 1)).toBe(BASE_DELAY_MS * 4 * 1.5)
  })

  it('caps at one hour no matter how many attempts', () => {
    // Without an exponent cap, 2**(attempts-1) reaches Infinity and Infinity*0.5 is still
    // Infinity — the delay would become a NaN date rather than an hour.
    for (const attempts of [20, 100, 5000]) {
      const delay = backoffDelayMs(attempts, () => 0.5)
      expect(Number.isFinite(delay)).toBe(true)
      expect(delay).toBe(MAX_DELAY_MS)
    }
  })

  it('spreads a thundering herd instead of retrying in lockstep', () => {
    // The point of jitter: twenty jobs failing together must not all retry at the same
    // millisecond and reproduce the overload that failed them.
    const delays = new Set(Array.from({ length: 20 }, () => backoffDelayMs(3)))
    expect(delays.size).toBeGreaterThan(15)
  })

  it('rejects a zeroth attempt', () => {
    expect(() => backoffDelayMs(0)).toThrow(RangeError)
  })
})

describe('cron evaluator (doc 02 §8)', () => {
  const at = (iso: string) => new Date(iso)

  it('parses the five supported field forms', () => {
    expect(parseCron('30 6 * * *').minute).toEqual(new Set([30]))
    expect(parseCron('0 9-11 * * *').hour).toEqual(new Set([9, 10, 11]))
    expect(parseCron('0,15,30 * * * *').minute).toEqual(new Set([0, 15, 30]))
    expect(parseCron('*/15 * * * *').minute).toEqual(new Set([0, 15, 30, 45]))
    expect(parseCron('0 0-23/6 * * *').hour).toEqual(new Set([0, 6, 12, 18]))
  })

  it('normalises day-of-week 7 to Sunday', () => {
    expect(parseCron('0 0 * * 7').dayOfWeek).toEqual(new Set([0]))
  })

  it('rejects malformed expressions rather than guessing', () => {
    expect(() => parseCron('0 0 * *')).toThrow(CronParseError)
    expect(() => parseCron('60 0 * * *')).toThrow(CronParseError)
    expect(() => parseCron('0 25 * * *')).toThrow(CronParseError)
    expect(() => parseCron('0 0 * * abc')).toThrow(CronParseError)
    expect(() => parseCron('*/0 * * * *')).toThrow(CronParseError)
  })

  it('finds the next morning-briefing firing', () => {
    // 06:30 daily — the M1 morning briefing.
    expect(nextOccurrence('30 6 * * *', at('2026-07-20T05:00:00Z')).toISOString()).toBe(
      '2026-07-20T06:30:00.000Z',
    )
    // Already past today -> tomorrow.
    expect(nextOccurrence('30 6 * * *', at('2026-07-20T07:00:00Z')).toISOString()).toBe(
      '2026-07-21T06:30:00.000Z',
    )
  })

  it('is strictly after the given instant, never equal', () => {
    // Otherwise the scheduler re-enqueues the occurrence it just ran, forever.
    expect(nextOccurrence('30 6 * * *', at('2026-07-20T06:30:00Z')).toISOString()).toBe(
      '2026-07-21T06:30:00.000Z',
    )
  })

  it('handles weekly schedules (Sunday evening review)', () => {
    const next = nextOccurrence('0 18 * * 0', at('2026-07-20T12:00:00Z')) // Monday
    expect(next.getUTCDay()).toBe(0)
    expect(next.toISOString()).toBe('2026-07-26T18:00:00.000Z')
  })

  it('crosses month and year boundaries', () => {
    expect(nextOccurrence('0 0 1 * *', at('2026-12-15T00:00:00Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    )
  })

  it('keeps historical OR semantics when both day fields are restricted', () => {
    // dom=1 OR dow=Monday. Surprising, but it is what every cron does, and diverging
    // would surprise anyone who knows cron — which is worse than the surprise itself.
    const next = nextOccurrence('0 0 1 * 1', at('2026-07-02T00:00:00Z'))
    expect(next.toISOString()).toBe('2026-07-06T00:00:00.000Z') // the Monday, not the 1st
  })

  it('gives up on an impossible date instead of looping forever', () => {
    expect(() => nextOccurrence('0 0 30 2 *', at('2026-01-01T00:00:00Z'))).toThrow(
      /no occurrence within four years/,
    )
  })

  it('enumerates missed occurrences for catch-up after downtime', () => {
    // A laptop closed Friday evening, reopened Monday: three missed 06:30 briefings.
    const missed = occurrencesBetween(
      '30 6 * * *',
      at('2026-07-17T12:00:00Z'),
      at('2026-07-20T12:00:00Z'),
    )
    expect(missed.map((d) => d.toISOString())).toEqual([
      '2026-07-18T06:30:00.000Z',
      '2026-07-19T06:30:00.000Z',
      '2026-07-20T06:30:00.000Z',
    ])
    // catch_up='latest' takes only the last of these, so reopening the lid produces one
    // briefing rather than three.
    expect(missed.at(-1)!.toISOString()).toBe('2026-07-20T06:30:00.000Z')
  })

  it('bounds catch-up enumeration so a year of downtime cannot flood the queue', () => {
    const many = occurrencesBetween(
      '*/5 * * * *',
      at('2025-07-20T00:00:00Z'),
      at('2026-07-20T00:00:00Z'),
      50,
    )
    expect(many).toHaveLength(50)
  })
})

/**
 * A deliberately small cron evaluator (doc 02 §8).
 *
 * Five fields only — minute, hour, day-of-month, month, day-of-week. No seconds, no
 * `@daily` macros, no `L`/`W`/`#` qualifiers. NEXUS schedules a briefing, a nightly
 * backup, and a weekly review; the exotic syntax of full cron is surface area we would
 * have to test and never use.
 *
 * Supported per field: `*`, `N`, `A-B`, `A,B,C`, `* / step`, `A-B/step`.
 * Day-of-week is 0–6 with 0 = Sunday; 7 is accepted and normalised to 0.
 *
 * When both day-of-month and day-of-week are restricted, cron's historical behaviour is
 * OR (either matches), not AND. We keep that — surprising, but changing it would surprise
 * anyone who knows cron, which is worse.
 */

export interface CronFields {
  readonly minute: ReadonlySet<number>
  readonly hour: ReadonlySet<number>
  readonly dayOfMonth: ReadonlySet<number>
  readonly month: ReadonlySet<number>
  readonly dayOfWeek: ReadonlySet<number>
  readonly domRestricted: boolean
  readonly dowRestricted: boolean
}

export class CronParseError extends Error {
  constructor(expression: string, reason: string) {
    super(`Invalid cron expression "${expression}": ${reason}`)
    this.name = 'CronParseError'
  }
}

interface FieldSpec {
  readonly name: string
  readonly min: number
  readonly max: number
}

const FIELDS: readonly FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day-of-week', min: 0, max: 7 },
]

function parseField(raw: string, spec: FieldSpec, expression: string): Set<number> {
  const values = new Set<number>()

  for (const part of raw.split(',')) {
    if (part === '') throw new CronParseError(expression, `empty term in ${spec.name}`)

    const slash = part.indexOf('/')
    const rangePart = slash === -1 ? part : part.slice(0, slash)
    const stepPart = slash === -1 ? undefined : part.slice(slash + 1)

    let step = 1
    if (stepPart !== undefined) {
      step = Number(stepPart)
      if (!Number.isInteger(step) || step < 1) {
        throw new CronParseError(expression, `bad step "${stepPart}" in ${spec.name}`)
      }
    }

    let start: number
    let end: number
    if (rangePart === '*') {
      start = spec.min
      end = spec.max
    } else {
      const dash = rangePart.indexOf('-')
      if (dash > 0) {
        start = Number(rangePart.slice(0, dash))
        end = Number(rangePart.slice(dash + 1))
      } else {
        start = Number(rangePart)
        end = stepPart === undefined ? start : spec.max
      }
    }

    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      throw new CronParseError(expression, `non-numeric term "${part}" in ${spec.name}`)
    }
    if (start < spec.min || end > spec.max || start > end) {
      throw new CronParseError(
        expression,
        `${spec.name} term "${part}" out of range ${spec.min}-${spec.max}`,
      )
    }

    for (let v = start; v <= end; v += step) {
      values.add(spec.name === 'day-of-week' && v === 7 ? 0 : v)
    }
  }

  return values
}

export function parseCron(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/)
  if (parts.length !== 5) {
    throw new CronParseError(expression, `expected 5 fields, got ${parts.length}`)
  }

  // Indexed access is `T | undefined` under noUncheckedIndexedAccess, and the length
  // check above does not narrow it. Pull each field out explicitly rather than asserting
  // — the assertion would be the one place a malformed input could produce a confusing
  // crash instead of a CronParseError.
  const field = (index: number): Set<number> => {
    const raw = parts[index]
    const spec = FIELDS[index]
    if (raw === undefined || spec === undefined) {
      throw new CronParseError(expression, `missing field at position ${index}`)
    }
    return parseField(raw, spec, expression)
  }

  return {
    minute: field(0),
    hour: field(1),
    dayOfMonth: field(2),
    month: field(3),
    dayOfWeek: field(4),
    domRestricted: parts[2] !== '*',
    dowRestricted: parts[4] !== '*',
  }
}

function matches(fields: CronFields, d: Date): boolean {
  if (!fields.minute.has(d.getUTCMinutes())) return false
  if (!fields.hour.has(d.getUTCHours())) return false
  if (!fields.month.has(d.getUTCMonth() + 1)) return false

  const domHit = fields.dayOfMonth.has(d.getUTCDate())
  const dowHit = fields.dayOfWeek.has(d.getUTCDay())

  // Historical cron semantics: restricted-and-restricted is OR, not AND.
  if (fields.domRestricted && fields.dowRestricted) return domHit || dowHit
  if (fields.domRestricted) return domHit
  if (fields.dowRestricted) return dowHit
  return true
}

/**
 * The first firing strictly after `after`.
 *
 * Brute-force minute stepping, bounded to four years so an impossible expression
 * (31 February) terminates with an error instead of looping forever. At one call per
 * schedule per tick this costs nothing, and it is obviously correct — which matters more
 * here than clever field arithmetic that is wrong in a leap year nobody tested.
 */
export function nextOccurrence(expression: string, after: Date): Date {
  const fields = parseCron(expression)
  const cursor = new Date(after.getTime())
  cursor.setUTCSeconds(0, 0)
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)

  const limit = 4 * 366 * 24 * 60
  for (let i = 0; i < limit; i++) {
    if (matches(fields, cursor)) return new Date(cursor.getTime())
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1)
  }
  throw new CronParseError(expression, 'no occurrence within four years — is the date impossible?')
}

/**
 * Every firing in `(after, until]`, used to resolve catch-up after downtime.
 * Bounded so a schedule that was missed for a year cannot enqueue half a million jobs.
 */
export function occurrencesBetween(
  expression: string,
  after: Date,
  until: Date,
  limit = 1000,
): Date[] {
  const out: Date[] = []
  let cursor = after
  while (out.length < limit) {
    const next = nextOccurrence(expression, cursor)
    if (next.getTime() > until.getTime()) break
    out.push(next)
    cursor = next
  }
  return out
}

import { z } from 'zod'

/**
 * Domain event naming (CONTRACTS C5).
 *
 * Grammar: `context.entity.verb_past@version` — lowercase, dot-separated, past tense,
 * explicit integer version. Doc 02 §7 is the canonical catalog; C5 lists the corrections
 * applied to the docs that drifted from it.
 *
 * The grammar is enforced twice on purpose. `DomainEventName` catches a malformed literal
 * at the keyboard, which is where 06 §8's `capture.created` (missing the context segment)
 * should have died. The regex catches what the template type cannot express — a segment
 * with uppercase, a hyphen, or a stray dot — and runs at `defineMachine` time, so a
 * malformed name fails at import rather than at the first transition in production.
 *
 * This module names events; it does not carry their payloads. Payload schemas and
 * upcasters live in `packages/events`, which imports this package (boundaries.js) — core
 * must not know how an event is persisted or dispatched.
 */

/** The valid context segments (C5). Anything outside this list is not a domain event. */
export const EVENT_CONTEXTS = [
  'identity',
  'capture',
  'knowledge',
  'execution',
  'cognitive',
  'business',
  'learning',
  'health',
  'decision',
  'memory',
  'agents',
  'insights',
  'system',
] as const

export type EventContext = (typeof EVENT_CONTEXTS)[number]

/**
 * A name shaped `context.entity.verb_past@version`.
 *
 * Deliberately three segments. C5 rejected 06 §8's two-segment names because the context
 * is what lets a consumer subscribe to a bounded slice of the store; without it,
 * `review.answered` is ambiguous between the learning and the insights contexts.
 */
export type DomainEventName = `${EventContext}.${string}.${string}@${number}`

const EVENT_NAME_PATTERN = new RegExp(
  `^(?:${EVENT_CONTEXTS.join('|')})\\.[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*@[1-9][0-9]*$`,
)

export function isDomainEventName(value: unknown): value is DomainEventName {
  return typeof value === 'string' && EVENT_NAME_PATTERN.test(value)
}

/** Boundary validator for anything that carries an event name across a wire or a column. */
export const eventName = (): z.ZodType<DomainEventName, z.ZodTypeDef, unknown> =>
  z.unknown().refine(isDomainEventName, {
    message: 'expected an event name shaped context.entity.verb_past@version (CONTRACTS C5)',
  })

export interface ParsedEventName {
  readonly context: EventContext
  readonly entity: string
  readonly verb: string
  readonly version: number
}

/**
 * Split a validated name into its parts. Returns `null` rather than throwing so callers
 * that received the name from storage can decide what a garbage row means to them.
 */
export function parseEventName(value: string): ParsedEventName | null {
  if (!isDomainEventName(value)) return null
  const [name, rawVersion] = value.split('@')
  if (name === undefined || rawVersion === undefined) return null
  const [context, entity, verb] = name.split('.')
  if (context === undefined || entity === undefined || verb === undefined) return null
  return {
    context: context as EventContext,
    entity,
    verb,
    version: Number.parseInt(rawVersion, 10),
  }
}

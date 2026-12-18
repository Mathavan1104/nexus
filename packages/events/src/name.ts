import { domainError, err, ok, type DomainError, type Result } from '@nexus/core'

/**
 * Event name grammar (CONTRACTS C5).
 *
 * `context.entity.verb_past@version` — lowercase, dot-separated, past tense, explicit
 * integer version. Doc 02 §7 is canonical for the catalog itself; this module owns the
 * shape of a name.
 *
 * Why a grammar at all: the name is the subscription key. Consumers subscribe to
 * *meaning* (`execution.task.completed@1`), not to state tuples, so the name has to carry
 * enough structure that a reader can tell which bounded context owns an event and which
 * entity it is about without opening the catalog.
 *
 * **SSE frame types are a separate namespace and deliberately absent from here.** Frames
 * pushed to the browser (`spend.tick`, `agent.step`, `stream.completed`) are the wire
 * format of C10's notification channels, versioned with the client, and carry no catalog
 * entry. The rule is mechanical: if a consumer can subscribe to it in `@nexus/events`, it
 * follows this grammar; if it only ever travels down an SSE socket, it does not.
 */

/**
 * The bounded contexts that may own events (C5). `system` has no v1 events yet — it is
 * listed because C5 lists it, and an unlisted context is a compile error at the catalog,
 * which is exactly the friction we want when someone invents a fourteenth context.
 */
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

/** One name segment: lowercase alphanumeric words joined by single underscores. */
const SEGMENT = '[a-z][a-z0-9]*(?:_[a-z0-9]+)*'

/**
 * The one regex that decides whether a string is a well-formed event name.
 *
 * Stateless (no `g` flag), so it is safe to share — a `lastIndex`-carrying regex used
 * from two call sites fails every other call, which is the kind of bug that only shows up
 * once the catalog has more than one consumer.
 */
export const EVENT_NAME_PATTERN = new RegExp(
  `^(${EVENT_CONTEXTS.join('|')})\\.(${SEGMENT})\\.(${SEGMENT})@([1-9][0-9]*)$`,
)

/**
 * Compile-time approximation of the grammar, used to constrain catalog keys.
 *
 * `${bigint}` rather than `${number}` for the version: `${number}` happily matches
 * `@1.5` and `@1e3`, while `${bigint}` only matches integer literals — and C5 requires an
 * explicit *integer* version. The runtime regex above is still the authority (it also
 * pins the segment charset, which no template literal type can express); this type just
 * catches the common mistakes in the editor.
 */
export type EventNameString = `${EventContext}.${string}.${string}@${bigint}`

export interface EventNameParts {
  readonly context: EventContext
  readonly entity: string
  readonly verb: string
  readonly version: number
}

/**
 * Parse a name that arrived from outside the type system — an `event_store.type` column,
 * a config file, a plugin manifest. Returns a typed failure rather than throwing: an
 * unrecognised name in a durable table is an expected condition (an older build wrote it),
 * not a bug in this process.
 */
export function parseEventName(raw: string): Result<EventNameParts, DomainError> {
  const match = EVENT_NAME_PATTERN.exec(raw)
  if (match === null) {
    return err(
      domainError(
        'VALIDATION_FAILED',
        `"${raw}" is not a valid event name; expected context.entity.verb_past@version (CONTRACTS C5)`,
        { raw },
      ),
    )
  }

  const [, context, entity, verb, version] = match
  // Every group in the pattern is mandatory, so a successful match populates all four.
  // `noUncheckedIndexedAccess` cannot know that, and a non-null assertion is banned, so
  // the guard is written out rather than asserted away.
  if (
    context === undefined ||
    entity === undefined ||
    verb === undefined ||
    version === undefined
  ) {
    return err(domainError('VALIDATION_FAILED', `"${raw}" matched but produced no groups`, { raw }))
  }

  return ok({
    context: context as EventContext,
    entity,
    verb,
    version: Number.parseInt(version, 10),
  })
}

/** True when `raw` is well-formed. Says nothing about whether the catalog knows it. */
export function isWellFormedEventName(raw: string): boolean {
  return EVENT_NAME_PATTERN.test(raw)
}

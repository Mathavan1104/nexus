import { domainError, err, newId, ok, type DomainError, type Result } from '@nexus/core'
import {
  EVENT_CATALOG,
  isEventName,
  type CatalogEntry,
  type EventName,
  type PayloadOf,
} from './catalog.ts'

/**
 * The event envelope: what a catalog payload becomes once it is a fact in the store.
 *
 * Field-for-field this is the shipped `event_store` table (ADR-006), because the outbox
 * *is* the event bus — the same row is the durable log, the user-visible timeline, and the
 * audit trail. Doc 02 §7's envelope sketch also carried an `entityRef`; the shipped schema
 * has no such column, and per-event payloads carry their own subject id, so it is absent
 * here rather than invented.
 */

/** Who caused the event. Matches `event_store.actor_type`. */
export const ACTOR_TYPES = ['user', 'agent', 'system'] as const
export type ActorType = (typeof ACTOR_TYPES)[number]

export interface DomainEvent<Name extends EventName = EventName> {
  /** cuid2 (C1). Stable across replays; the idempotency anchor for consumers. */
  readonly id: string
  /**
   * `event_store.seq` — INTEGER AUTOINCREMENT, the C1 exception. Ordering *is* the
   * contract here: consumers page the outbox by cursor, and provenance refs point at seqs.
   * Never order by `id`; a cuid2 is deliberately not sortable.
   */
  readonly seq: number
  readonly name: Name
  readonly version: number
  readonly workspaceId: string
  readonly payload: PayloadOf<Name>
  readonly occurredAt: Date
  readonly actorType: ActorType
  /** Ties a whole causal fan-out together: web → job → agent → model call (ADR-016). */
  readonly correlationId: string | null
  /** The event id that caused this one. Walking these backwards is the provenance chain. */
  readonly causationId: string | null
}

/**
 * Every event, as a discriminated union on `name`.
 *
 * `DomainEvent<EventName>` would give a *union of payloads* on a single object type, which
 * narrows to nothing useful. Distributing over the name union first means
 * `if (e.name === 'execution.task.completed@1')` narrows `e.payload` to that event's
 * payload — which is the whole point of a typed catalog.
 */
export type AnyDomainEvent = { [Name in EventName]: DomainEvent<Name> }[EventName]

/** The events a consumer declaring `Names` can receive, correctly narrowed. */
export type DomainEventFor<Names extends EventName> = {
  [Name in Names]: DomainEvent<Name>
}[Names]

/** An `event_store` row as the dispatcher reads it, before decoding. */
export interface EventRow {
  readonly seq: number
  readonly id: string
  readonly workspaceId: string
  /** The full name including `@version`, e.g. `execution.task.completed@1`. */
  readonly type: string
  readonly version: number
  readonly payloadJson: string
  readonly occurredAt: Date
  readonly actorType: string
  readonly correlationId: string | null
  readonly causationId: string | null
}

/** A row ready to insert. No `seq` — SQLite assigns it, and that is what makes it ordered. */
export type NewEventRow = Omit<EventRow, 'seq'>

export interface EmitEventInput<Name extends EventName> {
  readonly name: Name
  readonly workspaceId: string
  readonly payload: PayloadOf<Name>
  readonly actorType: ActorType
  /** Defaults to now. Passed explicitly when backfilling or importing history. */
  readonly occurredAt?: Date
  readonly correlationId?: string | null
  readonly causationId?: string | null
  /** Supplied only by tests and importers; otherwise a fresh cuid2. */
  readonly id?: string
}

/**
 * Validate a payload and produce the row to insert into the outbox.
 *
 * The producer half of the contract, and the reason it returns a `Result`: the outbox
 * insert happens inside the same transaction as the domain write (ADR-006, C12), so a
 * payload that fails validation must be a value the caller can react to — rolling back a
 * legitimate user action because of a thrown ZodError deep inside a repository is the
 * worst of both worlds.
 */
export function buildEventRow<Name extends EventName>(
  input: EmitEventInput<Name>,
): Result<NewEventRow, DomainError> {
  // Widened to the erased entry type deliberately: indexing the catalog with a generic
  // name yields a union of ~50 distinct schema types, and calling `.safeParse` on that
  // union is a typecheck coin-flip. The payload's type was already proven by the caller's
  // `PayloadOf<Name>` argument, so nothing is lost.
  const entry: CatalogEntry = EVENT_CATALOG[input.name]
  const parsed = entry.schema.safeParse(input.payload)
  if (!parsed.success) {
    return err(
      domainError('VALIDATION_FAILED', `payload for ${input.name} failed validation`, {
        name: input.name,
        issues: parsed.error.issues,
      }),
    )
  }

  return ok({
    id: input.id ?? newId(),
    workspaceId: input.workspaceId,
    type: input.name,
    version: entry.version,
    payloadJson: JSON.stringify(parsed.data),
    occurredAt: input.occurredAt ?? new Date(),
    actorType: input.actorType,
    correlationId: input.correlationId ?? null,
    causationId: input.causationId ?? null,
  })
}

function isActorType(raw: string): raw is ActorType {
  return (ACTOR_TYPES as readonly string[]).includes(raw)
}

/**
 * Decode a stored row back into a typed event.
 *
 * Every failure mode here is *expected*, not exceptional: a row written by a newer build
 * names an event this one has never heard of; a row written by an older build has a
 * payload shape this build's schema rejects. Doc 06 §9.3's answer to skew is "new work
 * waits, never corruption", and that requires the dispatcher to be able to see a bad row
 * and quarantine it rather than crash the drain loop for every other event behind it.
 */
export function decodeEventRow(row: EventRow): Result<AnyDomainEvent, DomainError> {
  if (!isEventName(row.type)) {
    return err(
      domainError('VALIDATION_FAILED', `unknown event name "${row.type}"`, {
        seq: row.seq,
        type: row.type,
      }),
    )
  }

  if (!isActorType(row.actorType)) {
    return err(
      domainError('VALIDATION_FAILED', `unknown actor type "${row.actorType}"`, {
        seq: row.seq,
        actorType: row.actorType,
      }),
    )
  }

  let raw: unknown
  try {
    raw = JSON.parse(row.payloadJson)
  } catch {
    return err(
      domainError('VALIDATION_FAILED', `payload for seq ${row.seq} is not valid JSON`, {
        seq: row.seq,
      }),
    )
  }

  const entry: CatalogEntry = EVENT_CATALOG[row.type]
  const parsed = entry.schema.safeParse(raw)
  if (!parsed.success) {
    return err(
      domainError('VALIDATION_FAILED', `payload for ${row.type} (seq ${row.seq}) failed validation`, {
        seq: row.seq,
        name: row.type,
        issues: parsed.error.issues,
      }),
    )
  }

  // The cast is the one place the name→payload correlation leaves the type system.
  // `row.type` has been narrowed to a literal `EventName` and the payload has been parsed
  // by *that name's own schema*, so the pairing is sound; TypeScript simply cannot express
  // "these two narrowings are the same narrowing" across a generic boundary.
  return ok({
    id: row.id,
    seq: row.seq,
    name: row.type,
    version: entry.version,
    workspaceId: row.workspaceId,
    payload: parsed.data,
    occurredAt: row.occurredAt,
    actorType: row.actorType,
    correlationId: row.correlationId,
    causationId: row.causationId,
  } as AnyDomainEvent)
}

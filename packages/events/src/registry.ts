import { domainError, err, ok, type DomainError, type Result } from '@nexus/core'
import { catalogEntry, isEventName, type CatalogEntry, type EventName } from './catalog.ts'
import type { AnyDomainEvent, DomainEventFor } from './event.ts'

/**
 * The consumer registry the outbox dispatcher drives (ADR-006).
 *
 * The dispatcher tails `event_store`, and for each row asks this registry which consumers
 * declared an interest. Consumers run as jobs, one per `(consumer, event)` pair, keyed for
 * idempotency by `<consumerId>:<seq>` (doc 02 §8) — so a consumer that crashes mid-run
 * cannot double-apply on retry, and a consumer added later can be replayed over history
 * without touching the others.
 *
 * The registry deliberately does not execute anything. Keeping "who handles this?" pure
 * and synchronous means the fan-out decision is testable without a queue, a database, or a
 * clock — and it keeps this package inside layer 2, where it cannot see either.
 */

export interface ConsumerContext {
  readonly consumerId: string
  /** 1 on first delivery. Delivery is at-least-once, so handlers must be idempotent. */
  readonly attempt: number
  /** Fired on job timeout or cancellation. Long loops must check it (doc 02 §8). */
  readonly signal: AbortSignal
  readonly log: (message: string, detail?: Record<string, unknown>) => void
}

/**
 * A consumer, typed by the exact set of names it declares.
 *
 * `Names` is inferred from the `events` array, so `handle` receives a union narrowed to
 * precisely those events — subscribe to `execution.task.completed@1` and `payload.goalIds`
 * is there without a cast; add a name to the array and the handler must widen to match.
 *
 * **`handle` is declared as a method, not a property, and that is load-bearing.** Under
 * `strictFunctionTypes` a property-style function is contravariant in its parameter, so a
 * consumer of one event would not be assignable to `EventConsumer<EventName>` and the
 * registry could not hold consumers with different name sets in one map without a cast.
 * Method syntax is checked bivariantly, which is exactly the relaxation wanted here: the
 * registry only ever invokes a handler with an event whose name that handler registered
 * under, so the wider parameter type is never actually produced.
 */
export interface EventConsumer<Names extends EventName = EventName> {
  /** Stable across restarts and releases — it is half of the idempotency key. */
  readonly id: string
  readonly events: readonly Names[]
  handle(event: DomainEventFor<Names>, ctx: ConsumerContext): Promise<void>
}

/**
 * Declare a consumer with its event names inferred as literals.
 *
 * `const Names` is what makes `events: ['execution.task.completed@1']` infer the literal
 * type instead of widening to `EventName[]`. Without it every handler would receive the
 * full 50-event union and have to re-narrow by hand, which is the boilerplate this
 * registry exists to delete.
 */
export function defineConsumer<const Names extends EventName>(
  consumer: EventConsumer<Names>,
): EventConsumer<Names> {
  return consumer
}

/** A consumer after registration, with its name set erased to the full union. */
export interface RegisteredConsumer {
  readonly id: string
  readonly events: readonly EventName[]
  handle(event: AnyDomainEvent, ctx: ConsumerContext): Promise<void>
}

/** What the dispatcher needs to fan one row out. */
export interface DispatchPlan {
  readonly name: EventName
  readonly entry: CatalogEntry
  readonly consumers: readonly RegisteredConsumer[]
}

/**
 * The idempotency key for one `(consumer, event)` delivery (doc 02 §8).
 *
 * `seq` rather than the event id because it is the dispatcher's cursor: replaying a range
 * regenerates exactly the same keys, so a replay is a no-op for work already done.
 */
export function consumerJobKey(consumerId: string, seq: number): string {
  return `${consumerId}:${seq}`
}

export class ConsumerRegistry {
  readonly #byId: Map<string, RegisteredConsumer>
  readonly #byEvent: Map<EventName, RegisteredConsumer[]>

  constructor() {
    this.#byId = new Map()
    this.#byEvent = new Map()
  }

  /**
   * Register a consumer.
   *
   * Returns a `Result` rather than throwing because registration is not always static:
   * module manifests (02 §9) are assembled at boot from a list both processes build
   * independently, and a boot-time throw in the engine is a process that never starts and
   * a briefing that never runs. A typed failure lets the boot sequence report which module
   * is broken and continue with the rest.
   */
  register(consumer: EventConsumer): Result<void, DomainError> {
    if (consumer.id.length === 0) {
      return err(domainError('VALIDATION_FAILED', 'consumer id must not be empty'))
    }

    if (this.#byId.has(consumer.id)) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          `consumer "${consumer.id}" is already registered; ids are idempotency keys and must be unique`,
          { consumerId: consumer.id },
        ),
      )
    }

    if (consumer.events.length === 0) {
      return err(
        domainError('VALIDATION_FAILED', `consumer "${consumer.id}" subscribes to no events`, {
          consumerId: consumer.id,
        }),
      )
    }

    // The type system already rejects an unknown name at every call site that has the
    // literal. This guard is for the call sites that do not: names arriving from a plugin
    // manifest, a settings row, or a JSON config are `string` at runtime, and a consumer
    // silently subscribed to an event that does not exist is a feature that never fires
    // and never complains.
    const unknown = consumer.events.filter((name) => !isEventName(name))
    if (unknown.length > 0) {
      return err(
        domainError(
          'VALIDATION_FAILED',
          `consumer "${consumer.id}" subscribes to unknown event(s): ${unknown.join(', ')}`,
          { consumerId: consumer.id, unknown },
        ),
      )
    }

    const seen = new Set<EventName>()
    for (const name of consumer.events) {
      if (seen.has(name)) {
        return err(
          domainError(
            'VALIDATION_FAILED',
            `consumer "${consumer.id}" lists "${name}" twice; it would be delivered twice per event`,
            { consumerId: consumer.id, name },
          ),
        )
      }
      seen.add(name)
    }

    const registered: RegisteredConsumer = consumer
    this.#byId.set(consumer.id, registered)
    for (const name of seen) {
      const existing = this.#byEvent.get(name)
      if (existing === undefined) this.#byEvent.set(name, [registered])
      else existing.push(registered)
    }

    return ok(undefined)
  }

  /** Register many, stopping at the first failure so a partial boot is never silent. */
  registerAll(consumers: readonly EventConsumer[]): Result<void, DomainError> {
    for (const consumer of consumers) {
      const result = this.register(consumer)
      if (!result.ok) return result
    }
    return ok(undefined)
  }

  /** Consumers subscribed to `name`, in registration order. Empty is normal, not an error. */
  consumersFor(name: EventName): readonly RegisteredConsumer[] {
    return this.#byEvent.get(name) ?? []
  }

  /** Every name at least one consumer wants — the dispatcher's skip list for the rest. */
  subscribedNames(): readonly EventName[] {
    return [...this.#byEvent.keys()].sort()
  }

  consumer(id: string): RegisteredConsumer | undefined {
    return this.#byId.get(id)
  }

  size(): number {
    return this.#byId.size
  }

  /**
   * Resolve a raw `event_store.type` value into a dispatch plan.
   *
   * This is the dispatcher's entry point, and it takes a `string` on purpose: the column is
   * plain `TEXT`, and a row written by a newer build can name an event this build has never
   * heard of (doc 06 §9.3's skew case). Returning a typed failure lets the engine park that
   * row and keep draining the ones behind it — "new work waits, never corruption".
   */
  resolve(rawName: string): Result<DispatchPlan, DomainError> {
    if (!isEventName(rawName)) {
      return err(
        domainError('VALIDATION_FAILED', `unknown event name "${rawName}"`, { rawName }),
      )
    }
    return ok({
      name: rawName,
      entry: catalogEntry(rawName),
      consumers: this.consumersFor(rawName),
    })
  }
}

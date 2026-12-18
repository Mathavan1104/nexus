import type { NexusDb } from '@nexus/db'
import { enqueueJob } from '@nexus/db'

/**
 * The outbox dispatcher (ADR-006, doc 02 §6).
 *
 * Domain events are appended to `event_store` in the *same transaction* as the state
 * change that produced them, so an event describing a change that never committed is
 * impossible. This loop is the other half: it tails the store and turns each event into
 * work for the consumers that care.
 *
 * Three properties this design buys, none of which are free:
 *
 *  - **At-least-once, never at-most-once.** The watermark advances only after consumer
 *    jobs are enqueued *in the same transaction* as the watermark write. A crash between
 *    the two re-delivers; it never drops.
 *  - **Idempotent by construction.** Each consumer job carries the idempotency key
 *    `<consumer>:<event.seq>`, and the unique index on (type, idempotencyKey) makes a
 *    duplicate enqueue a structural no-op. Re-delivery is therefore cheap and safe
 *    rather than something handlers must each defend against.
 *  - **Ordered.** `event_store.seq` is INTEGER AUTOINCREMENT and SQLite's WAL permits one
 *    writer, so seq is a total order over events from both processes. No vector clocks.
 */

export interface ConsumerSpec {
  /** Stable name — half of the idempotency key, so renaming replays history. */
  readonly name: string
  /** Exact event names this consumer subscribes to (CONTRACTS C5 grammar). */
  readonly events: readonly string[]
  /** The job type enqueued to do the actual work. */
  readonly jobType: string
  /** Optional priority for the enqueued job; defaults to normal. */
  readonly priority?: number
}

export interface StoredEvent {
  readonly seq: number
  readonly id: string
  readonly workspaceId: string
  readonly type: string
  readonly payloadJson: string
  readonly correlationId: string | null
}

export interface DispatcherOptions {
  readonly db: NexusDb
  readonly consumers: readonly ConsumerSpec[]
  readonly batchSize?: number
  readonly pollIntervalMs?: number
  readonly log?: (level: 'info' | 'warn' | 'error', msg: string, detail?: Record<string, unknown>) => void
}

export class OutboxDispatcher {
  readonly #db: NexusDb
  readonly #byEvent = new Map<string, ConsumerSpec[]>()
  readonly #consumers: readonly ConsumerSpec[]
  readonly #batchSize: number
  readonly #pollIntervalMs: number
  readonly #log: NonNullable<DispatcherOptions['log']>

  #running = false
  #loop: Promise<void> | null = null

  readonly stats = { dispatched: 0, jobsEnqueued: 0, unconsumed: 0 }

  constructor(options: DispatcherOptions) {
    this.#db = options.db
    this.#consumers = options.consumers
    this.#batchSize = options.batchSize ?? 100
    this.#pollIntervalMs = options.pollIntervalMs ?? 100
    this.#log = options.log ?? (() => {})

    for (const consumer of options.consumers) {
      for (const eventName of consumer.events) {
        const list = this.#byEvent.get(eventName)
        if (list) list.push(consumer)
        else this.#byEvent.set(eventName, [consumer])
      }
    }
  }

  /** Undispatched events, oldest first. Served by the `event_undispatched` partial index. */
  pending(limit = this.#batchSize): StoredEvent[] {
    return this.#db.sqlite
      .prepare(
        `SELECT seq, id, workspaceId, type, payloadJson, correlationId
           FROM event_store
          WHERE dispatchedAt IS NULL
          ORDER BY seq ASC
          LIMIT ?`,
      )
      .all(limit) as StoredEvent[]
  }

  /**
   * Dispatch one batch. Returns how many events were processed.
   *
   * Each event's consumer jobs and its watermark write happen in ONE transaction. That
   * ordering is the entire correctness argument: enqueue-then-mark in separate
   * transactions would drop work on a crash between them, and mark-then-enqueue would
   * lose events outright.
   */
  async dispatchBatch(): Promise<number> {
    const events = this.pending()
    if (events.length === 0) return 0

    for (const event of events) {
      const consumers = this.#byEvent.get(event.type) ?? []

      await this.#db.withTransaction(async (tx) => {
        for (const consumer of consumers) {
          const result = await enqueueJob(
            tx,
            consumer.jobType,
            { eventId: event.id, eventSeq: event.seq, eventType: event.type, payload: JSON.parse(event.payloadJson) },
            {
              workspaceId: event.workspaceId,
              // <consumer>:<seq> — the unique index turns a re-delivered event into a
              // no-op, which is what makes at-least-once delivery tolerable.
              idempotencyKey: `${consumer.name}:${event.seq}`,
              correlationId: event.correlationId ?? `event:${event.id}`,
              ...(consumer.priority === undefined ? {} : { priority: consumer.priority }),
            },
          )
          if (result.created) this.stats.jobsEnqueued++
        }

        await tx.eventStore.update({
          where: { id: event.id },
          data: { dispatchedAt: new Date() },
        })
      })

      this.stats.dispatched++
      if (consumers.length === 0) {
        // Not an error — most events have no consumer yet, and the event store is also
        // the timeline and audit log. Counted so the Inspector can show it rather than
        // leaving an operator wondering why nothing happened.
        this.stats.unconsumed++
      }
    }

    return events.length
  }

  /** Drain until the outbox is empty. The deterministic path used by tests. */
  async drain(maxBatches = 1000): Promise<number> {
    let total = 0
    for (let i = 0; i < maxBatches; i++) {
      const n = await this.dispatchBatch()
      if (n === 0) break
      total += n
    }
    return total
  }

  async start(): Promise<void> {
    if (this.#running) return
    this.#running = true
    this.#loop = this.#tailLoop()
    this.#log('info', `outbox dispatcher started with ${this.#consumers.length} consumer(s)`)
  }

  async stop(): Promise<void> {
    this.#running = false
    if (this.#loop) await this.#loop.catch(() => {})
    this.#loop = null
  }

  async #tailLoop(): Promise<void> {
    while (this.#running) {
      try {
        const n = await this.dispatchBatch()
        // Only sleep when idle: a backlog drains at full speed rather than one batch per
        // poll interval, which matters after the engine has been down.
        if (n === 0) await new Promise((r) => setTimeout(r, this.#pollIntervalMs))
      } catch (error) {
        this.#log('error', 'outbox dispatch failed', { error: String(error) })
        await new Promise((r) => setTimeout(r, this.#pollIntervalMs))
      }
    }
  }

  /**
   * Replay: clear the watermark for a seq range so events are dispatched again.
   *
   * Used when a consumer is added or fixed and needs to see history. Consumer jobs are
   * keyed by `<consumer>:<seq>`, so replaying only produces work for consumers that have
   * not already handled those events — an existing consumer's jobs collapse to no-ops
   * instead of re-running side effects.
   */
  replay(fromSeq: number, toSeq: number): number {
    const info = this.#db.sqlite
      .prepare(`UPDATE event_store SET dispatchedAt = NULL WHERE seq >= ? AND seq <= ?`)
      .run(fromSeq, toSeq)
    this.#log('warn', `replaying events ${fromSeq}..${toSeq}`, { count: info.changes })
    return info.changes
  }

  /** How far behind the dispatcher is — surfaced by the Inspector. */
  lag(): { undispatched: number; oldestSeq: number | null } {
    const row = this.#db.sqlite
      .prepare(`SELECT COUNT(*) AS c, MIN(seq) AS oldest FROM event_store WHERE dispatchedAt IS NULL`)
      .get() as { c: number; oldest: number | null }
    return { undispatched: row.c, oldestSeq: row.oldest }
  }
}

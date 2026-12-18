import { nextRunAt as backoffNextRunAt, nextOccurrence } from '@nexus/core'
import type { ClaimedJob, JobContext } from '@nexus/core'
import { enqueueJob, JobStore, type NexusDb } from '@nexus/db'
import type { JobHandlerRegistry } from './registry.ts'

/**
 * The NEXUS job engine (ADR-005, doc 02 §8).
 *
 * Design notes worth knowing before changing anything here:
 *
 *  - **Claims are atomic in SQL**, not guarded by an in-process mutex, so correctness
 *    survives a second engine being started by accident.
 *  - **Timeouts are cooperative.** Node cannot preempt synchronous code, so the runner
 *    races the handler promise against a timer and fires an AbortSignal. A handler that
 *    ignores the signal will be abandoned, not stopped — the contract requires async
 *    implementations that check `signal.aborted` in loops.
 *  - **Deterministic failures skip retries.** A payload that fails schema validation is
 *    quarantined immediately: burning five exponential retries on a bug teaches nothing
 *    and delays the operator seeing it by an hour.
 */

export interface EngineOptions {
  readonly db: NexusDb
  readonly registry: JobHandlerRegistry
  readonly workerCount?: number
  readonly pollIntervalMs?: number
  readonly heartbeatIntervalMs?: number
  readonly janitorIntervalMs?: number
  readonly staleAfterMs?: number
  readonly schedulerIntervalMs?: number
  readonly log?: (level: 'info' | 'warn' | 'error', msg: string, detail?: Record<string, unknown>) => void
}

export interface EngineStats {
  claimed: number
  succeeded: number
  failed: number
  quarantined: number
  timedOut: number
  scheduled: number
}

export class JobEngine {
  readonly #db: NexusDb
  readonly #store: JobStore
  readonly #registry: JobHandlerRegistry
  readonly #opts: Required<Omit<EngineOptions, 'db' | 'registry' | 'log'>>
  readonly #log: NonNullable<EngineOptions['log']>

  /** In-flight count per job type, the input to the saturated-types exclusion. */
  readonly #inFlight = new Map<string, number>()
  readonly #aborters = new Map<string, AbortController>()

  #running = false
  #loops: Promise<void>[] = []
  readonly stats: EngineStats = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    quarantined: 0,
    timedOut: 0,
    scheduled: 0,
  }

  constructor(options: EngineOptions) {
    this.#db = options.db
    this.#store = new JobStore(options.db)
    this.#registry = options.registry
    this.#opts = {
      workerCount: options.workerCount ?? 4,
      pollIntervalMs: options.pollIntervalMs ?? 250,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 15_000,
      janitorIntervalMs: options.janitorIntervalMs ?? 60_000,
      staleAfterMs: options.staleAfterMs ?? 90_000,
      schedulerIntervalMs: options.schedulerIntervalMs ?? 15_000,
    }
    this.#log = options.log ?? (() => {})
  }

  get store(): JobStore {
    return this.#store
  }

  /** Crash recovery, then start the worker pool, janitor, and scheduler. */
  async start(): Promise<void> {
    if (this.#running) return
    this.#running = true

    const recovered = this.#store.recoverOrphans()
    if (recovered > 0) {
      this.#log('warn', `recovered ${recovered} job(s) orphaned by a previous crash`, { recovered })
    }

    for (let i = 0; i < this.#opts.workerCount; i++) {
      this.#loops.push(this.#workerLoop(`worker-${i}`))
    }
    this.#loops.push(this.#janitorLoop())
    this.#loops.push(this.#schedulerLoop())
    this.#log('info', `job engine started with ${this.#opts.workerCount} workers`)
  }

  async stop(): Promise<void> {
    this.#running = false
    for (const controller of this.#aborters.values()) controller.abort()
    await Promise.allSettled(this.#loops)
    this.#loops = []
  }

  /** Drain the queue and return — the deterministic path used by tests and the demo. */
  async runUntilIdle(maxIterations = 1000): Promise<void> {
    for (let i = 0; i < maxIterations; i++) {
      const job = this.#store.claim('runner', this.#saturatedTypes())
      if (!job) return
      await this.#execute(job, 'runner')
    }
  }

  #saturatedTypes(): string[] {
    const saturated: string[] = []
    for (const [type, count] of this.#inFlight) {
      if (count >= this.#registry.concurrencyFor(type)) saturated.push(type)
    }
    return saturated
  }

  async #workerLoop(workerId: string): Promise<void> {
    while (this.#running) {
      let job: ClaimedJob | null = null
      try {
        job = this.#store.claim(workerId, this.#saturatedTypes())
      } catch (error) {
        this.#log('error', 'claim failed', { error: String(error) })
      }

      if (!job) {
        await this.#sleep(this.#opts.pollIntervalMs)
        continue
      }
      await this.#execute(job, workerId)
    }
  }

  async #execute(job: ClaimedJob, workerId: string): Promise<void> {
    this.stats.claimed++
    this.#inFlight.set(job.type, (this.#inFlight.get(job.type) ?? 0) + 1)

    const startedAt = new Date()
    const runId = this.#store.startRun(job.id, job.attempts, workerId)
    const controller = new AbortController()
    this.#aborters.set(job.id, controller)

    const heartbeat = setInterval(
      () => this.#store.heartbeat(job.id),
      this.#opts.heartbeatIntervalMs,
    )

    try {
      const spec = this.#registry.get(job.type)
      if (!spec) {
        // An unknown type is a deployment mistake, not a transient fault. Retrying it
        // five times over an hour would just delay the operator noticing.
        this.#store.fail(job.id, `no handler registered for type "${job.type}"`, null)
        this.#store.finishRun(runId, 'failed', JSON.stringify({ kind: 'no_handler' }), startedAt)
        this.stats.quarantined++
        return
      }

      const parsed = spec.schema.safeParse(JSON.parse(job.payloadJson))
      if (!parsed.success) {
        this.#store.fail(job.id, `payload failed validation: ${parsed.error.message}`, null)
        this.#store.finishRun(
          runId,
          'failed',
          JSON.stringify({ kind: 'invalid_payload', issues: parsed.error.issues }),
          startedAt,
        )
        this.stats.quarantined++
        return
      }

      const ctx: JobContext = {
        jobId: job.id,
        workspaceId: job.workspaceId,
        attempt: job.attempts,
        correlationId: job.correlationId,
        signal: controller.signal,
        log: (message, detail) => this.#log('info', message, { jobId: job.id, ...detail }),
      }

      const timeoutMs = spec.timeoutMs ?? job.timeoutMs
      const result = await this.#raceTimeout(
        spec.handle(parsed.data as never, ctx),
        timeoutMs,
        controller,
      )

      if (result.timedOut) {
        this.stats.timedOut++
        this.#onFailure(job, runId, startedAt, `timed out after ${timeoutMs}ms`, 'timed_out')
        return
      }

      this.#store.succeed(job.id, result.value)
      this.#store.finishRun(runId, 'succeeded', null, startedAt)
      this.stats.succeeded++
    } catch (error) {
      this.#onFailure(job, runId, startedAt, String(error), 'failed')
    } finally {
      clearInterval(heartbeat)
      this.#aborters.delete(job.id)
      const remaining = (this.#inFlight.get(job.type) ?? 1) - 1
      if (remaining <= 0) this.#inFlight.delete(job.type)
      else this.#inFlight.set(job.type, remaining)
    }
  }

  #onFailure(
    job: ClaimedJob,
    runId: number,
    startedAt: Date,
    message: string,
    outcome: 'failed' | 'timed_out',
  ): void {
    const exhausted = job.attempts >= job.maxAttempts
    const retryAt = exhausted ? null : backoffNextRunAt(job.attempts, new Date())
    const state = this.#store.fail(job.id, message, retryAt)
    this.#store.finishRun(runId, outcome, JSON.stringify({ message }), startedAt)

    if (state === 'quarantined') {
      this.stats.quarantined++
      this.#log('error', `job quarantined after ${job.attempts} attempts`, {
        jobId: job.id,
        type: job.type,
        message,
      })
    } else {
      this.stats.failed++
      this.#log('warn', `job failed, retrying`, {
        jobId: job.id,
        type: job.type,
        attempt: job.attempts,
        retryAt: retryAt?.toISOString(),
      })
    }
  }

  async #raceTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    controller: AbortController,
  ): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
    let timedOut = false
    let timer: NodeJS.Timeout | undefined

    const timeout = new Promise<{ timedOut: true }>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort()
        resolve({ timedOut: true })
      }, timeoutMs)
    })

    /**
     * The handler promise needs a rejection handler attached *before* the race settles.
     *
     * When a timeout fires we abort the signal and stop waiting — but the handler is
     * still running, and a well-behaved one rejects shortly after (that is what
     * honouring the AbortSignal looks like). By then `Promise.race` has resolved, so
     * nothing is awaiting it: the rejection is unhandled, and Node terminates the
     * process on unhandled rejections by default. One slow job would take the engine
     * down, taking every other job with it.
     *
     * Attaching the handler here means a late rejection is logged and absorbed, while a
     * rejection that arrives *before* the timeout still propagates to the caller as a
     * normal failure.
     */
    const guarded = promise.then(
      (value) => ({ timedOut: false as const, value }),
      (error: unknown) => {
        if (timedOut) {
          this.#log('warn', 'handler rejected after being abandoned by its timeout', {
            error: String(error),
          })
          return { timedOut: true as const }
        }
        throw error
      },
    )

    try {
      return await Promise.race([guarded, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async #janitorLoop(): Promise<void> {
    while (this.#running) {
      await this.#sleep(this.#opts.janitorIntervalMs)
      if (!this.#running) return
      try {
        const swept = this.#store.sweepStale(this.#opts.staleAfterMs)
        if (swept > 0) this.#log('warn', `requeued ${swept} job(s) with stale heartbeats`)
      } catch (error) {
        this.#log('error', 'janitor failed', { error: String(error) })
      }
    }
  }

  /**
   * Enqueue due schedules. The idempotency key `${name}@${nextRunAt}` makes
   * double-enqueue structurally impossible, so a scheduler tick that runs twice — or two
   * engines briefly overlapping — cannot produce two morning briefings.
   */
  async tickScheduler(now = new Date()): Promise<number> {
    let enqueued = 0
    for (const schedule of this.#store.dueSchedules(now)) {
      const fireAt = new Date(schedule.nextRunAt)
      let next: Date
      try {
        next = nextOccurrence(schedule.cronExpr, now)
      } catch (error) {
        this.#log('error', `schedule "${schedule.name}" has an invalid cron expression`, {
          error: String(error),
        })
        continue
      }

      // catch_up: 'skip' abandons the missed window entirely; 'latest' (default) fires it
      // once. Reopening a laptop after a long weekend must not replay three briefings.
      if (schedule.catchUp !== 'skip') {
        await this.#db.withTransaction(async (tx) => {
          const res = await enqueueJob(tx, schedule.jobType, JSON.parse(schedule.payloadJson), {
            workspaceId: schedule.workspaceId,
            idempotencyKey: `${schedule.name}@${fireAt.toISOString()}`,
            correlationId: `schedule:${schedule.name}`,
          })
          if (res.created) enqueued++
        })
      }
      this.#store.advanceSchedule(schedule.id, next, now)
    }
    this.stats.scheduled += enqueued
    return enqueued
  }

  async #schedulerLoop(): Promise<void> {
    while (this.#running) {
      try {
        await this.tickScheduler()
      } catch (error) {
        this.#log('error', 'scheduler failed', { error: String(error) })
      }
      await this.#sleep(this.#opts.schedulerIntervalMs)
    }
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}

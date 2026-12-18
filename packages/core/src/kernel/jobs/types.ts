import type { z } from 'zod'

/**
 * Job engine types (ADR-005, doc 02 §8).
 *
 * We own the queue rather than renting one, because a Redis-backed queue is banned by
 * ADR-000 and unnecessary at single-user scale. The compensating obligation is that the
 * edge cases have to be specified rather than inherited: crash recovery, poison messages,
 * timeouts, and double-claim are all handled explicitly here and in the runner.
 */

export const JOB_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'quarantined',
  'cancelled',
] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export const JOB_RUN_OUTCOMES = ['succeeded', 'failed', 'timed_out', 'crashed'] as const
export type JobRunOutcome = (typeof JOB_RUN_OUTCOMES)[number]

export type CatchUpPolicy = 'latest' | 'all' | 'skip'

export interface JobContext {
  readonly jobId: string
  readonly workspaceId: string
  readonly attempt: number
  readonly correlationId: string | null
  /**
   * Fired on timeout or cancellation. Timeouts are cooperative — Node cannot preempt
   * synchronous code — so a handler that ignores this signal can only be waited for, not
   * stopped. Long loops must check it.
   */
  readonly signal: AbortSignal
  /** Structured logging bound to this job's correlation id. */
  readonly log: (message: string, detail?: Record<string, unknown>) => void
}

export interface JobHandlerSpec<TPayload = unknown> {
  readonly type: string
  /** Payload contract. Validated at enqueue AND at execution (ADR-003). */
  readonly schema: z.ZodType<TPayload>
  /**
   * Max concurrent executions of this type. Defaults to 2; types that call the model
   * gateway default to 1, so a burst of enrichment cannot starve the interactive path.
   */
  readonly concurrency?: number
  readonly maxAttempts?: number
  readonly timeoutMs?: number
  readonly handle: (payload: TPayload, ctx: JobContext) => Promise<unknown>
}

export interface EnqueueOptions {
  readonly workspaceId: string
  readonly priority?: number
  readonly runAt?: Date
  readonly maxAttempts?: number
  readonly timeoutMs?: number
  /**
   * Makes enqueue exactly-once. Outbox consumers use `<consumer>:<event.seq>`, scheduler
   * jobs `<name>@<nextRunAt>`, command-enqueued jobs a domain key. A unique index makes
   * double-enqueue structurally impossible rather than merely unlikely.
   */
  readonly idempotencyKey?: string
  readonly correlationId?: string
}

/** A claimed job row, as the runner sees it. */
export interface ClaimedJob {
  readonly id: string
  readonly workspaceId: string
  readonly type: string
  readonly payloadJson: string
  readonly attempts: number
  readonly maxAttempts: number
  readonly timeoutMs: number
  readonly correlationId: string | null
}

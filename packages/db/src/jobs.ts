import { newId } from '@nexus/core/ids'
import type { ClaimedJob, EnqueueOptions, JobRunOutcome } from '@nexus/core'
import type { NexusDb, PrismaTx } from './client.ts'

/**
 * Job storage (doc 02 §8). All SQL for the job engine lives here; the runner in
 * `apps/engine` owns scheduling and execution but never writes SQL of its own.
 *
 * The claim is the load-bearing part. A single `UPDATE … RETURNING` is atomic under
 * SQLite's writer lock, so double-claim is impossible **by construction** rather than by
 * convention — even if a second engine process is started by accident.
 */

export interface EnqueueResult {
  readonly id: string
  /** False when an idempotency key already existed — the enqueue was a no-op. */
  readonly created: boolean
}

/**
 * Enqueue a job. Call inside `withTransaction` alongside the state change that motivates
 * it, so the job and the domain write commit together — a job describing work for a row
 * that never committed is the same class of bug as an orphaned outbox event.
 */
export async function enqueueJob(
  tx: PrismaTx,
  type: string,
  payload: unknown,
  options: EnqueueOptions,
): Promise<EnqueueResult> {
  const now = new Date()
  const id = newId()

  if (options.idempotencyKey) {
    const existing = await tx.job.findFirst({
      where: { type, idempotencyKey: options.idempotencyKey },
      select: { id: true },
    })
    if (existing) return { id: existing.id, created: false }
  }

  await tx.job.create({
    data: {
      id,
      workspaceId: options.workspaceId,
      type,
      payloadJson: JSON.stringify(payload),
      status: 'pending',
      priority: options.priority ?? 50,
      runAt: options.runAt ?? now,
      attempts: 0,
      maxAttempts: options.maxAttempts ?? 5,
      timeoutMs: options.timeoutMs ?? 120_000,
      idempotencyKey: options.idempotencyKey ?? null,
      correlationId: options.correlationId ?? null,
      updatedAt: now,
    },
  })
  return { id, created: true }
}

export class JobStore {
  // An explicit field, not a constructor parameter property: Node runs our TypeScript by
  // stripping types, which can erase annotations but cannot synthesise the assignment a
  // parameter property implies. Enforced by lint (see packages/config/eslint.base.js).
  readonly db: NexusDb

  constructor(db: NexusDb) {
    this.db = db
  }

  /**
   * Atomically claim one runnable job, excluding types whose per-type concurrency is
   * currently saturated. Returns null when there is nothing to do.
   */
  claim(workerId: string, saturatedTypes: readonly string[], now = new Date()): ClaimedJob | null {
    const ts = now.toISOString()
    // json_each over a bound JSON array keeps this one prepared statement regardless of
    // how many types are saturated — no SQL string building, no injection surface.
    const row = this.db.sqlite
      .prepare(
        `UPDATE job
            SET status = 'running', claimedBy = ?, claimedAt = ?, heartbeatAt = ?,
                startedAt = COALESCE(startedAt, ?), attempts = attempts + 1, updatedAt = ?
          WHERE id = (
            SELECT id FROM job
             WHERE status = 'pending'
               AND runAt <= ?
               AND type NOT IN (SELECT value FROM json_each(?))
             ORDER BY priority DESC, runAt ASC, id ASC
             LIMIT 1
          )
        RETURNING id, workspaceId, type, payloadJson, attempts, maxAttempts, timeoutMs, correlationId`,
      )
      .get(workerId, ts, ts, ts, ts, ts, JSON.stringify(saturatedTypes)) as ClaimedJob | undefined

    return row ?? null
  }

  /** Record the start of an attempt, for the Inspector's per-attempt history. */
  startRun(jobId: string, attempt: number, workerId: string, now = new Date()): number {
    const row = this.db.sqlite
      .prepare(
        `INSERT INTO job_run (jobId, attempt, workerId, status, startedAt)
         VALUES (?,?,?,'running',?)
         ON CONFLICT(jobId, attempt) DO UPDATE SET workerId = excluded.workerId
         RETURNING id`,
      )
      .get(jobId, attempt, workerId, now.toISOString()) as { id: number }
    return row.id
  }

  finishRun(runId: number, outcome: JobRunOutcome, errorJson: string | null, startedAt: Date): void {
    const now = new Date()
    this.db.sqlite
      .prepare(
        `UPDATE job_run SET status = ?, errorJson = ?, finishedAt = ?, durationMs = ?
          WHERE id = ?`,
      )
      .run(outcome, errorJson, now.toISOString(), now.getTime() - startedAt.getTime(), runId)
  }

  succeed(jobId: string, result: unknown, now = new Date()): void {
    const ts = now.toISOString()
    this.db.sqlite
      .prepare(
        `UPDATE job SET status = 'succeeded', finishedAt = ?, resultJson = ?, lastError = NULL,
                        heartbeatAt = NULL, updatedAt = ?
          WHERE id = ?`,
      )
      .run(ts, result === undefined ? null : JSON.stringify(result), ts, jobId)
  }

  /**
   * Fail an attempt: either schedule a retry or quarantine.
   *
   * `retryAt === null` means quarantine now — used for deterministic failures such as a
   * payload that will not parse. Burning five retries on a schema error teaches us
   * nothing and delays the operator seeing it by an hour.
   */
  fail(jobId: string, error: string, retryAt: Date | null, now = new Date()): 'pending' | 'quarantined' {
    const ts = now.toISOString()
    if (retryAt === null) {
      this.db.sqlite
        .prepare(
          `UPDATE job SET status = 'quarantined', lastError = ?, finishedAt = ?,
                          heartbeatAt = NULL, updatedAt = ? WHERE id = ?`,
        )
        .run(error, ts, ts, jobId)
      return 'quarantined'
    }
    this.db.sqlite
      .prepare(
        `UPDATE job SET status = 'pending', lastError = ?, runAt = ?, claimedBy = NULL,
                        claimedAt = NULL, heartbeatAt = NULL, updatedAt = ? WHERE id = ?`,
      )
      .run(error, retryAt.toISOString(), ts, jobId)
    return 'pending'
  }

  heartbeat(jobId: string, now = new Date()): void {
    this.db.sqlite
      .prepare(`UPDATE job SET heartbeatAt = ? WHERE id = ? AND status = 'running'`)
      .run(now.toISOString(), jobId)
  }

  /**
   * Crash recovery, run once at engine boot. With a single engine process, any `running`
   * row at boot is the orphan of a crash. `attempts` was already incremented at claim
   * time, so a job that crashes the process repeatedly converges to quarantine instead of
   * spinning forever — which is the behaviour you want at 3 a.m.
   */
  recoverOrphans(now = new Date()): number {
    const ts = now.toISOString()
    const info = this.db.sqlite
      .prepare(
        `UPDATE job SET status = 'pending', claimedBy = NULL, claimedAt = NULL,
                        heartbeatAt = NULL, runAt = ?, updatedAt = ?,
                        lastError = COALESCE(lastError, 'engine restarted while running')
          WHERE status = 'running'`,
      )
      .run(ts, ts)
    return info.changes
  }

  /** Belt and braces: requeue jobs whose worker stopped heart-beating. */
  sweepStale(staleAfterMs: number, now = new Date()): number {
    const cutoff = new Date(now.getTime() - staleAfterMs).toISOString()
    const info = this.db.sqlite
      .prepare(
        `UPDATE job SET status = 'pending', claimedBy = NULL, heartbeatAt = NULL,
                        runAt = ?, updatedAt = ?, lastError = 'worker heartbeat went stale'
          WHERE status = 'running' AND heartbeatAt IS NOT NULL AND heartbeatAt < ?`,
      )
      .run(now.toISOString(), now.toISOString(), cutoff)
    return info.changes
  }

  counts(): Record<string, number> {
    const rows = this.db.sqlite
      .prepare(`SELECT status, COUNT(*) AS c FROM job GROUP BY status`)
      .all() as { status: string; c: number }[]
    return Object.fromEntries(rows.map((r) => [r.status, r.c]))
  }

  /** Schedules whose next firing is due. */
  dueSchedules(now = new Date()): {
    id: string
    name: string
    cronExpr: string
    jobType: string
    payloadJson: string
    catchUp: string
    nextRunAt: string
    workspaceId: string
  }[] {
    return this.db.sqlite
      .prepare(
        `SELECT id, name, cronExpr, jobType, payloadJson, catchUp, nextRunAt, workspaceId
           FROM scheduled_job WHERE enabled = 1 AND nextRunAt <= ? ORDER BY nextRunAt`,
      )
      .all(now.toISOString()) as never
  }

  advanceSchedule(id: string, nextRunAt: Date, lastRunAt: Date): void {
    this.db.sqlite
      .prepare(`UPDATE scheduled_job SET nextRunAt = ?, lastRunAt = ?, updatedAt = ? WHERE id = ?`)
      .run(nextRunAt.toISOString(), lastRunAt.toISOString(), new Date().toISOString(), id)
  }
}

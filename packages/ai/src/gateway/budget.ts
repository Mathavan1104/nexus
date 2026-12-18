import { newId } from '@nexus/core/ids'
import { err, ok, type Result } from '@nexus/core/result'
import type { NexusDb, PrismaTx } from '@nexus/db'
import { degradeTier } from './routing.ts'
import { gatewayFailure, type GatewayFailure, type TaskTier } from './types.ts'

/**
 * The reservation protocol (CONTRACTS C7 — binding).
 *
 * ```
 * 1. BEGIN IMMEDIATE                         -- write lock, held for microseconds
 * 2. SELECT spentMicroUsd FROM model_budget WHERE day = ? AND feature = ?
 * 3. if spent + estimate > cap  ->  degrade (never hard-error a user action)
 * 4. INSERT INTO model_call (..., status='reserved', estMicroUsd = ?)
 * 5. UPDATE model_budget SET spentMicroUsd = spentMicroUsd + estimate
 * 6. COMMIT                                  -- lock released BEFORE the network call
 * 7. ... perform the model call ...
 * 8. UPDATE model_call SET status/cost; reconcile (actual − estimate) into model_budget
 * ```
 *
 * The rejected alternative was a `SELECT SUM(costMicroUsd)` cached five seconds
 * (doc 04 §2.5, since corrected). Two processes call the LLM — `web` and `engine` — and
 * both can read "under cap" inside the same five-second window and both spend. Its own
 * defence, "accurate enough across two processes without a lock", concedes the race. A
 * budget that is advisory under concurrency is not a budget.
 *
 * Steps 1–6 and step 8 each hold the SQLite write lock. Neither ever spans the network
 * call; that separation is the entire design and is asserted by the test suite.
 */

/** `model_call.status` (CONTRACTS C7). `reserved` was missing from doc 03's enum. */
export const MODEL_CALL_STATUSES = ['reserved', 'ok', 'error', 'timeout', 'over_budget'] as const
export type ModelCallStatus = (typeof MODEL_CALL_STATUSES)[number]

/** Reservations older than this are presumed crashed and refunded (C7). */
export const STALE_RESERVATION_MS = 10 * 60 * 1000

export interface CallTrace {
  readonly promptKey: string | null
  readonly promptVersion: number | null
  readonly correlationId: string | null
  readonly agentRunId: string | null
  readonly jobId: string | null
}

export interface TierPlan {
  readonly provider: string
  readonly model: string
  readonly estMicroUsd: number
}

export interface ReserveOptions {
  readonly workspaceId: string
  /** 'YYYY-MM-DD' in the workspace timezone. Stored, never derived — see the schema comment. */
  readonly day: string
  readonly feature: string
  readonly requestedTier: TaskTier
  readonly downgradable: boolean
  /** Applied when the budget row's own `capMicroUsd` is 0 ("inherit workspace default"). */
  readonly defaultCapMicroUsd: number
  /**
   * Resolve the concrete model and estimate for whichever tier survives the ladder.
   *
   * Synchronous by contract. This runs while the write lock is held, and anything that
   * can await in there — a config file read, a token-count HTTP call — would hold the
   * lock across I/O and serialise both processes behind it.
   */
  readonly plan: (tier: TaskTier) => TierPlan
  readonly trace: CallTrace
}

export interface Reservation {
  readonly modelCallId: string
  readonly tier: TaskTier
  readonly degradedFrom: TaskTier | null
  readonly provider: string
  readonly model: string
  readonly estMicroUsd: number
  readonly spentBeforeMicroUsd: number
  readonly capMicroUsd: number
}

/**
 * Take the write lock as the transaction's first act.
 *
 * Prisma opens SQLite transactions **deferred**. A deferred transaction that reads first
 * and writes second must upgrade its lock, and in WAL mode that upgrade fails with
 * `SQLITE_BUSY_SNAPSHOT` — which `busy_timeout` does *not* retry — whenever another
 * connection committed in between. Since we hold exactly the read (step 2) that decides
 * the write (step 5), that is the shape most prone to it.
 *
 * Making the first statement a write acquires the lock up front, which is what
 * `BEGIN IMMEDIATE` buys in C7 step 1. It doubles as the row upsert we need anyway. If a
 * future adapter starts issuing `BEGIN IMMEDIATE` itself this becomes redundant — but
 * it stays cheap, and the guarantee stops depending on adapter internals.
 */
async function acquireWriteLock(
  tx: PrismaTx,
  workspaceId: string,
  day: string,
  feature: string,
  capMicroUsd: number,
): Promise<void> {
  const now = Date.now()
  await tx.$executeRaw`
    INSERT INTO model_budget (id, workspaceId, day, feature, spentMicroUsd, capMicroUsd, reservedCount, updatedAt)
    VALUES (${newId()}, ${workspaceId}, ${day}, ${feature}, 0, ${capMicroUsd}, 0, ${now})
    ON CONFLICT (workspaceId, day, feature) DO UPDATE SET updatedAt = ${now}
  `
}

export async function reserve(
  db: NexusDb,
  options: ReserveOptions,
): Promise<Result<Reservation, GatewayFailure>> {
  const { workspaceId, day, feature } = options

  return db.withTransaction(async (tx) => {
    // C7 step 1.
    await acquireWriteLock(tx, workspaceId, day, feature, options.defaultCapMicroUsd)

    // C7 step 2 — now genuinely under the write lock.
    const budget = await tx.modelBudget.findUnique({
      where: { workspaceId_day_feature: { workspaceId, day, feature } },
    })
    if (budget === null) {
      // The upsert above guarantees the row. Reaching here means the schema's unique
      // constraint moved, which would silently disable the cap — refuse rather than spend.
      return err(
        gatewayFailure('BUDGET_EXCEEDED', 'model_budget row missing immediately after upsert', {
          workspaceId,
          day,
          feature,
        }),
      )
    }

    const cap = budget.capMicroUsd > 0 ? budget.capMicroUsd : options.defaultCapMicroUsd
    const spent = budget.spentMicroUsd

    // The ladder runs before the estimate, because a downgraded tier is a cheaper model
    // and therefore a smaller reservation. Estimating first would price the call at the
    // tier we are about to abandon.
    const tier = degradeTier(options.requestedTier, spent, cap, options.downgradable)
    const plan = options.plan(tier)
    const estMicroUsd = plan.estMicroUsd

    // C7 step 3.
    if (spent + estMicroUsd > cap) {
      // Recorded, not silent. `over_budget` exists in the status enum precisely so the
      // Inspector can show *why* a feature ran floor-only, instead of the user seeing a
      // degraded briefing with no explanation anywhere in the system.
      await tx.modelCall.create({
        data: {
          id: newId(),
          workspaceId,
          day,
          feature,
          tier,
          provider: plan.provider,
          model: plan.model,
          promptKey: options.trace.promptKey,
          promptVersion: options.trace.promptVersion,
          estMicroUsd,
          costMicroUsd: 0,
          status: 'over_budget',
          errorKind: 'budget_exceeded',
          correlationId: options.trace.correlationId,
          agentRunId: options.trace.agentRunId,
          jobId: options.trace.jobId,
        },
      })

      return err(
        gatewayFailure('BUDGET_EXCEEDED', `Daily cap reached for feature "${feature}"`, {
          feature,
          day,
          spentMicroUsd: spent,
          capMicroUsd: cap,
          estMicroUsd,
        }),
      )
    }

    // C7 step 4.
    const modelCallId = newId()
    await tx.modelCall.create({
      data: {
        id: modelCallId,
        workspaceId,
        day,
        feature,
        tier,
        provider: plan.provider,
        model: plan.model,
        promptKey: options.trace.promptKey,
        promptVersion: options.trace.promptVersion,
        estMicroUsd,
        costMicroUsd: 0,
        status: 'reserved',
        correlationId: options.trace.correlationId,
        agentRunId: options.trace.agentRunId,
        jobId: options.trace.jobId,
      },
    })

    // C7 step 5. `reservedCount` lets the janitor tell "spend that happened" from
    // "spend that is still promised" without scanning model_call.
    await tx.modelBudget.update({
      where: { workspaceId_day_feature: { workspaceId, day, feature } },
      data: {
        spentMicroUsd: { increment: estMicroUsd },
        reservedCount: { increment: 1 },
      },
    })

    return ok({
      modelCallId,
      tier,
      degradedFrom: tier === options.requestedTier ? null : options.requestedTier,
      provider: plan.provider,
      model: plan.model,
      estMicroUsd,
      spentBeforeMicroUsd: spent,
      capMicroUsd: cap,
    })
    // C7 step 6: COMMIT happens here, before any caller touches the network.
  })
}

export interface ReconcileOptions {
  readonly workspaceId: string
  readonly day: string
  readonly feature: string
  readonly modelCallId: string
  readonly estMicroUsd: number
  readonly status: Exclude<ModelCallStatus, 'reserved' | 'over_budget'>
  readonly costMicroUsd: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly latencyMs: number
  readonly errorKind: string | null
  readonly cacheHit: boolean
  /** Fat request/response bodies, split out so the trace table stays scan-fast. */
  readonly payload: { readonly requestJson: string; readonly responseJson: string } | null
}

/**
 * C7 step 8: close the reservation and settle the difference.
 *
 * Idempotent against the janitor. The `status: 'reserved'` guard on the claim is what
 * makes it so: if the sweep already declared this call dead and refunded its estimate,
 * the claim matches zero rows and we charge the *full* actual cost instead of the delta.
 * Without that guard a call that completed just after being swept would be refunded twice
 * and hand the day's budget free money.
 */
export async function reconcile(db: NexusDb, options: ReconcileOptions): Promise<void> {
  const { workspaceId, day, feature } = options

  await db.withTransaction(async (tx) => {
    // First statement is a write, for the same lock reason as `acquireWriteLock`.
    // `updateMany` (not `update`) because we need the matched count, not a throw.
    const claimed = await tx.modelCall.updateMany({
      where: { id: options.modelCallId, status: 'reserved' },
      data: {
        status: options.status,
        costMicroUsd: options.costMicroUsd,
        inputTokens: options.inputTokens,
        outputTokens: options.outputTokens,
        latencyMs: options.latencyMs,
        errorKind: options.errorKind,
        cacheHit: options.cacheHit,
      },
    })

    const stillReserved = claimed.count === 1

    if (!stillReserved) {
      // Swept. Leave the janitor's `timeout` status alone — it is the truthful record of
      // what the system believed — but record the real cost so the spend meter is honest.
      await tx.modelCall.updateMany({
        where: { id: options.modelCallId },
        data: {
          costMicroUsd: options.costMicroUsd,
          inputTokens: options.inputTokens,
          outputTokens: options.outputTokens,
          latencyMs: options.latencyMs,
        },
      })
    }

    const delta = stillReserved ? options.costMicroUsd - options.estMicroUsd : options.costMicroUsd
    const reservedDelta = stillReserved ? -1 : 0

    // MAX(0, …) in SQL rather than a read-modify-write in TypeScript: the clamp has to be
    // atomic with the increment, and reading the current value here would reintroduce
    // exactly the read-then-write upgrade the protocol is built to avoid.
    await tx.$executeRaw`
      UPDATE model_budget
         SET spentMicroUsd = MAX(0, spentMicroUsd + ${delta}),
             reservedCount = MAX(0, reservedCount + ${reservedDelta}),
             updatedAt     = ${Date.now()}
       WHERE workspaceId = ${workspaceId} AND day = ${day} AND feature = ${feature}
    `

    if (options.payload !== null) {
      await tx.modelCallPayload.create({
        data: {
          id: newId(),
          modelCallId: options.modelCallId,
          requestJson: options.payload.requestJson,
          responseJson: options.payload.responseJson,
        },
      })
    }
  })
}

export interface SweepResult {
  readonly sweptCount: number
  readonly refundedMicroUsd: number
}

/**
 * The janitor sweep (CONTRACTS C7).
 *
 * A crashed process leaves a `reserved` row whose estimate is already counted against the
 * cap. Without this, one crash silently burns the day's budget until midnight and every
 * AI feature degrades for reasons nobody can see.
 *
 * The candidate read runs *outside* any transaction and each refund gets its own short
 * transaction whose first statement is the conditional claim. That ordering matters: two
 * janitors (or a janitor racing a late-completing call) both see the candidate, but only
 * the one whose `status: 'reserved'` claim matches issues the refund.
 */
export async function sweepStaleReservations(
  db: NexusDb,
  options: { olderThanMs?: number; now?: () => number } = {},
): Promise<SweepResult> {
  const now = options.now ?? Date.now
  const cutoff = new Date(now() - (options.olderThanMs ?? STALE_RESERVATION_MS))

  const candidates = await db.prisma.modelCall.findMany({
    where: { status: 'reserved', createdAt: { lt: cutoff } },
    select: { id: true, workspaceId: true, day: true, feature: true, estMicroUsd: true },
  })

  let sweptCount = 0
  let refundedMicroUsd = 0

  for (const candidate of candidates) {
    // `null` = another sweeper (or the call itself, completing late) got there first.
    // Distinct from `0`, which is a legitimate refund for a free local-model call —
    // conflating the two would make the janitor's own counters lie.
    const refunded: number | null = await db.withTransaction(async (tx) => {
      const claimed = await tx.modelCall.updateMany({
        where: { id: candidate.id, status: 'reserved' },
        data: { status: 'timeout', errorKind: 'stale_reservation' },
      })
      if (claimed.count !== 1) return null

      await tx.$executeRaw`
        UPDATE model_budget
           SET spentMicroUsd = MAX(0, spentMicroUsd - ${candidate.estMicroUsd}),
               reservedCount = MAX(0, reservedCount - 1),
               updatedAt     = ${Date.now()}
         WHERE workspaceId = ${candidate.workspaceId}
           AND day = ${candidate.day}
           AND feature = ${candidate.feature}
      `
      return candidate.estMicroUsd
    })

    if (refunded !== null) {
      sweptCount += 1
      refundedMicroUsd += refunded
    }
  }

  return { sweptCount, refundedMicroUsd }
}

/** Today's spend across every feature, for the Inspector meter and `health()`. */
export async function spendToday(
  db: NexusDb,
  workspaceId: string,
  day: string,
): Promise<{ spentMicroUsd: number; capMicroUsd: number }> {
  const rows = await db.prisma.modelBudget.findMany({
    where: { workspaceId, day },
    select: { spentMicroUsd: true, capMicroUsd: true },
  })
  return rows.reduce(
    (acc, row) => ({
      spentMicroUsd: acc.spentMicroUsd + row.spentMicroUsd,
      capMicroUsd: acc.capMicroUsd + row.capMicroUsd,
    }),
    { spentMicroUsd: 0, capMicroUsd: 0 },
  )
}

/**
 * Lock-free read of the current spend for one feature.
 *
 * Advisory **by design**, and the only place in this file that is. The gateway uses it to
 * guess which tier a call will run at so it can build the cache key before paying for the
 * write lock. If the guess is wrong the cost is one missed cache hit; the authoritative
 * ladder still runs inside `reserve()`. Spending decisions never read this.
 */
export async function peekBudget(
  db: NexusDb,
  workspaceId: string,
  day: string,
  feature: string,
  defaultCapMicroUsd: number,
): Promise<{ spentMicroUsd: number; capMicroUsd: number }> {
  const row = await db.prisma.modelBudget.findUnique({
    where: { workspaceId_day_feature: { workspaceId, day, feature } },
    select: { spentMicroUsd: true, capMicroUsd: true },
  })
  if (row === null) return { spentMicroUsd: 0, capMicroUsd: defaultCapMicroUsd }
  return {
    spentMicroUsd: row.spentMicroUsd,
    capMicroUsd: row.capMicroUsd > 0 ? row.capMicroUsd : defaultCapMicroUsd,
  }
}

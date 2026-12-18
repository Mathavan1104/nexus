import { z } from 'zod'
import { protectedProcedure, publicProcedure, router } from '../trpc.ts'

/**
 * The Inspector (ADR-016) — NEXUS's internals as a product surface, not as plumbing.
 *
 * An AI OS whose core loop is invisible background reasoning has to be legible, or the
 * user is asked to trust recommendations they cannot audit. These procedures back the
 * "why did it do that?" surfaces: what ran, what it cost, what is stuck.
 */
export const inspectorRouter = router({
  /** Reachable while locked: the shell's SystemChip needs it to explain a dead engine. */
  systemInfo: publicProcedure.query(({ ctx }) => {
    const heartbeat = ctx.db.sqlite
      .prepare('SELECT pid, bootedAt, beatAt, version FROM engine_heartbeat WHERE id = 1')
      .get() as { pid: number; bootedAt: string; beatAt: string; version: string } | undefined

    const beatAt = heartbeat ? new Date(heartbeat.beatAt) : null
    const staleMs = beatAt ? Date.now() - beatAt.getTime() : null

    return {
      unlocked: ctx.unlocked,
      engine: {
        running: staleMs !== null && staleMs < 30_000,
        lastHeartbeatAt: beatAt,
        // 30 s is three missed 10 s beats — long enough to ride out a GC pause, short
        // enough that a user notices the chip before they notice a missing briefing.
        staleMs,
        pid: heartbeat?.pid ?? null,
        version: heartbeat?.version ?? null,
      },
    }
  }),

  jobs: protectedProcedure
    .input(
      z.object({
        status: z
          .enum(['pending', 'running', 'succeeded', 'failed', 'quarantined', 'cancelled'])
          .optional(),
        limit: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.prisma.job.findMany({
        where: {
          workspaceId: ctx.session.workspaceId,
          ...(input.status === undefined ? {} : { status: input.status }),
        },
        orderBy: { updatedAt: 'desc' },
        take: input.limit,
        select: {
          id: true, type: true, status: true, attempts: true, maxAttempts: true,
          runAt: true, lastError: true, updatedAt: true, correlationId: true,
        },
      })

      const counts = ctx.db.sqlite
        .prepare('SELECT status, COUNT(*) AS c FROM job WHERE workspaceId = ? GROUP BY status')
        .all(ctx.session.workspaceId) as { status: string; c: number }[]

      return { jobs: rows, counts: Object.fromEntries(counts.map((r) => [r.status, r.c])) }
    }),

  /** Attempt history for one job — the poison-queue detail view. */
  jobRuns: protectedProcedure.input(z.object({ jobId: z.string() })).query(({ ctx, input }) => {
    const runs = ctx.db.sqlite
      .prepare(
        `SELECT r.id, r.attempt, r.workerId, r.status, r.errorJson, r.startedAt, r.finishedAt, r.durationMs
           FROM job_run r JOIN job j ON j.id = r.jobId
          WHERE r.jobId = ? AND j.workspaceId = ?
          ORDER BY r.attempt`,
      )
      .all(input.jobId, ctx.session.workspaceId)
    return { runs }
  }),

  /** Outbox health. A growing backlog means the engine is down or a consumer is wedged. */
  outbox: protectedProcedure.query(({ ctx }) => {
    const lag = ctx.db.sqlite
      .prepare('SELECT COUNT(*) AS undispatched, MIN(seq) AS oldestSeq FROM event_store WHERE dispatchedAt IS NULL')
      .get() as { undispatched: number; oldestSeq: number | null }

    const recent = ctx.db.sqlite
      .prepare(
        `SELECT seq, type, occurredAt, dispatchedAt FROM event_store
          WHERE workspaceId = ? ORDER BY seq DESC LIMIT 25`,
      )
      .all(ctx.session.workspaceId)

    return { lag, recent }
  }),

  /** Model spend, in micro-USD (CONTRACTS C2 — cents would round every call to zero). */
  spend: protectedProcedure
    .input(z.object({ days: z.number().int().min(1).max(90).default(7) }))
    .query(({ ctx, input }) => {
      const byDay = ctx.db.sqlite
        .prepare(
          `SELECT day, SUM(costMicroUsd) AS spentMicroUsd, COUNT(*) AS calls
             FROM model_call
            WHERE workspaceId = ? AND status IN ('ok','error')
            GROUP BY day ORDER BY day DESC LIMIT ?`,
        )
        .all(ctx.session.workspaceId, input.days)

      const budgets = ctx.db.sqlite
        .prepare('SELECT day, feature, spentMicroUsd, capMicroUsd FROM model_budget WHERE workspaceId = ? ORDER BY day DESC LIMIT 50')
        .all(ctx.session.workspaceId)

      return { byDay, budgets }
    }),
})

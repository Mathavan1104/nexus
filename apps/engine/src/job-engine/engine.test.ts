import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { newId } from '@nexus/core'
import { createDb, enqueueJob, JobStore, type NexusDb } from '@nexus/db'
import { JobEngine } from './engine.ts'
import { JobHandlerRegistry } from './registry.ts'

/**
 * Job engine acceptance tests (roadmap M0, doc 02 §8).
 *
 * We own this queue instead of renting BullMQ, so the edge cases that a mature queue
 * would have handled for us are our responsibility to prove: exactly-once claim, crash
 * recovery, poison quarantine, cooperative timeouts, and idempotent enqueue. Each of
 * these fails silently in production if it is wrong, which is precisely why they are
 * tested rather than assumed.
 */

const DB_PATH = 'test-engine.db'
const WS = 'ws_engine'
let db: NexusDb

const dbPackage = resolve(import.meta.dirname, '../../../../packages/db')

beforeEach(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${DB_PATH}${suffix}`
    if (existsSync(f)) rmSync(f)
  }
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: dbPackage,
    env: { ...process.env, NEXUS_DB_PATH: resolve(DB_PATH) },
    stdio: 'pipe',
  })
  db = createDb({ filename: DB_PATH })
})

afterEach(async () => {
  await db.close()
})

const enqueue = (type: string, payload: unknown, opts: Record<string, unknown> = {}) =>
  db.withTransaction((tx) => enqueueJob(tx, type, payload, { workspaceId: WS, ...opts }))

const jobRow = (id: string) =>
  db.sqlite.prepare('SELECT * FROM job WHERE id = ?').get(id) as {
    status: string
    attempts: number
    lastError: string | null
    runAt: string
  }

// ---------------------------------------------------------------------------
describe('atomic claim', () => {
  it('hands one job to exactly one worker', async () => {
    const { id } = await enqueue('t', {})
    const store = new JobStore(db)

    const first = store.claim('worker-a', [])
    const second = store.claim('worker-b', [])

    expect(first?.id).toBe(id)
    // A single UPDATE...RETURNING under SQLite's writer lock makes double-claim
    // impossible by construction, not by convention — this holds even if a second engine
    // process is started by accident.
    expect(second).toBeNull()
  })

  it('respects priority, then run order', async () => {
    await enqueue('t', { n: 1 }, { priority: 10 })
    const high = await enqueue('t', { n: 2 }, { priority: 90 })
    await enqueue('t', { n: 3 }, { priority: 50 })

    const store = new JobStore(db)
    expect(store.claim('w', [])?.id).toBe(high.id)
  })

  it('does not claim jobs scheduled for the future', async () => {
    const store = new JobStore(db)
    // Must be awaited: a floating enqueue would let this assertion pass because the row
    // did not exist yet, rather than because runAt was respected — and the stray
    // transaction would then land after the test closed the connection.
    const { id } = await enqueue('t', {}, { runAt: new Date(Date.now() + 60_000) })
    expect(db.sqlite.prepare('SELECT COUNT(*) c FROM job').get()).toEqual({ c: 1 })

    expect(store.claim('w', [])).toBeNull()

    // Prove the same row IS claimable once its runAt arrives.
    db.sqlite.prepare('UPDATE job SET runAt = ? WHERE id = ?').run(new Date().toISOString(), id)
    expect(store.claim('w', [])?.id).toBe(id)
  })

  it('skips types whose concurrency is saturated', async () => {
    await enqueue('busy', {})
    const store = new JobStore(db)
    expect(store.claim('w', ['busy'])).toBeNull()
    expect(store.claim('w', [])?.type).toBe('busy')
  })
})

// ---------------------------------------------------------------------------
describe('execution outcomes', () => {
  const registry = () =>
    new JobHandlerRegistry()
      .register({
        type: 'ok',
        schema: z.object({ v: z.number() }),
        handle: async (p) => ({ doubled: p.v * 2 }),
      })
      .register({
        type: 'always-fails',
        schema: z.object({}),
        handle: async () => {
          throw new Error('boom')
        },
      })
      .register({
        type: 'flaky',
        schema: z.object({ failFor: z.number() }),
        handle: async (p, ctx) => {
          if (ctx.attempt <= p.failFor) throw new Error(`fail ${ctx.attempt}`)
          return { ok: true }
        },
      })
      .register({
        type: 'slow',
        schema: z.object({}),
        timeoutMs: 50,
        handle: async (_p, ctx) =>
          new Promise((resolvePromise, reject) => {
            const timer = setTimeout(() => resolvePromise({ finished: true }), 5_000)
            ctx.signal.addEventListener('abort', () => {
              clearTimeout(timer)
              reject(new Error('aborted'))
            })
          }),
      })

  it('runs a handler and records the result', async () => {
    const { id } = await enqueue('ok', { v: 21 })
    await new JobEngine({ db, registry: registry() }).runUntilIdle()

    const row = db.sqlite.prepare('SELECT status, resultJson FROM job WHERE id = ?').get(id) as {
      status: string
      resultJson: string
    }
    expect(row.status).toBe('succeeded')
    expect(JSON.parse(row.resultJson)).toEqual({ doubled: 42 })
  })

  it('retries with a future runAt, then quarantines at maxAttempts', async () => {
    const { id } = await enqueue('always-fails', {}, { maxAttempts: 3 })
    const engine = new JobEngine({ db, registry: registry() })

    await engine.runUntilIdle()
    let row = jobRow(id)
    expect(row.status).toBe('pending')
    expect(row.attempts).toBe(1)
    // Backoff pushes the retry into the future, so a failing job cannot spin the pool.
    expect(new Date(row.runAt).getTime()).toBeGreaterThan(Date.now())

    for (let i = 0; i < 3; i++) {
      db.sqlite.prepare(`UPDATE job SET runAt = ? WHERE status = 'pending'`).run(new Date().toISOString())
      await engine.runUntilIdle()
    }

    row = jobRow(id)
    expect(row.status).toBe('quarantined')
    expect(row.attempts).toBe(3)
  })

  it('recovers when a transient failure clears', async () => {
    const { id } = await enqueue('flaky', { failFor: 2 }, { maxAttempts: 5 })
    const engine = new JobEngine({ db, registry: registry() })

    for (let i = 0; i < 4; i++) {
      db.sqlite.prepare(`UPDATE job SET runAt = ? WHERE status = 'pending'`).run(new Date().toISOString())
      await engine.runUntilIdle()
    }
    expect(jobRow(id).status).toBe('succeeded')
  })

  it('quarantines an invalid payload immediately, without burning retries', async () => {
    const { id } = await enqueue('ok', { v: 'not a number' }, { maxAttempts: 5 })
    await new JobEngine({ db, registry: registry() }).runUntilIdle()

    const row = jobRow(id)
    // A schema error is deterministic: five exponential retries would teach us nothing
    // and delay the operator seeing it by an hour.
    expect(row.status).toBe('quarantined')
    expect(row.attempts).toBe(1)
    expect(row.lastError).toMatch(/failed validation/)
  })

  it('quarantines an unregistered type immediately', async () => {
    const { id } = await enqueue('nobody-handles-this', {}, { maxAttempts: 5 })
    await new JobEngine({ db, registry: registry() }).runUntilIdle()

    const row = jobRow(id)
    expect(row.status).toBe('quarantined')
    expect(row.attempts).toBe(1)
    expect(row.lastError).toMatch(/no handler registered/)
  })

  it('times out a slow handler and fires its abort signal', async () => {
    const { id } = await enqueue('slow', {}, { maxAttempts: 1 })
    const engine = new JobEngine({ db, registry: registry() })
    await engine.runUntilIdle()

    expect(jobRow(id).status).toBe('quarantined')
    expect(jobRow(id).lastError).toMatch(/timed out/)
    expect(engine.stats.timedOut).toBe(1)
  })

  it('absorbs a handler that rejects after its timeout abandoned it', async () => {
    // A well-behaved handler honours its AbortSignal by rejecting — but by then the race
    // has settled and nothing awaits it. Without a rejection handler attached up front
    // that becomes an unhandled rejection, which Node treats as fatal: one slow job would
    // take the engine down and every other job with it.
    const warnings: string[] = []
    const engine = new JobEngine({
      db,
      registry: registry(),
      log: (level, msg) => {
        if (level === 'warn') warnings.push(msg)
      },
    })

    const { id } = await enqueue('slow', {}, { maxAttempts: 1 })
    await engine.runUntilIdle()

    // Give the abandoned handler time to reject after the race resolved.
    await new Promise((r) => setTimeout(r, 100))

    expect(jobRow(id).status).toBe('quarantined')
    expect(warnings.some((w) => /abandoned by its timeout/.test(w))).toBe(true)
  })

  it('writes one job_run row per attempt for the Inspector', async () => {
    const { id } = await enqueue('always-fails', {}, { maxAttempts: 2 })
    const engine = new JobEngine({ db, registry: registry() })
    for (let i = 0; i < 2; i++) {
      db.sqlite.prepare(`UPDATE job SET runAt = ? WHERE status = 'pending'`).run(new Date().toISOString())
      await engine.runUntilIdle()
    }

    const runs = db.sqlite
      .prepare('SELECT attempt, status FROM job_run WHERE jobId = ? ORDER BY attempt')
      .all(id) as { attempt: number; status: string }[]
    expect(runs.map((r) => r.attempt)).toEqual([1, 2])
    expect(runs.every((r) => r.status === 'failed')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
describe('crash recovery', () => {
  it('requeues jobs left running by a crashed engine', async () => {
    const { id } = await enqueue('t', {})
    const store = new JobStore(db)
    store.claim('worker-that-died', [])
    expect(jobRow(id).status).toBe('running')

    // Simulate a restart.
    const recovered = store.recoverOrphans()
    expect(recovered).toBe(1)
    expect(jobRow(id).status).toBe('pending')
    // attempts was already incremented at claim, so a job that crashes the process
    // repeatedly converges to quarantine rather than looping forever.
    expect(jobRow(id).attempts).toBe(1)
  })

  it('requeues a job whose worker stopped heart-beating', async () => {
    const { id } = await enqueue('t', {})
    const store = new JobStore(db)
    store.claim('wedged-worker', [])

    // Backdate the heartbeat past the staleness threshold.
    db.sqlite
      .prepare('UPDATE job SET heartbeatAt = ? WHERE id = ?')
      .run(new Date(Date.now() - 120_000).toISOString(), id)

    expect(store.sweepStale(90_000)).toBe(1)
    expect(jobRow(id).status).toBe('pending')
    expect(jobRow(id).lastError).toMatch(/heartbeat went stale/)
  })

  it('leaves a healthy running job alone', async () => {
    const { id } = await enqueue('t', {})
    const store = new JobStore(db)
    store.claim('healthy-worker', [])
    store.heartbeat(id)

    expect(store.sweepStale(90_000)).toBe(0)
    expect(jobRow(id).status).toBe('running')
  })
})

// ---------------------------------------------------------------------------
describe('idempotent enqueue', () => {
  it('collapses repeated enqueues that share a key', async () => {
    const a = await enqueue('t', { v: 1 }, { idempotencyKey: 'import:batch-7' })
    const b = await enqueue('t', { v: 2 }, { idempotencyKey: 'import:batch-7' })

    expect(a.created).toBe(true)
    expect(b.created).toBe(false)
    expect(b.id).toBe(a.id)
    expect(db.sqlite.prepare('SELECT COUNT(*) c FROM job').get()).toEqual({ c: 1 })
  })

  it('keeps distinct keys separate', async () => {
    await enqueue('t', {}, { idempotencyKey: 'a' })
    await enqueue('t', {}, { idempotencyKey: 'b' })
    expect(db.sqlite.prepare('SELECT COUNT(*) c FROM job').get()).toEqual({ c: 2 })
  })
})

// ---------------------------------------------------------------------------
describe('scheduler', () => {
  const addSchedule = (name: string, cron: string, nextRunAt: Date, catchUp = 'latest') => {
    db.sqlite
      .prepare(
        `INSERT INTO scheduled_job (id, workspaceId, name, cronExpr, jobType, payloadJson,
                                    timezone, enabled, catchUp, nextRunAt, createdAt, updatedAt)
         VALUES (?,?,?,?,'briefing','{"kind":"morning"}','UTC',1,?,?,?,?)`,
      )
      .run(newId(), WS, name, cron, catchUp, nextRunAt.toISOString(),
        new Date().toISOString(), new Date().toISOString())
  }

  const engine = () =>
    new JobEngine({
      db,
      registry: new JobHandlerRegistry().register({
        type: 'briefing',
        schema: z.object({ kind: z.string() }),
        handle: async () => ({ ok: true }),
      }),
    })

  it('enqueues a due schedule and advances its next firing', async () => {
    addSchedule('briefing.morning', '30 6 * * *', new Date(Date.now() - 1000))
    const enqueued = await engine().tickScheduler()

    expect(enqueued).toBe(1)
    const next = db.sqlite.prepare('SELECT nextRunAt FROM scheduled_job').get() as { nextRunAt: string }
    expect(new Date(next.nextRunAt).getTime()).toBeGreaterThan(Date.now())
    expect(new Date(next.nextRunAt).getUTCHours()).toBe(6)
    expect(new Date(next.nextRunAt).getUTCMinutes()).toBe(30)
  })

  it('cannot double-enqueue the same firing, even if the tick runs twice', async () => {
    const fireAt = new Date(Date.now() - 1000)
    addSchedule('briefing.morning', '30 6 * * *', fireAt)

    const e = engine()
    await e.tickScheduler()
    // Reset the schedule as though a second engine raced the first.
    db.sqlite.prepare('UPDATE scheduled_job SET nextRunAt = ?').run(fireAt.toISOString())
    await e.tickScheduler()

    // The idempotency key `${name}@${nextRunAt}` makes the second enqueue a structural
    // no-op — you get one morning briefing, not two.
    expect(db.sqlite.prepare('SELECT COUNT(*) c FROM job').get()).toEqual({ c: 1 })
  })

  it("skips the missed window entirely when catchUp is 'skip'", async () => {
    addSchedule('backup.nightly', '0 3 * * *', new Date(Date.now() - 1000), 'skip')
    const enqueued = await engine().tickScheduler()

    expect(enqueued).toBe(0)
    // ...but still advances, so it fires at the next natural occurrence.
    const next = db.sqlite.prepare('SELECT nextRunAt FROM scheduled_job').get() as { nextRunAt: string }
    expect(new Date(next.nextRunAt).getTime()).toBeGreaterThan(Date.now())
  })

  it('leaves schedules that are not yet due', async () => {
    addSchedule('briefing.morning', '30 6 * * *', new Date(Date.now() + 3_600_000))
    expect(await engine().tickScheduler()).toBe(0)
  })
})

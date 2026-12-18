import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { newId } from '@nexus/core'
import { appendEvent, createDb, createNodeBacked, enqueueJob, type NexusDb } from '@nexus/db'
import { JobEngine } from './job-engine/engine.ts'
import { JobHandlerRegistry } from './job-engine/registry.ts'
import { OutboxDispatcher, type ConsumerSpec } from './outbox/dispatcher.ts'
import { startHeartbeat } from './heartbeat.ts'
import { indexNode } from './enrichment/chunker.ts'

/**
 * The NEXUS engine process (ADR-002).
 *
 * Commands:
 *   start   — run the engine: worker pool, janitor, scheduler. Ctrl-C to stop.
 *   demo    — seed a workspace and exercise the whole foundation, printing what happens.
 *   status  — print what is in the database and exit.
 */

const DB_PATH = process.env['NEXUS_DB_PATH'] ?? './data/nexus.db'
const WS = 'ws_personal'

const c = {
  dim: (s: string) => `[2m${s}[0m`,
  bold: (s: string) => `[1m${s}[0m`,
  green: (s: string) => `[32m${s}[0m`,
  yellow: (s: string) => `[33m${s}[0m`,
  cyan: (s: string) => `[36m${s}[0m`,
  red: (s: string) => `[31m${s}[0m`,
}

function ensureMigrated(): void {
  mkdirSync(dirname(resolve(DB_PATH)), { recursive: true })
  const dbPackage = resolve(import.meta.dirname, '../../../packages/db')
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: dbPackage,
    env: { ...process.env, NEXUS_DB_PATH: resolve(DB_PATH) },
    stdio: 'pipe',
  })
}

/** Handlers registered by the kernel itself. Modules add their own at boot (doc 02 §9). */
function buildRegistry(db: NexusDb): JobHandlerRegistry {
  return new JobHandlerRegistry()
    .register({
      type: 'demo.echo',
      schema: z.object({ message: z.string() }),
      handle: async (payload, ctx) => {
        ctx.log(`echo: ${payload.message}`)
        return { echoed: payload.message }
      },
    })
    .register({
      type: 'demo.flaky',
      schema: z.object({ failTimes: z.number().int() }),
      handle: async (payload, ctx) => {
        // Fails the first N attempts, then succeeds — exercises backoff and recovery.
        if (ctx.attempt <= payload.failTimes) {
          throw new Error(`transient failure on attempt ${ctx.attempt}`)
        }
        return { recoveredOnAttempt: ctx.attempt }
      },
    })
    .register({
      type: 'demo.poison',
      schema: z.object({ never: z.string() }),
      handle: async () => {
        throw new Error('this job always fails')
      },
    })
    .register({
      type: 'briefing.morning',
      schema: z.object({ kind: z.string() }),
      handle: async (_payload, ctx) => {
        ctx.log('morning briefing would be assembled here (M1)')
        return { assembled: false, reason: 'briefing pipeline lands in M1' }
      },
    })
    // Outbox consumers. Each receives the event payload directly rather than a pointer
    // it must re-read, and is idempotent by construction via the `<consumer>:<seq>` key.
    .register({
      type: 'enrich.node',
      schema: OUTBOX_JOB,
      // Enrichment is the tier that will call the model gateway, so it is capped at one
      // concurrent run: a burst of captures must not starve the interactive path.
      concurrency: 1,
      handle: async (payload, ctx) => {
        const parsed = z.object({ nodeId: z.string() }).safeParse(payload.payload)
        if (!parsed.success) return { indexed: false, reason: 'event carried no nodeId' }

        // Stage 1 of the pipeline: chunk and lexically index. Model-free by design
        // (ADR-019) — this is what makes a captured note findable a second later, with
        // no network and no cost. Summaries, embeddings, and scores layer on in M2/M3.
        const result = indexNode(db, parsed.data.nodeId)
        ctx.log(
          result.unchanged
            ? `content unchanged, index left alone (${parsed.data.nodeId})`
            : `indexed ${result.chunksWritten} chunk(s) for ${parsed.data.nodeId}`,
        )
        return { indexed: !result.unchanged, chunks: result.chunksWritten }
      },
    })
    .register({
      type: 'score.recompute',
      schema: OUTBOX_JOB,
      handle: async (_payload, ctx) => {
        ctx.log('score recompute queued (insight engine lands in M3)')
        return { scored: false, reason: 'insight engine lands in M3' }
      },
    })
}

/** Payload shape the outbox dispatcher enqueues for every consumer job. */
const OUTBOX_JOB = z.object({
  eventId: z.string(),
  eventSeq: z.number().int(),
  eventType: z.string(),
  payload: z.unknown(),
})

/**
 * Which consumers care about which events (ADR-006). This registry is the seam that lets
 * a new bounded context subscribe to existing events without the kernel knowing about it.
 */
const CONSUMERS: ConsumerSpec[] = [
  { name: 'enrichment', events: ['capture.item.created@1'], jobType: 'enrich.node' },
  {
    name: 'scoring',
    events: ['capture.item.created@1', 'execution.task.completed@1'],
    jobType: 'score.recompute',
  },
]

async function seed(db: NexusDb): Promise<void> {
  const existing = await db.prisma.workspace.findUnique({ where: { id: WS } })
  if (existing) return

  await db.withTransaction(async (tx) => {
    await tx.user.create({
      data: { id: newId(), displayName: 'Founder', updatedAt: new Date() },
    })
    await tx.workspace.create({
      data: { id: WS, name: 'Personal', kind: 'personal', updatedAt: new Date() },
    })
  })
}

async function demo(db: NexusDb): Promise<void> {
  const registry = buildRegistry(db)
  const engine = new JobEngine({
    db,
    registry,
    log: (level, msg, detail) => {
      const tag = level === 'error' ? c.red('✗') : level === 'warn' ? c.yellow('!') : c.dim('·')
      console.log(`      ${tag} ${c.dim(msg)}${detail?.['retryAt'] ? c.dim(` → retry at ${detail['retryAt']}`) : ''}`)
    },
  })

  console.log(c.bold('\n  NEXUS — foundation demo\n'))
  console.log(`  ${c.dim('database')}  ${resolve(DB_PATH)}\n`)

  // ---- 1. capture -------------------------------------------------------------------
  console.log(c.bold('  1. Capture') + c.dim('  — every entity is also a graph node'))
  const notes = [
    ['Runway is 7.8 months', 'Cash is 94k, burn is ~12k/mo. Runway forecast looks tight this quarter.'],
    ['Pricing experiment', 'Try a 3-tier pricing page. Hypothesis: mid tier anchors the top tier.'],
    ['Deep work rhythm', 'Best focus is 9-11am. Protect it; move calls to the afternoon.'],
  ] as const

  const captured: { id: string; title: string; body: string }[] = []
  for (const [title, body] of notes) {
    const created = await db.withTransaction(async (tx) => {
      const note = await createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body } }),
      )
      // The outbox event commits in the SAME transaction as the note (ADR-006).
      await appendEvent(
        tx,
        { workspaceId: WS },
        { type: 'capture.item.created@1', payload: { nodeId: note.id }, actorType: 'user' },
      )
      return note
    })
    captured.push({ id: created.id, title, body })
    console.log(`      ${c.green('+')} ${title} ${c.dim(created.id)}`)
  }

  const [runway, pricing, rhythm] = captured
  if (!runway || !pricing || !rhythm) throw new Error('seed capture failed')

  // ---- 2. connect -------------------------------------------------------------------
  console.log(c.bold('\n  2. Connect') + c.dim('  — nothing exists in isolation'))
  await db.withTransaction(async (tx) => {
    await tx.edge.create({
      data: {
        id: newId(), workspaceId: WS, sourceId: pricing.id, targetId: runway.id,
        kind: 'supports', origin: 'user', weight: 0.8,
      },
    })
    await tx.edge.create({
      data: {
        id: newId(), workspaceId: WS, sourceId: rhythm.id, targetId: pricing.id,
        kind: 'references', origin: 'system', weight: 0.5, status: 'proposed',
      },
    })
  })
  console.log(`      ${c.green('+')} pricing experiment ${c.dim('--supports-->')} runway`)
  console.log(`      ${c.green('+')} deep work rhythm ${c.dim('--references-->')} pricing ${c.yellow('(proposed)')}`)

  // ---- 3. index ---------------------------------------------------------------------
  console.log(c.bold('\n  3. Index') + c.dim('  — chunk-grain FTS5, so citations point at a span'))
  const insertChunk = db.sqlite.prepare(
    `INSERT INTO chunk (id, nodeId, seq, text, tokenCount, contentHash)
     VALUES (?,?,?,?,?,?) ON CONFLICT(nodeId, seq) DO NOTHING`,
  )
  for (const [i, item] of captured.entries()) {
    // The contextual chunk header (doc 03 §4.1): prefixing the title makes an isolated
    // paragraph meaningful to both BM25 and, later, the embedding model.
    insertChunk.run(
      newId(), item.id, 0, `${item.title}\n\n${item.body}`,
      item.body.split(/\s+/).length, `h${i}`,
    )
  }
  console.log(`      ${c.green('+')} ${captured.length} chunks indexed`)

  // ---- 4. search --------------------------------------------------------------------
  console.log(c.bold('\n  4. Search') + c.dim('  — BM25, no model call, works offline'))
  for (const q of ['runway', 'pricing OR tier']) {
    const hits = db.sqlite
      .prepare(
        `SELECT n.title, bm25(chunk_fts) AS rank
           FROM chunk_fts JOIN chunk ch ON ch.rowid = chunk_fts.rowid
           JOIN node n ON n.id = ch.nodeId
          WHERE chunk_fts MATCH ? AND n.deletedAt IS NULL
          ORDER BY rank LIMIT 3`,
      )
      .all(q) as { title: string; rank: number }[]
    console.log(`      ${c.cyan(`"${q}"`)} → ${hits.map((h) => h.title).join(', ') || c.dim('(no hits)')}`)
  }

  // ---- 5. traverse ------------------------------------------------------------------
  console.log(c.bold('\n  5. Traverse') + c.dim('  — spreading activation, weighted by edge kind'))
  const activated = db.sqlite
    .prepare(
      `WITH RECURSIVE act(nodeId, energy, hop) AS (
         SELECT ?, 1.0, 0
         UNION
         SELECT e.targetId, act.energy * w.factor * 0.5, act.hop + 1
           FROM act
           JOIN edge_bidir e ON e.sourceId = act.nodeId AND e.status = 'confirmed'
           JOIN edge_kind_weight w ON w.kind = e.kind
          WHERE act.hop < 2 AND act.energy * w.factor * 0.5 >= 0.05
       )
       SELECT n.title, MAX(act.energy) AS energy, MIN(act.hop) AS hop
         FROM act JOIN node n ON n.id = act.nodeId
        GROUP BY n.id ORDER BY energy DESC`,
    )
    .all(runway.id) as { title: string; energy: number; hop: number }[]
  for (const a of activated) {
    console.log(`      ${a.hop === 0 ? c.cyan('◉') : c.dim('◌')} ${a.title} ${c.dim(`energy=${a.energy.toFixed(2)} hop=${a.hop}`)}`)
  }

  // ---- 6. jobs ----------------------------------------------------------------------
  console.log(c.bold('\n  6. Job engine') + c.dim('  — atomic claim, retries with jitter, quarantine'))
  await db.withTransaction(async (tx) => {
    await enqueueJob(tx, 'demo.echo', { message: 'hello from the queue' }, { workspaceId: WS, priority: 80 })
    await enqueueJob(tx, 'demo.flaky', { failTimes: 2 }, { workspaceId: WS, maxAttempts: 5 })
    await enqueueJob(tx, 'demo.poison', { never: 'x' }, { workspaceId: WS, maxAttempts: 2 })
    // Idempotency: this second enqueue is a structural no-op.
    await enqueueJob(tx, 'demo.echo', { message: 'dupe' }, { workspaceId: WS, idempotencyKey: 'k1' })
    await enqueueJob(tx, 'demo.echo', { message: 'dupe' }, { workspaceId: WS, idempotencyKey: 'k1' })
  })

  // Drain repeatedly so backoff-scheduled retries come due (their runAt is in the future,
  // so we fast-forward by clearing the delay rather than sleeping for real).
  await engine.runUntilIdle()
  for (let round = 0; round < 4; round++) {
    db.sqlite.prepare(`UPDATE job SET runAt = ? WHERE status = 'pending'`).run(new Date().toISOString())
    await engine.runUntilIdle()
  }

  const counts = engine.store.counts()
  console.log(
    `      ${c.green('succeeded')} ${counts['succeeded'] ?? 0}   ` +
      `${c.yellow('quarantined')} ${counts['quarantined'] ?? 0}   ` +
      `${c.dim('pending')} ${counts['pending'] ?? 0}`,
  )
  const attempts = db.sqlite
    .prepare(`SELECT j.type, COUNT(r.id) AS runs FROM job j LEFT JOIN job_run r ON r.jobId = j.id GROUP BY j.type ORDER BY j.type`)
    .all() as { type: string; runs: number }[]
  for (const a of attempts) console.log(`      ${c.dim('·')} ${a.type.padEnd(18)} ${a.runs} attempt(s) recorded`)

  // ---- 7. scheduler -----------------------------------------------------------------
  console.log(c.bold('\n  7. Scheduler') + c.dim('  — first-party cron, catch-up aware'))
  const existingSchedule = db.sqlite.prepare(`SELECT id FROM scheduled_job WHERE name = ?`).get('briefing.morning')
  if (!existingSchedule) {
    db.sqlite
      .prepare(
        `INSERT INTO scheduled_job (id, workspaceId, name, cronExpr, jobType, payloadJson, timezone, enabled, catchUp, nextRunAt, createdAt, updatedAt)
         VALUES (?,?,?,?,?,?,'UTC',1,'latest',?,?,?)`,
      )
      .run(newId(), WS, 'briefing.morning', '30 6 * * *', 'briefing.morning', '{"kind":"morning"}',
        new Date(Date.now() - 60_000).toISOString(), new Date().toISOString(), new Date().toISOString())
  }
  const enqueued = await engine.tickScheduler()
  await engine.runUntilIdle()
  const sched = db.sqlite.prepare(`SELECT name, nextRunAt FROM scheduled_job`).all() as { name: string; nextRunAt: string }[]
  console.log(`      ${c.green('+')} ${enqueued} job(s) enqueued from schedule`)
  for (const s of sched) console.log(`      ${c.dim('·')} ${s.name} → next fires ${c.cyan(s.nextRunAt)}`)

  // ---- 8. outbox --------------------------------------------------------------------
  console.log(c.bold('\n  8. Outbox') + c.dim('  — events fan out to consumers, exactly once'))
  const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })
  console.log(`      ${c.dim('backlog before')}  ${dispatcher.lag().undispatched} undispatched`)

  await dispatcher.drain()
  await engine.runUntilIdle()

  console.log(
    `      ${c.green('→')} ${dispatcher.stats.dispatched} event(s) dispatched, ` +
      `${dispatcher.stats.jobsEnqueued} consumer job(s) enqueued`,
  )

  // Re-delivery is safe: the `<consumer>:<seq>` idempotency key makes a duplicate a
  // structural no-op, which is what makes at-least-once delivery tolerable.
  const before = db.sqlite.prepare('SELECT COUNT(*) c FROM job').get() as { c: number }
  dispatcher.replay(1, 3)
  await dispatcher.drain()
  const after = db.sqlite.prepare('SELECT COUNT(*) c FROM job').get() as { c: number }
  console.log(`      ${c.dim('replayed events 1-3 →')} jobs ${before.c} → ${after.c} ${c.dim('(no duplicates)')}`)

  const events = db.sqlite
    .prepare(`SELECT seq, type, dispatchedAt FROM event_store ORDER BY seq LIMIT 5`)
    .all() as { seq: number; type: string; dispatchedAt: string | null }[]
  for (const e of events) {
    console.log(
      `      ${c.dim(`#${e.seq}`)} ${e.type} ${e.dispatchedAt ? c.green('dispatched') : c.yellow('undispatched')}`,
    )
  }

  await printStatus(db)
  console.log(
    c.dim('\n  Built but not yet wired into a pipeline: ModelGateway, FSM machines, event catalog.'),
  )
  console.log(c.dim('  Not built yet: web UI, enrichment, agents (see docs/08-roadmap.md).\n'))
}

async function printStatus(db: NexusDb): Promise<void> {
  const tables = db.sqlite
    .prepare(
      `SELECT COUNT(*) AS c FROM sqlite_master
        WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'`,
    )
    .get() as { c: number }
  const nodes = await db.prisma.node.count()
  const edges = await db.prisma.edge.count()
  const events = await db.prisma.eventStore.count()
  const jobs = await db.prisma.job.count()
  const walMode = db.sqlite.pragma('journal_mode', { simple: true })

  console.log(c.bold('\n  Status'))
  console.log(`      ${c.dim('tables/views')}  ${tables.c}`)
  console.log(`      ${c.dim('nodes')}         ${nodes}`)
  console.log(`      ${c.dim('edges')}         ${edges}`)
  console.log(`      ${c.dim('events')}        ${events}`)
  console.log(`      ${c.dim('jobs')}          ${jobs}`)
  console.log(`      ${c.dim('journal mode')}  ${walMode}`)
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'start'

  if (!existsSync(resolve(DB_PATH))) {
    console.log(c.dim(`  creating database at ${resolve(DB_PATH)} …`))
  }
  ensureMigrated()

  const db = createDb({ filename: resolve(DB_PATH) })
  await seed(db)

  try {
    if (command === 'demo') {
      await demo(db)
      return
    }
    if (command === 'status') {
      await printStatus(db)
      console.log('')
      return
    }
    if (command === 'start') {
      // Last line of defence for a process meant to run for weeks. The engine already
      // guards the known case (a handler rejecting after its timeout), but a third-party
      // handler can still leak one — and Node's default is to terminate. Logging loudly
      // and staying up is the right trade for a background process the user is relying
      // on: a silently dead engine means no briefing tomorrow morning.
      process.on('unhandledRejection', (reason) => {
        console.error(`  [error] unhandled rejection (engine kept running): ${String(reason)}`)
        if (reason instanceof Error && reason.stack) console.error(reason.stack)
      })

      const log = (level: string, msg: string) => console.log(`  [${level}] ${msg}`)
      const engine = new JobEngine({ db, registry: buildRegistry(db), log })
      const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS, log })

      // Announce liveness before doing any work: `web` has no other way to know this
      // process exists, and until the first beat lands the UI correctly says "down".
      const heartbeat = startHeartbeat(db)

      await engine.start()
      await dispatcher.start()

      const lag = dispatcher.lag()
      if (lag.undispatched > 0) {
        console.log(`  [info] outbox backlog: ${lag.undispatched} event(s) from seq ${lag.oldestSeq}`)
      }
      console.log(c.dim('  engine running — Ctrl-C to stop'))

      await new Promise<void>((resolvePromise) => {
        const shutdown = () => {
          console.log(c.dim('\n  stopping…'))
          heartbeat.stop()
          // Stop the dispatcher first: it enqueues work the engine consumes, so draining
          // in this order avoids leaving jobs claimed by a worker that is going away.
          void dispatcher
            .stop()
            .then(() => engine.stop())
            .then(resolvePromise)
        }
        process.on('SIGINT', shutdown)
        process.on('SIGTERM', shutdown)
      })
      return
    }
    console.error(`Unknown command "${command}". Use: start | demo | status`)
    process.exitCode = 1
  } finally {
    if (command !== 'start') await db.close()
  }
}

await main()

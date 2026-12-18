import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { appendEvent, createDb, type NexusDb } from '@nexus/db'
import { OutboxDispatcher, type ConsumerSpec } from './dispatcher.ts'

/**
 * Outbox dispatcher tests (ADR-006, roadmap M0 item 10).
 *
 * The properties under test are the ones that fail silently in production: dropped
 * events on a crash, duplicated side effects on re-delivery, and out-of-order handling.
 * None of them surface in normal operation — they surface at 3 a.m. after a power cut.
 */

const DB_PATH = 'test-outbox.db'
const WS = 'ws_outbox'
let db: NexusDb

const dbPackage = resolve(import.meta.dirname, '../../../../packages/db')

const CONSUMERS: ConsumerSpec[] = [
  { name: 'enrichment', events: ['capture.item.created@1'], jobType: 'enrich.node' },
  { name: 'scoring', events: ['capture.item.created@1', 'execution.task.completed@1'], jobType: 'score.recompute' },
]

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

const emit = (type: string, payload: unknown = {}) =>
  db.withTransaction((tx) => appendEvent(tx, { workspaceId: WS }, { type, payload, actorType: 'user' }))

const jobs = () =>
  db.sqlite
    .prepare('SELECT type, idempotencyKey, payloadJson FROM job ORDER BY idempotencyKey')
    .all() as { type: string; idempotencyKey: string; payloadJson: string }[]

describe('fan-out', () => {
  it('enqueues one job per interested consumer', async () => {
    await emit('capture.item.created@1', { nodeId: 'n1' })
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })

    expect(await dispatcher.dispatchBatch()).toBe(1)

    const enqueued = jobs()
    expect(enqueued.map((j) => j.type).sort()).toEqual(['enrich.node', 'score.recompute'])
    // The consumer must receive the payload, not just a pointer it has to go re-read.
    expect(JSON.parse(enqueued[0]!.payloadJson).payload).toEqual({ nodeId: 'n1' })
  })

  it('routes each event only to its subscribers', async () => {
    await emit('execution.task.completed@1', { taskId: 't1' })
    await new OutboxDispatcher({ db, consumers: CONSUMERS }).drain()

    // 'scoring' subscribes to task.completed; 'enrichment' does not.
    expect(jobs().map((j) => j.type)).toEqual(['score.recompute'])
  })

  it('marks an event with no consumers as dispatched, and counts it', async () => {
    await emit('health.habit.logged@1', {})
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })
    await dispatcher.drain()

    // Not an error: the event store is also the timeline and the audit log. But an
    // operator should be able to see it rather than wonder why nothing happened.
    expect(jobs()).toHaveLength(0)
    expect(dispatcher.stats.unconsumed).toBe(1)
    expect(dispatcher.lag().undispatched).toBe(0)
  })

  it('preserves seq order across a batch', async () => {
    for (let i = 0; i < 5; i++) await emit('capture.item.created@1', { nodeId: `n${i}` })
    await new OutboxDispatcher({ db, consumers: CONSUMERS }).drain()

    const seqs = jobs()
      .filter((j) => j.type === 'enrich.node')
      .map((j) => Number(j.idempotencyKey.split(':')[1]))
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
  })
})

describe('exactly-once effects under at-least-once delivery', () => {
  it('collapses a re-dispatched event into the same jobs', async () => {
    await emit('capture.item.created@1', { nodeId: 'n1' })
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })
    await dispatcher.drain()
    expect(jobs()).toHaveLength(2)

    // Simulate a crash between enqueue and watermark: the event comes back around.
    db.sqlite.prepare('UPDATE event_store SET dispatchedAt = NULL').run()
    await dispatcher.drain()

    // The `<consumer>:<seq>` key makes the second delivery a structural no-op, which is
    // what makes at-least-once tolerable rather than merely survivable.
    expect(jobs()).toHaveLength(2)
  })

  it('does not advance the watermark when enqueueing fails', async () => {
    await emit('capture.item.created@1', { nodeId: 'n1' })
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })

    // Make the enqueue fail *inside* the dispatch transaction by taking the job table
    // out from under it. This is the crash-between-enqueue-and-watermark scenario, which
    // is the exact failure the single-transaction design exists to survive.
    db.sqlite.exec('ALTER TABLE job RENAME TO job_hidden')
    try {
      await expect(dispatcher.dispatchBatch()).rejects.toThrow()
    } finally {
      db.sqlite.exec('ALTER TABLE job_hidden RENAME TO job')
    }

    // The event must still be pending. Advancing the watermark here would drop the work
    // permanently and silently — no error, no retry, just a note that never gets enriched.
    expect(dispatcher.lag()).toEqual({ undispatched: 1, oldestSeq: 1 })

    // And it recovers cleanly on the next pass, with no duplicate jobs.
    await dispatcher.drain()
    expect(jobs()).toHaveLength(2)
    expect(dispatcher.lag().undispatched).toBe(0)
  })
})

describe('replay', () => {
  it('re-dispatches a range without duplicating existing consumers’ work', async () => {
    for (let i = 0; i < 3; i++) await emit('capture.item.created@1', { nodeId: `n${i}` })
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })
    await dispatcher.drain()
    const before = jobs().length

    const cleared = dispatcher.replay(1, 3)
    expect(cleared).toBe(3)
    await dispatcher.drain()

    // Existing consumers collapse to no-ops; only a NEW consumer would gain work.
    expect(jobs()).toHaveLength(before)
  })

  it('gives a newly added consumer the history it missed', async () => {
    for (let i = 0; i < 3; i++) await emit('capture.item.created@1', { nodeId: `n${i}` })
    await new OutboxDispatcher({ db, consumers: CONSUMERS }).drain()

    const withNewConsumer = new OutboxDispatcher({
      db,
      consumers: [...CONSUMERS, { name: 'embeddings', events: ['capture.item.created@1'], jobType: 'embed.node' }],
    })
    withNewConsumer.replay(1, 3)
    await withNewConsumer.drain()

    expect(jobs().filter((j) => j.type === 'embed.node')).toHaveLength(3)
  })
})

describe('lag reporting', () => {
  it('reports the backlog and its oldest sequence', async () => {
    await emit('capture.item.created@1', {})
    await emit('capture.item.created@1', {})
    const dispatcher = new OutboxDispatcher({ db, consumers: CONSUMERS })

    expect(dispatcher.lag()).toEqual({ undispatched: 2, oldestSeq: 1 })
    await dispatcher.drain()
    expect(dispatcher.lag()).toEqual({ undispatched: 0, oldestSeq: null })
  })
})

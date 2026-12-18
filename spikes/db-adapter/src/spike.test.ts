import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { createDb, type Db } from './db.js'

/**
 * M0 item 2 — the blocking spike (docs/08-roadmap.md).
 *
 * Question: can Prisma and raw better-sqlite3 share one connection with correct
 * transaction interop under WAL?
 *
 * Everything in docs/03-database-design.md rests on "yes": the outbox pattern (ADR-006)
 * requires a domain write and an event append to commit in ONE transaction, and half
 * the hot paths (FTS5, recursive CTEs, atomic job claim) are raw SQL that must see the
 * same uncommitted state Prisma is writing.
 *
 * These are not throwaway scripts. They stay in the workspace as regression tests, so a
 * future Prisma upgrade that breaks an assumption tells us in CI rather than in prod.
 */

const TEST_DB = 'spike-test.db'
let db: Db

beforeAll(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${TEST_DB}${suffix}`
    if (existsSync(f)) rmSync(f)
  }
  // Build a fresh test DB from the committed migration rather than from the dev DB.
  copyFileSync('spike.db', TEST_DB)
  db = createDb(TEST_DB)
  db.sqlite.exec('DELETE FROM node; DELETE FROM event_store; DELETE FROM job;')
})

afterAll(async () => {
  await db.prisma.$disconnect()
  db.sqlite.close()
})

// ---------------------------------------------------------------------------
// Q1. Do Prisma and raw SQL actually see the same connection?
// ---------------------------------------------------------------------------
describe('Q1 · two connections, one file', () => {
  it('a Prisma write is visible to a raw read', async () => {
    await db.prisma.node.create({
      data: { id: 'n_prisma_1', workspaceId: 'ws1', type: 'note', title: 'written by prisma' },
    })
    const row = db.sqlite.prepare('SELECT title FROM node WHERE id = ?').get('n_prisma_1') as
      | { title: string }
      | undefined
    expect(row?.title).toBe('written by prisma')
  })

  it('a raw write is visible to a Prisma read', async () => {
    db.sqlite
      .prepare('INSERT INTO node (id, workspaceId, type, title, version, createdAt) VALUES (?,?,?,?,?,?)')
      .run('n_raw_1', 'ws1', 'note', 'written by raw sql', 0, Date.now())
    const node = await db.prisma.node.findUnique({ where: { id: 'n_raw_1' } })
    expect(node?.title).toBe('written by raw sql')
  })

  it('runs in WAL mode', () => {
    const mode = db.sqlite.pragma('journal_mode', { simple: true })
    expect(String(mode).toLowerCase()).toBe('wal')
  })
})

// ---------------------------------------------------------------------------
// Q2. THE question: can a domain write and an outbox append be atomic together?
//     ADR-006's entire correctness argument depends on this.
// ---------------------------------------------------------------------------
describe('Q2 · transaction interop (the outbox requirement)', () => {
  it('Prisma $transaction + raw SQL via $executeRaw commits atomically', async () => {
    await db.prisma.$transaction(async (tx) => {
      await tx.node.create({
        data: { id: 'n_tx_1', workspaceId: 'ws1', type: 'task', title: 'atomic node' },
      })
      // The outbox append, as raw SQL, inside the same Prisma transaction.
      await tx.$executeRaw`
        INSERT INTO event_store (id, workspaceId, type, payloadJson, occurredAt)
        VALUES ('ev_tx_1', 'ws1', 'execution.task.created@1', '{"taskId":"n_tx_1"}', ${Date.now()})
      `
    })

    const node = await db.prisma.node.findUnique({ where: { id: 'n_tx_1' } })
    const event = await db.prisma.eventStore.findUnique({ where: { id: 'ev_tx_1' } })
    expect(node).not.toBeNull()
    expect(event).not.toBeNull()
  })

  it('rolls BOTH back when the transaction throws — no orphan events', async () => {
    await expect(
      db.prisma.$transaction(async (tx) => {
        await tx.node.create({
          data: { id: 'n_tx_2', workspaceId: 'ws1', type: 'task', title: 'doomed' },
        })
        await tx.$executeRaw`
          INSERT INTO event_store (id, workspaceId, type, payloadJson, occurredAt)
          VALUES ('ev_tx_2', 'ws1', 'execution.task.created@1', '{}', ${Date.now()})
        `
        throw new Error('simulated domain failure')
      }),
    ).rejects.toThrow('simulated domain failure')

    // An event describing a state change that never happened is the single worst
    // failure mode an outbox can have: consumers would act on a fiction.
    const node = await db.prisma.node.findUnique({ where: { id: 'n_tx_2' } })
    const event = await db.prisma.eventStore.findUnique({ where: { id: 'ev_tx_2' } })
    expect(node).toBeNull()
    expect(event).toBeNull()
  })

  it('raw reads inside a Prisma transaction see that transaction’s uncommitted writes', async () => {
    // If this fails, raw SQL is on a different connection and the whole design changes.
    const seen = await db.prisma.$transaction(async (tx) => {
      await tx.node.create({
        data: { id: 'n_tx_3', workspaceId: 'ws1', type: 'note', title: 'uncommitted' },
      })
      const rows = await tx.$queryRaw<{ c: number }[]>`
        SELECT COUNT(*) AS c FROM node WHERE id = 'n_tx_3'
      `
      return Number(rows[0]?.c ?? 0)
    })
    expect(seen).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Q3. Does the raw SQL that doc 03 depends on actually work through this stack?
// ---------------------------------------------------------------------------
describe('Q3 · raw SQL features doc 03 requires', () => {
  it('supports UPDATE ... RETURNING (the atomic job claim, ADR-005)', () => {
    db.sqlite
      .prepare(
        `INSERT INTO job (id, workspaceId, type, payloadJson, status, priority, runAt, attempts)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run('job_1', 'ws1', 'enrich', '{}', 'pending', 0, Date.now(), 0)

    const claimed = db.sqlite
      .prepare(
        `UPDATE job SET status = 'running', claimedBy = ?, heartbeatAt = ?
          WHERE id = (
            SELECT id FROM job
             WHERE status = 'pending' AND runAt <= ?
             ORDER BY priority DESC, runAt ASC
             LIMIT 1
          )
        RETURNING id, type, payloadJson`,
      )
      .get('worker_a', Date.now(), Date.now()) as { id: string } | undefined

    expect(claimed?.id).toBe('job_1')

    // A second worker must find nothing — this is what makes the claim exactly-once.
    const second = db.sqlite
      .prepare(
        `UPDATE job SET status = 'running', claimedBy = ?
          WHERE id = (SELECT id FROM job WHERE status = 'pending' LIMIT 1)
        RETURNING id`,
      )
      .get('worker_b')
    expect(second).toBeUndefined()
  })

  it('supports FTS5 (doc 03 §4.1)', () => {
    db.sqlite.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(text);
      INSERT INTO chunk_fts (text) VALUES ('the runway forecast looks tight this quarter');
      INSERT INTO chunk_fts (text) VALUES ('unrelated note about gardening');
    `)
    const hits = db.sqlite
      .prepare(`SELECT text, bm25(chunk_fts) AS rank FROM chunk_fts WHERE chunk_fts MATCH ? ORDER BY rank`)
      .all('runway') as { text: string }[]
    expect(hits).toHaveLength(1)
    expect(hits[0]?.text).toContain('runway')
  })

  it('supports recursive CTEs (spreading activation, doc 03 §4.3)', () => {
    const rows = db.sqlite
      .prepare(
        `WITH RECURSIVE countdown(n) AS (
           SELECT 3 UNION ALL SELECT n - 1 FROM countdown WHERE n > 1
         ) SELECT COUNT(*) AS c FROM countdown`,
      )
      .get() as { c: number }
    expect(rows.c).toBe(3)
  })

  it('exposes FTS5 and CTE results through Prisma $queryRaw too', async () => {
    const rows = await db.prisma.$queryRaw<{ text: string }[]>`
      SELECT text FROM chunk_fts WHERE chunk_fts MATCH 'runway'
    `
    expect(rows[0]?.text).toContain('runway')
  })
})

// ---------------------------------------------------------------------------
// Q4. Two processes, one file — the ADR-002 topology.
// ---------------------------------------------------------------------------
describe('Q4 · cross-process concurrency under WAL', () => {
  it('a second process can read while this one holds a write connection', () => {
    db.sqlite
      .prepare('INSERT INTO node (id, workspaceId, type, title, version, createdAt) VALUES (?,?,?,?,?,?)')
      .run('n_xproc', 'ws1', 'note', 'visible across processes', 0, Date.now())

    // Spawn a genuinely separate node process — not another connection in this one.
    const script = `
      const Database = require('better-sqlite3');
      const db = new Database(${JSON.stringify(TEST_DB)}, { readonly: true });
      const row = db.prepare('SELECT title FROM node WHERE id = ?').get('n_xproc');
      process.stdout.write(row ? row.title : 'MISSING');
    `
    const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    expect(out).toBe('visible across processes')
  })

  it('a concurrent writer in another process does not corrupt or deadlock', () => {
    const script = `
      const Database = require('better-sqlite3');
      const db = new Database(${JSON.stringify(TEST_DB)});
      db.pragma('busy_timeout = 5000');
      const insert = db.prepare('INSERT INTO node (id, workspaceId, type, title, version, createdAt) VALUES (?,?,?,?,?,?)');
      const many = db.transaction(() => {
        for (let i = 0; i < 200; i++) insert.run('n_other_' + i, 'ws1', 'note', 'from other process', 0, Date.now());
      });
      many();
      process.stdout.write('ok');
    `
    const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    expect(out).toBe('ok')

    const count = db.sqlite
      .prepare("SELECT COUNT(*) AS c FROM node WHERE title = 'from other process'")
      .get() as { c: number }
    expect(count.c).toBe(200)
  })
})

// ---------------------------------------------------------------------------
// Q5. The known impedance mismatch, pinned down explicitly.
// ---------------------------------------------------------------------------
describe('Q5 · sync/async boundary', () => {
  it('better-sqlite3 sync transactions cannot wrap async Prisma calls', async () => {
    // better-sqlite3 transactions are synchronous by nature; a Prisma call returns a
    // promise that cannot be awaited inside one. Documented here so nobody "discovers"
    // it later and reaches for a workaround that silently breaks atomicity: the rule is
    // that any transaction mixing both MUST be driven by Prisma's $transaction (Q2),
    // never by sqlite.transaction().
    const tx = db.sqlite.transaction(() => {
      // Starting async work here would escape the transaction's synchronous scope; the
      // transaction would commit before the promise settled.
      return 'sync-only'
    })
    expect(tx()).toBe('sync-only')

    // The supported alternative — proven in Q2 — is Prisma-driven.
    const ok = await db.prisma.$transaction(async (t) => {
      await t.$executeRaw`SELECT 1`
      return true
    })
    expect(ok).toBe(true)
  })
})

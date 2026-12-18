import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { newId } from '@nexus/core/ids'
import { isErr, isOk } from '@nexus/core/result'
import { createDb, type NexusDb } from './client.ts'
import {
  appendEvent,
  createNodeBacked,
  EDGE_KINDS,
  NODE_TYPES,
  softDeleteNode,
  updateWithVersion,
} from './repository.ts'

/**
 * These tests build a database **from the migration files alone** — not from
 * `prisma db push` — so they also prove the raw-SQL companion mechanism (doc 03 §1.9)
 * actually ships inside the migration. If the fence stopped being appended, the FTS and
 * CHECK tests below would fail rather than silently passing against a hand-made schema.
 */

const TEST_DB = 'test-db.db'
const WS = 'ws_test'
let db: NexusDb

beforeAll(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${TEST_DB}${suffix}`
    if (existsSync(f)) rmSync(f)
  }

  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    env: { ...process.env, NEXUS_DB_PATH: `./${TEST_DB}` },
    stdio: 'pipe',
  })

  db = createDb({ filename: TEST_DB })
})

afterAll(async () => {
  await db.close()
})

// ---------------------------------------------------------------------------
describe('connection setup (doc 03 §1.10)', () => {
  it('runs in WAL mode', () => {
    expect(String(db.sqlite.pragma('journal_mode', { simple: true })).toLowerCase()).toBe('wal')
  })

  it('enforces foreign keys', () => {
    expect(db.sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
  })

  it('applied the raw companion from the migration, not from a manual step', () => {
    const objects = db.sqlite
      .prepare(`SELECT name FROM sqlite_master WHERE name IN
        ('chunk','chunk_fts','chunk_embedding','node_alias','edge_kind_weight','edge_bidir')`)
      .all() as { name: string }[]
    expect(objects.map((o) => o.name).sort()).toEqual([
      'chunk',
      'chunk_embedding',
      'chunk_fts',
      'edge_bidir',
      'edge_kind_weight',
      'node_alias',
    ])
  })

  it('seeded all nine edge-kind weights (CONTRACTS C3)', () => {
    const rows = db.sqlite.prepare('SELECT kind, factor FROM edge_kind_weight').all() as {
      kind: string
      factor: number
    }[]
    expect(rows).toHaveLength(9)
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(EDGE_KINDS))
    // similar_to is machine-computed and must stay the least trusted signal.
    const weights = Object.fromEntries(rows.map((r) => [r.kind, r.factor]))
    expect(weights['similar_to']).toBeLessThan(weights['part_of']!)
  })
})

// ---------------------------------------------------------------------------
describe('node-backed invariant (doc 03 §2)', () => {
  it('creates the Node row and the entity row atomically, sharing one id', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'first note' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: '# hello' } }),
      ),
    )

    const node = await db.prisma.node.findUnique({ where: { id: note.id } })
    expect(node?.type).toBe('note')
    expect(node?.title).toBe('first note')
    expect(note.id).toBe(node?.id)
  })

  it('leaves NO orphan Node when the entity insert fails', async () => {
    const before = await db.prisma.node.count()

    await expect(
      db.withTransaction((tx) =>
        createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'doomed' }, async () => {
          throw new Error('entity insert failed')
        }),
      ),
    ).rejects.toThrow('entity insert failed')

    // A Node with no backing entity is a hole in the graph that nothing detects until a
    // traversal returns a titled node with no content. It must be impossible.
    expect(await db.prisma.node.count()).toBe(before)
    expect(await db.prisma.node.findFirst({ where: { title: 'doomed' } })).toBeNull()
  })

  it('cascades entity deletion when its Node is hard-deleted', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'cascade me' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'x' } }),
      ),
    )
    await db.prisma.node.delete({ where: { id: note.id } })
    expect(await db.prisma.note.findUnique({ where: { id: note.id } })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
describe('outbox atomicity (ADR-006)', () => {
  it('commits the domain write and its event together', async () => {
    const result = await db.withTransaction(async (tx) => {
      const note = await createNodeBacked(
        tx,
        { workspaceId: WS },
        { type: 'note', title: 'with event' },
        (id) => tx.note.create({ data: { id, workspaceId: WS, body: 'body' } }),
      )
      const eventId = await appendEvent(
        tx,
        { workspaceId: WS },
        { type: 'capture.item.created@1', payload: { nodeId: note.id }, actorType: 'user' },
      )
      return { noteId: note.id, eventId }
    })

    const event = await db.prisma.eventStore.findUnique({ where: { id: result.eventId } })
    expect(event?.type).toBe('capture.item.created@1')
    expect(JSON.parse(event!.payloadJson)).toEqual({ nodeId: result.noteId })
  })

  it('rolls back the event when the domain write fails — no event describing a fiction', async () => {
    const before = await db.prisma.eventStore.count()

    await expect(
      db.withTransaction(async (tx) => {
        await appendEvent(
          tx,
          { workspaceId: WS },
          { type: 'capture.item.created@1', payload: { nodeId: 'never' }, actorType: 'user' },
        )
        throw new Error('domain failure after event append')
      }),
    ).rejects.toThrow('domain failure after event append')

    expect(await db.prisma.eventStore.count()).toBe(before)
  })

  it('assigns strictly increasing seq values', async () => {
    const ids = await db.withTransaction(async (tx) => [
      await appendEvent(tx, { workspaceId: WS }, { type: 'a@1', payload: {}, actorType: 'system' }),
      await appendEvent(tx, { workspaceId: WS }, { type: 'b@1', payload: {}, actorType: 'system' }),
    ])
    const rows = await db.prisma.eventStore.findMany({
      where: { id: { in: ids } },
      orderBy: { seq: 'asc' },
    })
    expect(rows).toHaveLength(2)
    expect(rows[1]!.seq).toBeGreaterThan(rows[0]!.seq)
  })
})

// ---------------------------------------------------------------------------
describe('optimistic concurrency (CONTRACTS C1 / doc 06 §3)', () => {
  it('succeeds on the expected version and bumps it', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'v0' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    )

    const result = await db.withTransaction((tx) =>
      updateWithVersion(tx, 'node', note.id, { workspaceId: WS }, 0, { title: 'v1' }),
    )
    expect(isOk(result)).toBe(true)
    if (isOk(result)) expect(result.value.version).toBe(1)
    expect((await db.prisma.node.findUnique({ where: { id: note.id } }))?.title).toBe('v1')
  })

  it('returns CONFLICT_VERSION when a concurrent writer got there first', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'race' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    )

    // The enrichment job writes first...
    await db.withTransaction((tx) =>
      updateWithVersion(tx, 'node', note.id, { workspaceId: WS }, 0, { importance: 80 }),
    )
    // ...and the user's edit, holding a stale version, must not silently clobber it.
    const stale = await db.withTransaction((tx) =>
      updateWithVersion(tx, 'node', note.id, { workspaceId: WS }, 0, { title: 'clobbered' }),
    )

    expect(isErr(stale)).toBe(true)
    if (isErr(stale)) expect(stale.error.code).toBe('CONFLICT_VERSION')
    const row = await db.prisma.node.findUnique({ where: { id: note.id } })
    expect(row?.title).toBe('race')
    expect(row?.importance).toBe(80)
  })
})

// ---------------------------------------------------------------------------
describe('workspace scoping (ADR-017)', () => {
  it('refuses to update a row belonging to another workspace', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'mine' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    )
    const result = await db.withTransaction((tx) =>
      updateWithVersion(tx, 'node', note.id, { workspaceId: 'ws_other' }, 0, { title: 'stolen' }),
    )
    expect(isErr(result)).toBe(true)
    expect((await db.prisma.node.findUnique({ where: { id: note.id } }))?.title).toBe('mine')
  })

  it('refuses to soft-delete across workspaces', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'safe' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    )
    const result = await db.withTransaction((tx) =>
      softDeleteNode(tx, { workspaceId: 'ws_other' }, note.id),
    )
    expect(isErr(result)).toBe(true)
    expect((await db.prisma.node.findUnique({ where: { id: note.id } }))?.deletedAt).toBeNull()
  })

  it('soft-deletes within the owning workspace', async () => {
    const note = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'bye' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    )
    const result = await db.withTransaction((tx) =>
      softDeleteNode(tx, { workspaceId: WS }, note.id),
    )
    expect(isOk(result)).toBe(true)
    expect((await db.prisma.node.findUnique({ where: { id: note.id } }))?.deletedAt).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
describe('enum defence in depth (doc 03 §4.4)', () => {
  it('rejects an invalid node.type even from raw SQL', () => {
    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO node (id, workspaceId, type, title, importance, lastTouchedAt, version, createdAt, updatedAt)
           VALUES (?,?,?,?,0,?,0,?,?)`,
        )
        .run(newId(), WS, 'not_a_real_type', 'x', Date.now(), Date.now(), Date.now()),
    ).toThrow(/invalid node.type/)
  })

  it('accepts every declared NodeType', () => {
    // Guards against the union and the CHECK trigger drifting apart — the failure mode
    // would be a legal domain type that the database silently refuses at runtime.
    for (const type of NODE_TYPES) {
      const id = newId()
      expect(() =>
        db.sqlite
          .prepare(
            `INSERT INTO node (id, workspaceId, type, title, importance, lastTouchedAt, version, createdAt, updatedAt)
             VALUES (?,?,?,?,0,?,0,?,?)`,
          )
          .run(id, WS, type, `probe ${type}`, Date.now(), Date.now(), Date.now()),
      ).not.toThrow()
    }
  })

  it('rejects an invalid edge.kind', async () => {
    // Two DISTINCT nodes, so this exercises the kind check alone — sharing one node would
    // also trip the self-loop guard and the test would pass for the wrong reason.
    const [a, b] = await db.withTransaction(async (tx) => [
      await createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'kind-a' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'a' } }),
      ),
      await createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'kind-b' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'b' } }),
      ),
    ])

    // 'blocked_by' is precisely the renamed kind CONTRACTS C3 forbids: it is the inverse
    // of 'blocks' and must never be stored, only derived via the edge_bidir view.
    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO edge (id, workspaceId, sourceId, targetId, kind, weight, origin, status, createdAt, updatedAt)
           VALUES (?,?,?,?,?,0.5,'user','confirmed',?,?)`,
        )
        .run(newId(), WS, a!.id, b!.id, 'blocked_by', Date.now(), Date.now()),
    ).toThrow(/invalid edge.kind/)
  })

  it('rejects self-loops', async () => {
    const a = await db.withTransaction((tx) =>
      createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title: 'loop' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'a' } }),
      ),
    )
    // A self-loop makes the spreading-activation CTE re-enter the same node every hop.
    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO edge (id, workspaceId, sourceId, targetId, kind, weight, origin, status, createdAt, updatedAt)
           VALUES (?,?,?,?,'references',0.5,'user','confirmed',?,?)`,
        )
        .run(newId(), WS, a.id, a.id, Date.now(), Date.now()),
    ).toThrow(/cannot link a node to itself/)
  })
})

// ---------------------------------------------------------------------------
describe('graph traversal primitives (doc 03 §4.3)', () => {
  it('exposes both directions through edge_bidir without storing inverses', async () => {
    const [a, b] = await db.withTransaction(async (tx) => [
      await createNodeBacked(tx, { workspaceId: WS }, { type: 'task', title: 'blocker' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'blocker' } }),
      ),
      await createNodeBacked(tx, { workspaceId: WS }, { type: 'task', title: 'blocked' }, (id) =>
        tx.note.create({ data: { id, workspaceId: WS, body: 'blocked' } }),
      ),
    ])

    await db.withTransaction((tx) =>
      tx.edge.create({
        data: {
          id: newId(),
          workspaceId: WS,
          sourceId: a!.id,
          targetId: b!.id,
          kind: 'blocks',
          origin: 'user',
        },
      }),
    )

    const stored = db.sqlite.prepare('SELECT COUNT(*) c FROM edge').get() as { c: number }
    const traversable = db.sqlite
      .prepare('SELECT COUNT(*) c FROM edge_bidir WHERE sourceId = ? OR sourceId = ?')
      .get(a!.id, b!.id) as { c: number }

    expect(stored.c).toBe(1) // one row on disk...
    expect(traversable.c).toBe(2) // ...traversable from both ends
  })
})

// ---------------------------------------------------------------------------
describe('FTS5 chunk index (CONTRACTS C8)', () => {
  it('keeps the index in sync through triggers on insert, update, and delete', () => {
    const chunkId = newId()
    const insert = db.sqlite.prepare(
      `INSERT INTO chunk (id, nodeId, seq, text, tokenCount, contentHash)
       SELECT ?, id, 0, ?, 9, 'h1' FROM node WHERE workspaceId = ? LIMIT 1`,
    )
    insert.run(chunkId, 'runway forecast looks tight this quarter', WS)

    const found = db.sqlite
      .prepare(`SELECT c.id FROM chunk_fts JOIN chunk c ON c.rowid = chunk_fts.rowid
                WHERE chunk_fts MATCH ?`)
      .all('runway') as { id: string }[]
    expect(found.map((f) => f.id)).toContain(chunkId)

    db.sqlite.prepare('UPDATE chunk SET text = ? WHERE id = ?').run('entirely about gardening', chunkId)
    expect(
      db.sqlite.prepare('SELECT COUNT(*) c FROM chunk_fts WHERE chunk_fts MATCH ?').get('runway'),
    ).toEqual({ c: 0 })
    expect(
      db.sqlite.prepare('SELECT COUNT(*) c FROM chunk_fts WHERE chunk_fts MATCH ?').get('gardening'),
    ).toEqual({ c: 1 })

    db.sqlite.prepare('DELETE FROM chunk WHERE id = ?').run(chunkId)
    expect(
      db.sqlite.prepare('SELECT COUNT(*) c FROM chunk_fts WHERE chunk_fts MATCH ?').get('gardening'),
    ).toEqual({ c: 0 })
  })
})

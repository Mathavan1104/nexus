import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { newId } from '@nexus/core'
import { createDb, type NexusDb } from '@nexus/db'
import { createContext } from './context.ts'
import { appRouter } from './root.ts'
import { createCallerFactory } from './trpc.ts'

/**
 * API tests exercise the real router against a real database — no mocks.
 *
 * The properties that matter here are the ones a unit test with a stubbed db would miss:
 * that scoping actually reaches SQL, that the lock actually blocks, and that search
 * survives the punctuation a human types into a box.
 */

const DB_PATH = 'test-api.db'
let db: NexusDb
let workspaceId: string

const dbPackage = resolve(import.meta.dirname, '../../db')
const createCaller = createCallerFactory(appRouter)

const caller = (opts: { unlocked?: boolean; workspaceId?: string } = {}) =>
  createCaller(
    createContext({
      db,
      unlocked: opts.unlocked ?? true,
      requestId: 'test',
      session:
        opts.unlocked === false
          ? null
          : { userId: 'u1', workspaceId: opts.workspaceId ?? workspaceId, expiresAt: new Date(Date.now() + 3600_000) },
    }),
  )

beforeEach(async () => {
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

  workspaceId = newId()
  await db.withTransaction(async (tx) => {
    await tx.user.create({ data: { id: 'u1', displayName: 'Founder', updatedAt: new Date() } })
    await tx.workspace.create({
      data: { id: workspaceId, name: 'Personal', kind: 'personal', updatedAt: new Date() },
    })
  })
})

afterEach(async () => {
  await db.close()
})

describe('the lock', () => {
  it('blocks protected procedures while locked', async () => {
    await expect(caller({ unlocked: false }).capture.inbox({ limit: 10 })).rejects.toThrow(/locked/i)
  })

  it('still serves identity.status, which is what performs the unlocking', async () => {
    const status = await caller({ unlocked: false }).identity.status()
    expect(status.initialised).toBe(true)
    expect(status.unlocked).toBe(false)
  })

  it('still serves systemInfo, so the shell can explain a dead engine while locked', async () => {
    const info = await caller({ unlocked: false }).inspector.systemInfo()
    expect(info.engine.running).toBe(false)
    expect(info.engine.lastHeartbeatAt).toBeNull()
  })
})

describe('capture', () => {
  it('creates a node, its note, and an outbox event in one transaction', async () => {
    const result = await caller().capture.quickCapture({ text: '# Runway\n\n7.8 months left.' })

    expect(result.title).toBe('Runway')
    const node = await db.prisma.node.findUnique({ where: { id: result.nodeId } })
    expect(node?.workspaceId).toBe(workspaceId)

    const event = await db.prisma.eventStore.findUnique({ where: { id: result.eventId } })
    expect(event?.type).toBe('capture.item.created@1')
    // Undispatched: the dispatcher is what turns it into work, and it runs in the engine.
    expect(event?.dispatchedAt).toBeNull()
  })

  it('derives a usable title without waiting on a model', async () => {
    // Capture must never block on inference; a heuristic title is the floor (ADR-019).
    const r = await caller().capture.quickCapture({ text: 'just a line of thought' })
    expect(r.title).toBe('just a line of thought')
  })

  it('links a capture made in context to what was being viewed', async () => {
    const parent = await caller().capture.quickCapture({ text: 'Pricing experiment' })
    const child = await caller().capture.quickCapture({
      text: 'Mid tier anchors the top tier',
      contextNodeId: parent.nodeId,
    })

    const edge = await db.prisma.edge.findFirst({
      where: { sourceId: child.nodeId, targetId: parent.nodeId },
    })
    expect(edge?.kind).toBe('references')
    expect(edge?.origin).toBe('user')
  })

  it('scopes the inbox to the session workspace', async () => {
    await caller().capture.quickCapture({ text: 'mine' })
    const other = await caller({ workspaceId: newId() }).capture.inbox({ limit: 10 })
    expect(other.items).toHaveLength(0)
    expect((await caller().capture.inbox({ limit: 10 })).items).toHaveLength(1)
  })
})

describe('search', () => {
  const index = (nodeId: string, text: string) =>
    db.sqlite
      .prepare(
        `INSERT INTO chunk (id, nodeId, seq, text, tokenCount, contentHash) VALUES (?,?,0,?,?,?)`,
      )
      .run(newId(), nodeId, text, text.split(/\s+/).length, newId())

  it('finds a captured note by content', async () => {
    const note = await caller().capture.quickCapture({ text: 'Runway forecast looks tight' })
    index(note.nodeId, 'Runway forecast looks tight')

    const { hits } = await caller().knowledge.search({ query: 'runway' })
    expect(hits.map((h) => h.nodeId)).toContain(note.nodeId)
  })

  it('survives punctuation a human would actually type', async () => {
    const note = await caller().capture.quickCapture({ text: 'pricing tiers' })
    index(note.nodeId, 'pricing tiers')

    // Raw FTS5 MATCH would throw on these. A search box must never show a syntax error.
    for (const query of ['what about pricing?', 'pricing (tiers)', '"pricing', 'a AND', '*']) {
      await expect(caller().knowledge.search({ query })).resolves.toBeDefined()
    }
  })

  it('does not leak results across workspaces', async () => {
    const note = await caller().capture.quickCapture({ text: 'confidential runway' })
    index(note.nodeId, 'confidential runway')

    const { hits } = await caller({ workspaceId: newId() }).knowledge.search({ query: 'runway' })
    expect(hits).toHaveLength(0)
  })
})

describe('graph traversal', () => {
  it('reaches a neighbour through a confirmed edge and decays with distance', async () => {
    const a = await caller().capture.quickCapture({ text: 'goal' })
    const b = await caller().capture.quickCapture({ text: 'supporting note', contextNodeId: a.nodeId })

    const { nodes } = await caller().knowledge.neighbourhood({ nodeId: a.nodeId })
    const ids = nodes.map((n) => n.id)
    expect(ids).toContain(a.nodeId)
    expect(ids).toContain(b.nodeId)

    const self = nodes.find((n) => n.id === a.nodeId)
    const neighbour = nodes.find((n) => n.id === b.nodeId)
    expect(self?.energy).toBeGreaterThan(neighbour?.energy ?? 1)
  })
})

describe('inspector', () => {
  it('reports outbox lag so a wedged consumer is visible', async () => {
    await caller().capture.quickCapture({ text: 'one' })
    await caller().capture.quickCapture({ text: 'two' })

    const { lag } = await caller().inspector.outbox()
    expect(lag.undispatched).toBe(2)
    expect(lag.oldestSeq).toBe(1)
  })
})

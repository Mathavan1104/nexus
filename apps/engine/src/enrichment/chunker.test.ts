import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { newId } from '@nexus/core'
import { createDb, createNodeBacked, type NexusDb } from '@nexus/db'
import { indexNode, splitIntoChunks, withHeader } from './chunker.ts'

const DB_PATH = 'test-chunker.db'
const WS = 'ws_chunk'
const dbPackage = resolve(import.meta.dirname, '../../../../packages/db')
let db: NexusDb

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

const capture = (title: string, body: string) =>
  db.withTransaction((tx) =>
    createNodeBacked(tx, { workspaceId: WS }, { type: 'note', title }, (id) =>
      tx.note.create({ data: { id, workspaceId: WS, body } }),
    ),
  )

const search = (query: string) =>
  db.sqlite
    .prepare(
      `SELECT DISTINCT n.title FROM chunk_fts
         JOIN chunk c ON c.rowid = chunk_fts.rowid
         JOIN node n ON n.id = c.nodeId
        WHERE chunk_fts MATCH ?`,
    )
    .all(query) as { title: string }[]

describe('splitting', () => {
  it('keeps a short note as one chunk', () => {
    expect(splitIntoChunks('One thought.')).toEqual(['One thought.'])
  })

  it('splits on paragraphs — the smallest unit a human wrote deliberately', () => {
    const chunks = splitIntoChunks(`${'a'.repeat(900)}\n\n${'b'.repeat(900)}`)
    expect(chunks).toHaveLength(2)
  })

  it('merges short paragraphs rather than emitting context-free fragments', () => {
    expect(splitIntoChunks('One.\n\nTwo.\n\nThree.')).toHaveLength(1)
  })

  it('hard-splits an oversized paragraph on sentence boundaries', () => {
    const sentence = `${'word '.repeat(60)}. `
    const chunks = splitIntoChunks(sentence.repeat(20))
    expect(chunks.length).toBeGreaterThan(1)
    // Never mid-word: a citation that starts halfway through a clause is unusable.
    expect(chunks.every((c) => !/\w$/.test(c) || c.endsWith('.'))).toBe(true)
  })

  it('ignores empty input', () => {
    expect(splitIntoChunks('   \n\n  ')).toEqual([])
  })

  it('prefixes the title so an isolated paragraph keeps its context', () => {
    expect(withHeader('Runway', 'It is tight.')).toBe('Runway\n\nIt is tight.')
  })
})

describe('indexing makes a capture findable', () => {
  it('indexes a note and finds it by body text', async () => {
    const note = await capture('Zanzibar lease', 'The warehouse lease expires in March.')
    const result = indexNode(db, note.id)

    expect(result.chunksWritten).toBe(1)
    expect(search('warehouse').map((r) => r.title)).toContain('Zanzibar lease')
  })

  it('finds it by title too, via the contextual header', async () => {
    const note = await capture('Zanzibar lease', 'Expires soon.')
    indexNode(db, note.id)
    expect(search('Zanzibar').map((r) => r.title)).toContain('Zanzibar lease')
  })

  it('indexes a title-only note, which is still worth finding', async () => {
    const note = await capture('Call the accountant', '')
    expect(indexNode(db, note.id).chunksWritten).toBe(1)
    expect(search('accountant')).toHaveLength(1)
  })

  it('is idempotent — re-running does not rewrite unchanged content', async () => {
    const note = await capture('Stable', 'Unchanged body.')
    indexNode(db, note.id)
    const second = indexNode(db, note.id)

    // Matters once embeddings attach to these rows: a needless rewrite costs a model call.
    expect(second.unchanged).toBe(true)
    expect(second.chunksWritten).toBe(0)
  })

  it('re-indexes after an edit and drops the stale text from the index', async () => {
    const note = await capture('Editable', 'Original mentions penguins.')
    indexNode(db, note.id)
    expect(search('penguins')).toHaveLength(1)

    await db.prisma.note.update({
      where: { id: note.id },
      data: { body: 'Rewritten to mention walruses.' },
    })
    indexNode(db, note.id)

    // The old term must disappear, or search returns text the user already deleted.
    expect(search('penguins')).toHaveLength(0)
    expect(search('walruses')).toHaveLength(1)
  })

  it('ignores a soft-deleted node', async () => {
    const note = await capture('Deleted', 'Secret content.')
    await db.prisma.node.update({ where: { id: note.id }, data: { deletedAt: new Date() } })
    expect(indexNode(db, note.id).chunksWritten).toBe(0)
  })

  it('does not throw on an unknown node', () => {
    expect(() => indexNode(db, newId())).not.toThrow()
  })
})

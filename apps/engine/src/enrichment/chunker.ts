import { createHash } from 'node:crypto'
import { newId } from '@nexus/core'
import type { NexusDb } from '@nexus/db'

/**
 * Chunking and lexical indexing — the first stage of enrichment (doc 04 §4).
 *
 * Deliberately model-free. ADR-019 says every feature has a deterministic floor, and for
 * retrieval that floor is chunk + BM25: it works offline, costs nothing, and returns in
 * milliseconds. Embeddings and LLM summarisation refine this later; they never replace
 * it, which is why this stage runs on every capture regardless of budget or connectivity.
 */

/**
 * Paragraph-first splitting with a character budget.
 *
 * A paragraph is the smallest unit a human wrote deliberately, so splitting there keeps
 * chunks semantically whole. The budget then merges short paragraphs and hard-splits
 * long ones, because a chunk that is one line long carries no context and a chunk that
 * is three pages long makes a citation useless.
 */
const TARGET_CHARS = 1200
const MAX_CHARS = 2000

export function splitIntoChunks(body: string): string[] {
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

  if (paragraphs.length === 0) return []

  const chunks: string[] = []
  let current = ''

  for (const paragraph of paragraphs) {
    // A paragraph longer than the hard cap is split on sentence boundaries rather than
    // mid-word, so a citation never begins halfway through a clause.
    if (paragraph.length > MAX_CHARS) {
      if (current.length > 0) {
        chunks.push(current)
        current = ''
      }
      for (const piece of hardSplit(paragraph)) chunks.push(piece)
      continue
    }

    if (current.length === 0) {
      current = paragraph
    } else if (current.length + paragraph.length + 2 <= TARGET_CHARS) {
      current = `${current}\n\n${paragraph}`
    } else {
      chunks.push(current)
      current = paragraph
    }
  }

  if (current.length > 0) chunks.push(current)
  return chunks
}

function hardSplit(text: string): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/)
  const out: string[] = []
  let current = ''

  for (const sentence of sentences) {
    if (current.length + sentence.length + 1 > MAX_CHARS && current.length > 0) {
      out.push(current)
      current = sentence
    } else {
      current = current.length === 0 ? sentence : `${current} ${sentence}`
    }
  }
  if (current.length > 0) out.push(current)
  return out
}

/**
 * The contextual chunk header (doc 03 §4.1).
 *
 * An isolated mid-document paragraph is nearly meaningless — to BM25 and, later, to an
 * embedding model. Prefixing the node's title restores the context the split removed,
 * for the cost of a few tokens per chunk.
 */
export function withHeader(title: string, text: string): string {
  return `${title}\n\n${text}`
}

const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

export interface IndexResult {
  readonly chunksWritten: number
  readonly unchanged: boolean
}

/**
 * Re-index one node's text.
 *
 * Content-hash comparison means editing one paragraph of a long document rewrites one
 * chunk, not all of them — which matters once embeddings attach to these rows and a
 * needless rewrite costs a model call.
 */
export function indexNode(db: NexusDb, nodeId: string): IndexResult {
  const node = db.sqlite
    .prepare('SELECT id, title FROM node WHERE id = ? AND deletedAt IS NULL')
    .get(nodeId) as { id: string; title: string } | undefined

  if (!node) return { chunksWritten: 0, unchanged: true }

  // M0 indexes notes; the other body-bearing types join as their contexts land. The
  // union stays here rather than in the caller so every producer indexes consistently.
  const source = db.sqlite.prepare('SELECT body FROM note WHERE id = ?').get(nodeId) as
    | { body: string }
    | undefined

  const body = source?.body ?? ''
  const texts = splitIntoChunks(body).map((text) => withHeader(node.title, text))

  // A node with a title but no body is still worth finding by its title alone.
  if (texts.length === 0 && node.title.length > 0) texts.push(node.title)

  const existing = db.sqlite
    .prepare('SELECT seq, contentHash FROM chunk WHERE nodeId = ? ORDER BY seq')
    .all(nodeId) as { seq: number; contentHash: string }[]

  const nextHashes = texts.map(hashOf)
  const unchanged =
    existing.length === nextHashes.length &&
    existing.every((row, i) => row.contentHash === nextHashes[i])

  if (unchanged) return { chunksWritten: 0, unchanged: true }

  const rewrite = db.sqlite.transaction(() => {
    // Delete-then-insert rather than diffing positions: the FTS triggers keep the index
    // consistent either way, and a positional diff would be far more code for a saving
    // that only matters on documents larger than this product currently produces.
    db.sqlite.prepare('DELETE FROM chunk WHERE nodeId = ?').run(nodeId)

    const insert = db.sqlite.prepare(
      `INSERT INTO chunk (id, nodeId, seq, text, tokenCount, contentHash)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    texts.forEach((text, seq) => {
      // A word count is a good-enough token proxy for budgeting; a real tokenizer would
      // be a network-free dependency we do not need until embeddings land.
      insert.run(newId(), nodeId, seq, text, text.split(/\s+/).length, nextHashes[seq] ?? '')
    })
  })

  rewrite()
  return { chunksWritten: texts.length, unchanged: false }
}

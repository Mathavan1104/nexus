import type { NexusDb } from '@nexus/db'

/**
 * Response cache over `model_response_cache` (doc 04 §2.4).
 *
 * Content-addressed: identical enrichment of an unchanged entity never pays twice. The
 * key already carries the prompt version (see `canonical.ts`), so a prompt edit
 * invalidates its own cache without a manual flush step anyone can forget.
 */

/**
 * "Immortal" as a far-future timestamp rather than NULL.
 *
 * Doc 04 §2.4 writes `expiresAt = NULL` for content-addressed features, but the shipped
 * schema declares the column NOT NULL. Rather than migrate a table to express "no
 * expiry", we encode it as a date the eviction sweep will never reach — which also keeps
 * the TTL index usable for every row instead of leaving a NULL hole in it.
 */
export const IMMORTAL_EXPIRES_AT = new Date('9999-12-31T00:00:00.000Z')

export function expiresAtFor(ttlSeconds: number | null, now: number): Date {
  return ttlSeconds === null ? IMMORTAL_EXPIRES_AT : new Date(now + ttlSeconds * 1000)
}

export interface CacheHit {
  readonly responseJson: string
  readonly tokensSaved: number
}

/**
 * Read-through lookup. Expired rows are treated as misses and left for the nightly
 * pruning job — deleting on the read path would put a write in front of every cache miss.
 */
export async function readCache(db: NexusDb, key: string, now: number): Promise<CacheHit | null> {
  const row = await db.prisma.modelResponseCache.findUnique({ where: { key } })
  if (row === null) return null
  if (row.expiresAt.getTime() <= now) return null

  // Hit accounting is telemetry for the Inspector, not a correctness invariant, so it
  // runs outside a transaction. A lost increment during a crash costs us a slightly
  // understated "cache saved you X" figure and nothing else.
  await db.prisma.modelResponseCache.update({
    where: { key },
    data: { hitCount: { increment: 1 }, lastHitAt: new Date(now) },
  })

  return { responseJson: row.responseJson, tokensSaved: row.tokensSaved }
}

export interface CacheWrite {
  readonly key: string
  readonly workspaceId: string
  readonly promptKey: string
  readonly promptVersion: number
  readonly responseJson: string
  /** Tokens this entry will save on each future hit — input + output of the call that filled it. */
  readonly tokensSaved: number
  readonly ttlSeconds: number | null
}

export async function writeCache(db: NexusDb, entry: CacheWrite, now: number): Promise<void> {
  const expiresAt = expiresAtFor(entry.ttlSeconds, now)
  const base = {
    workspaceId: entry.workspaceId,
    promptKey: entry.promptKey,
    promptVersion: entry.promptVersion,
    responseJson: entry.responseJson,
    tokensSaved: entry.tokensSaved,
    expiresAt,
  }

  await db.prisma.modelResponseCache.upsert({
    where: { key: entry.key },
    // Refreshing an existing key resets its TTL but preserves hitCount: the entry has
    // proven its worth and that history is what justifies the cache in the Inspector.
    create: { key: entry.key, ...base },
    update: base,
  })
}

/** Nightly eviction. Immortal rows sort past any real clock, so they are never matched. */
export async function pruneExpired(db: NexusDb, now: number): Promise<number> {
  const result = await db.prisma.modelResponseCache.deleteMany({
    where: { expiresAt: { lte: new Date(now) } },
  })
  return result.count
}

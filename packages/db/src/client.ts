import Database, { type Database as SqliteDatabase } from 'better-sqlite3'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import type { Prisma } from '../generated/prisma/client.ts'

/**
 * Database access for NEXUS.
 *
 * Shape established by spike M0-2 (docs/spikes/M0-prisma-better-sqlite3.md): Prisma's
 * adapter is a factory that creates and owns its connection, so we hold **two
 * connections to one file** rather than one shared handle:
 *
 *   prisma  â€” all ORM work, plus any raw SQL that must be transactional with it
 *   sqlite  â€” read-heavy raw paths: FTS5 search, CTE traversal, vector BLOB scans
 *
 * The rule that follows is CONTRACTS C12 and is enforced by only exporting
 * `withTransaction` as a write path.
 */

/**
 * The transaction-scoped client. Use Prisma's own generated type rather than a
 * hand-rolled `Omit`: the deny-list changes between versions, and guessing it wrong
 * produces a cast that compiles today and breaks on upgrade.
 */
export type PrismaTx = Prisma.TransactionClient

export interface NexusDb {
  /** Typed ORM access. */
  readonly prisma: PrismaClient
  /** Raw connection for read paths that Prisma cannot express. */
  readonly sqlite: SqliteDatabase
  /**
   * The ONLY supported way to write.
   *
   * Everything inside runs in one Prisma transaction, so a domain write and its outbox
   * event commit or roll back together (ADR-006). Raw SQL goes through
   * `tx.$executeRaw` / `tx.$queryRaw` so it lands on the same connection and inside the
   * same transaction â€” proven by the spike's rollback test.
   *
   * Do NOT reach for `sqlite.transaction()` for mixed work: it is synchronous and cannot
   * await a Prisma call, so it would commit before the promise settled and lose
   * atomicity with no error at all. That is the worst way to lose it, which is why this
   * helper exists rather than a documented convention.
   */
  withTransaction<T>(fn: (tx: PrismaTx) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export interface CreateDbOptions {
  /** Path to the SQLite file. `:memory:` is not supported â€” two connections need a file. */
  readonly filename: string
  /** Milliseconds to wait for the write lock before SQLITE_BUSY. */
  readonly busyTimeoutMs?: number
}

/** PRAGMAs applied to connections we own (doc 03 Â§1.10). */
function applyPragmas(db: SqliteDatabase, busyTimeoutMs: number): void {
  db.pragma('foreign_keys = ON')
  db.pragma(`busy_timeout = ${busyTimeoutMs}`)
  db.pragma('synchronous = NORMAL')
  db.pragma('cache_size = -64000') // 64 MB, negative = KiB
}

export function createDb(options: CreateDbOptions): NexusDb {
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000

  // WAL is a persistent property stored in the file header, so setting it on any
  // connection applies to every later one â€” including Prisma's, which we cannot
  // configure directly. That is the only reason this works.
  const setup = new Database(options.filename)
  setup.pragma('journal_mode = WAL')
  setup.close()

  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({
      url: `file:${options.filename}`,
      // better-sqlite3 Options pass through the adapter. `timeout` becomes busy_timeout,
      // which is per-connection and matters under the two-process topology: without it a
      // concurrent writer surfaces as an immediate SQLITE_BUSY instead of a short wait.
      timeout: busyTimeoutMs,
    }),
  })

  const sqlite = new Database(options.filename)
  applyPragmas(sqlite, busyTimeoutMs)

  return {
    prisma,
    sqlite,
    withTransaction<T>(fn: (tx: PrismaTx) => Promise<T>): Promise<T> {
      return prisma.$transaction(fn)
    },
    async close(): Promise<void> {
      await prisma.$disconnect()
      sqlite.close()
    },
  }
}

import Database, { type Database as SqliteDatabase } from 'better-sqlite3'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.js'

/** Explicit so the inferred return type does not leak an unnameable external type. */
export interface Db {
  sqlite: SqliteDatabase
  prisma: PrismaClient
}

/**
 * FINDING (M0 item 2): Prisma's adapter cannot be handed an existing better-sqlite3
 * connection. `PrismaBetterSqlite3` is a *factory* — it takes a config object and calls
 * `createBetterSQLite3Client()` internally, owning the connection it creates. There is no
 * constructor overload accepting a `Database` instance.
 *
 * So the original assumption in doc 02/03 ("Prisma and better-sqlite3 share one
 * connection") is FALSE as stated. What we get instead is two connections to one file:
 *
 *   - Prisma's connection  — all ORM work, and all raw SQL that must be transactional
 *                            with it (via tx.$executeRaw / tx.$queryRaw)
 *   - our own connection   — read-heavy raw paths (FTS5 search, CTE traversal, vector
 *                            BLOB scans) that never participate in a write transaction
 *
 * Whether that is sufficient depends entirely on Q2: if `prisma.$transaction` +
 * `tx.$executeRaw` is genuinely atomic, the outbox pattern (ADR-006) survives intact and
 * the split costs us nothing that matters. The tests decide.
 */
export function createDb(filename: string): Db {
  // One-time, persistent database properties. WAL is stored in the file header, so
  // setting it on any connection applies to every future one — including Prisma's,
  // which we cannot configure directly.
  const setup = new Database(filename)
  setup.pragma('journal_mode = WAL')
  setup.close()

  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({
      url: `file:${filename}`,
      // better-sqlite3 Options pass through. `timeout` becomes busy_timeout, which is
      // per-connection and matters under the two-process topology — without it, a
      // concurrent writer surfaces as an immediate SQLITE_BUSY instead of a short wait.
      timeout: 5000,
    }),
  })

  // Our own connection for raw read paths.
  const sqlite = new Database(filename)
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  sqlite.pragma('synchronous = NORMAL')

  return { sqlite, prisma }
}

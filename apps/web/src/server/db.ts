import 'server-only'
import { createDb, type NexusDb } from '@nexus/db'

/**
 * The web process's database handle.
 *
 * Held as a module singleton and cached on `globalThis` because Next's dev server
 * re-evaluates modules on every hot reload. Without the global, each edit would open a
 * fresh pair of SQLite connections and leak the previous ones until the file handle
 * limit stopped the server — the classic Next + native-driver failure.
 *
 * This is the `web` half of the two-process topology (ADR-002). `engine` opens its own
 * connections to the same file; they coordinate through the database, never directly.
 *
 * The path is deliberately computed without `node:path`. Next's RSC bundler stubs some
 * builtins in this graph, and `resolve()` silently returned `undefined` — which surfaced
 * as an opaque "Cannot read properties of undefined" from inside better-sqlite3. A plain
 * string relative to the process cwd has no such failure mode; better-sqlite3 resolves it
 * itself, and an absolute NEXUS_DB_PATH overrides it.
 */
const DEFAULT_DB_PATH = '../../data/nexus.db' // apps/web -> repo root

function resolveDbPath(): string {
  const configured = process.env['NEXUS_DB_PATH']
  const filename = configured !== undefined && configured.length > 0 ? configured : DEFAULT_DB_PATH

  if (typeof filename !== 'string' || filename.length === 0) {
    // Fail with the actual problem named, rather than letting an undefined reach the
    // native driver and produce a stack trace about `indexOf`.
    throw new Error(
      'NEXUS database path is empty. Set NEXUS_DB_PATH to the SQLite file, e.g. ./data/nexus.db',
    )
  }
  return filename
}

const globalForDb = globalThis as unknown as { nexusDb?: NexusDb }

export const db: NexusDb = globalForDb.nexusDb ?? createDb({ filename: resolveDbPath() })

if (process.env['NODE_ENV'] !== 'production') globalForDb.nexusDb = db

/**
 * The raw-SQL companion mechanism (doc 03 §1.9).
 *
 * Prisma generates DDL for the relational schema; FTS5 virtual tables, sync triggers,
 * CHECK constraints, partial indexes, views, and the embedding table are things Prisma
 * cannot express. Rather than run a second migration tool with its own state, we append
 * that DDL to Prisma's own `migration.sql` inside `-- @nexus:raw` fences. One migration
 * history, one ordering, one `migrate deploy`.
 *
 * Run after `prisma migrate dev`. Idempotent: it will not append a fence twice, and the
 * SQL inside is itself idempotent (IF NOT EXISTS / OR REPLACE) so re-running a migration
 * against an existing database is safe.
 *
 * The SQL is imported from src/raw/companion.ts rather than duplicated here — Node 24
 * strips types natively, so one definition serves the migration, the runtime, and the
 * tests. Two copies of this DDL would drift within a month.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATIONS_DIR = 'prisma/migrations'
const FENCE_START = '-- @nexus:raw begin'

const { RAW_COMPANION_SQL } = await import('../src/raw/companion.ts')

const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort()

if (dirs.length === 0) {
  console.error(`No migrations found in ${MIGRATIONS_DIR}. Run \`prisma migrate dev\` first.`)
  process.exit(1)
}

const target = process.argv[2] ?? dirs[dirs.length - 1]
const file = join(MIGRATIONS_DIR, target, 'migration.sql')
const existing = readFileSync(file, 'utf8')

if (existing.includes(FENCE_START)) {
  console.log(`= ${target}/migration.sql already carries the raw companion — nothing to do.`)
  process.exit(0)
}

writeFileSync(file, `${existing.trimEnd()}\n\n${RAW_COMPANION_SQL.trim()}\n`)
console.log(`✓ appended raw companion (${RAW_COMPANION_SQL.trim().length} chars) to ${target}/migration.sql`)

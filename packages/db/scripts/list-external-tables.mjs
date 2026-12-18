/**
 * List the database objects Prisma does not manage — the raw-SQL companion (doc 03 §4)
 * plus the shadow tables FTS5 creates for itself.
 *
 * These must be declared as `tables.external` in prisma.config.ts, or every
 * `prisma migrate dev` reports them as drift and offers to reset the database.
 */

import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'

const schema = readFileSync('prisma/schema.prisma', 'utf8')
const managed = new Set([...schema.matchAll(/@@map\("([a-z_0-9]+)"\)/g)].map((m) => m[1]))

const db = new Database(process.argv[2] ?? 'test-contracts.db', { readonly: true })
const all = db
  .prepare(
    `SELECT name FROM sqlite_master
      WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'
      GROUP BY name ORDER BY name`,
  )
  .all()

const external = all.map((t) => t.name).filter((n) => !managed.has(n))
console.log(JSON.stringify(external, null, 2))

import { defineConfig } from 'prisma/config'

/**
 * Prisma 7 moved connection configuration out of schema.prisma into this file.
 *
 * This config is for **Migrate only**. `PrismaConfig` has no `adapter` field — an earlier
 * draft passed one and Prisma silently ignored it. The runtime adapter is supplied to
 * `new PrismaClient({ adapter })` in src/client.ts; Migrate opens its own connection from
 * `datasource.url` and manages a shadow database.
 *
 * Consequence recorded by spike M0-2: PRAGMAs set at runtime do NOT apply during
 * migrations, so anything WAL- or pragma-dependent must be asserted at runtime rather
 * than assumed from setup.
 */
const url = process.env['NEXUS_DB_PATH']
  ? `file:${process.env['NEXUS_DB_PATH']}`
  : 'file:./dev.db'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url },

  /**
   * The raw-SQL companion (doc 03 §4) creates tables Prisma knows nothing about. Without
   * declaring them, every `prisma migrate dev` reports them as drift and offers to reset
   * the database — which would destroy the user's entire life-graph over a schema tweak.
   *
   * `chunk_fts_*` are shadow tables FTS5 creates for itself; they are listed because
   * Prisma sees them, not because we manage them.
   */
  experimental: { externalTables: true },
  tables: {
    external: [
      'chunk',
      'chunk_embedding',
      'chunk_fts',
      'chunk_fts_config',
      'chunk_fts_data',
      'chunk_fts_docsize',
      'chunk_fts_idx',
      'node_alias',
      'edge_kind_weight',
    ],
  },
})

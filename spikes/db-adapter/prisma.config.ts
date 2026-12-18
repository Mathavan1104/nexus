import { defineConfig } from 'prisma/config'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'

/**
 * Prisma 7 moved connection configuration out of schema.prisma and into this file.
 * Migrate uses the same adapter the runtime client uses, which is exactly the property
 * this spike needs to confirm: one driver, one connection, one set of PRAGMAs.
 */
const DB_URL = 'file:./spike.db'

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  // Migrate needs a direct URL of its own — it manages a shadow database and drives DDL
  // outside the runtime connection. So Migrate and runtime are NOT the same connection:
  // Migrate opens its own. That is fine (DDL is a separate lifecycle from queries), but
  // it means PRAGMAs set on the runtime connection do not apply to migrations, and
  // anything WAL-specific has to be asserted at runtime rather than assumed from setup.
  datasource: { url: DB_URL },
  adapter: async () => new PrismaBetterSqlite3({ url: DB_URL }),
})

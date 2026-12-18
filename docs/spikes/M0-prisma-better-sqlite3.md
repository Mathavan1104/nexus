# Spike M0-2 — Prisma 7 + better-sqlite3: connection sharing and transaction interop

**Status:** Resolved · **Date:** 2026-07-20 · **Roadmap:** M0 item 2 (blocking)
**Evidence:** `spikes/db-adapter/src/spike.test.ts` — 13 tests, all passing, kept as
regression tests rather than deleted.

## The question

Docs 02 and 03 assumed Prisma (schema, migrations, typed CRUD) and raw better-sqlite3
(FTS5, recursive CTEs, `UPDATE … RETURNING`, vector BLOB scans) **share one connection**,
and therefore one transaction. ADR-006's outbox pattern depends on it: a domain write and
its event append must commit atomically, or consumers can act on events describing state
changes that never happened.

Doc 02 §16 flagged this as needing a spike before schema freeze. This is that spike.

## Verdict

**The assumption is false as stated, and it does not matter.** The connection cannot be
shared; the atomicity that the assumption was protecting is available anyway. No redesign
of `packages/db` is required — but one rule must be enforced from the first commit.

## Findings

### 1. Prisma owns its connection — it cannot be given ours ❌

`PrismaBetterSqlite3` is a *factory*, not a wrapper:

```ts
constructor(config: BetterSQLite3InputParams, options?: PrismaBetterSqlite3Options)
connect(): Promise<SqlDriverAdapter>   // internally: createBetterSQLite3Client(this.#config)
```

It takes a **config object** (`{ url, ...better-sqlite3 Options }`) and creates the
`Database` itself. There is no overload accepting an existing instance. So the runtime
holds **two connections to one file**:

| Connection | Owner | Used for |
|---|---|---|
| Prisma's | the adapter | all ORM work, plus raw SQL that must be transactional with it |
| ours | `packages/db/src/raw/` | read-heavy raw paths: FTS5 search, CTE traversal, vector scans |

*(Also note the export is `PrismaBetterSqlite3` — not `PrismaBetterSQLite3`. The
mis-cased import fails only at runtime, since the config file's factory is lazy.)*

### 2. Atomic domain-write + raw-write **does** work ✅ — the finding that matters

Inside `prisma.$transaction`, raw SQL issued via `tx.$executeRaw` / `tx.$queryRaw` runs on
Prisma's connection and inside Prisma's transaction. Three tests confirm it:

- a node insert (ORM) and an `event_store` insert (raw) commit together;
- **when the transaction throws, both roll back** — no orphaned event;
- a raw `SELECT` inside the transaction sees that transaction's uncommitted writes.

That last one is the proof the raw statement is genuinely on the same connection and not
merely racing successfully. **ADR-006's outbox is safe.**

### 3. Every raw SQL feature doc 03 depends on works ✅

`UPDATE … RETURNING` (the ADR-005 atomic job claim, verified exactly-once: a second
worker's claim returns nothing), FTS5 with `bm25()`, and recursive CTEs — all work on our
connection, and FTS5 results also come back correctly through Prisma's `$queryRaw`.

### 4. WAL and cross-process concurrency work ✅

WAL confirmed active. A genuinely separate `node` process reads committed rows while this
process holds a write connection, and a concurrent 200-row transaction from another
process completes without corruption or deadlock — the ADR-002 web/engine topology holds.

### 5. The sync/async boundary is a real trap ⚠️

`better-sqlite3`'s `db.transaction()` is **synchronous**; a Prisma call returns a promise
that cannot be awaited inside it. The transaction would commit before the promise
settled — losing atomicity silently, which is the worst way to lose it.

> **Rule (binding):** any transaction touching both layers is driven by
> `prisma.$transaction`, with raw SQL through `tx.$executeRaw` / `tx.$queryRaw`.
> `sqlite.transaction()` is permitted **only** for pure-raw work that touches no Prisma
> model — bulk index rebuilds, FTS re-population, vector cache warms.

This is enforceable by lint later; until then it belongs in the `packages/db` README and
in review.

### 6. Prisma 7 moved connection config out of the schema ⚠️

`datasource { url = env(...) }` is rejected in Prisma 7 (error P1012). Connection config
now lives in `prisma.config.ts`, and **Migrate needs its own `datasource.url`** — Migrate
opens its own connection and manages a shadow database. Consequence: PRAGMAs set at
runtime do not apply during migrations, so anything WAL- or pragma-dependent must be
asserted at runtime, never assumed from setup.

**Correction found while building `packages/db`:** `PrismaConfig` has **no `adapter`
field**. This spike's first `prisma.config.ts` passed one and Prisma silently ignored it —
it only appeared to work because `datasource.url` was doing the job. Typechecking the
config file surfaced it (`TS2353`); the spike's own tsconfig had not included
`prisma.config.ts`, so the dead field went unnoticed. The correct split is:

| Concern | Where the connection comes from |
|---|---|
| Migrate (DDL, shadow DB) | `datasource.url` in `prisma.config.ts` |
| Runtime client | `new PrismaClient({ adapter })` in `src/client.ts` |

Lesson worth keeping: **include config files in `tsconfig`**. A silently-ignored config
field is indistinguishable from a working one until something depends on it.

### 7. Residual: we cannot set arbitrary PRAGMAs on Prisma's connection ⚠️

Only better-sqlite3 `Options` pass through the adapter config. In practice:

- `journal_mode = WAL` — **fine**, it is a persistent property in the file header, so
  setting it once on any connection applies to every later one, Prisma's included.
- `busy_timeout` — **fine**, set via the adapter's `timeout: 5000` option. This matters:
  without it a concurrent writer surfaces as an immediate `SQLITE_BUSY` rather than a
  short wait.
- `synchronous = NORMAL` — **not settable** on Prisma's connection; it stays at SQLite's
  default `FULL`. Accepted: `FULL` is slower but safer, and Prisma's connection carries
  domain writes, which is exactly where durability should win over speed. Revisit only if
  write latency shows up in the M1 performance harness.

## Consequences for the design

1. **No redesign needed.** The fallback in doc 02 §16 (Prisma for migrations only, plus a
   hand-rolled typed query layer) is **not** required. Prisma stays as specified in ADR-004.
2. **Docs 02/03 must stop claiming a shared connection.** Corrected to "two connections,
   one file; transactions are Prisma-driven."
3. **`packages/db` gets a `withTransaction(fn)` helper** that wraps `prisma.$transaction`
   and is the *only* exported way to write. Making the correct path the easy path is
   cheaper than remembering rule 5 forever.
4. **The raw read connection is read-mostly by convention.** Any raw write that must be
   atomic with domain state goes through `tx.$executeRaw`.
5. **Pin `prisma` and `@prisma/adapter-better-sqlite3` to the same minor version** and let
   these tests gate upgrades — they encode assumptions a patch release could quietly break.

## Reproducing

```bash
cd spikes/db-adapter
corepack pnpm exec prisma migrate dev --name init   # first time only
corepack pnpm test
```

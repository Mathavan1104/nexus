/**
 * `@nexus/events` — the typed event catalog and outbox contracts (ADR-006, CONTRACTS C5).
 *
 * Layer 2: may import `@nexus/core` and `@nexus/config` only. It must never learn how
 * events are persisted — `@nexus/db` imports this package, not the other way round, and
 * that direction is what keeps the catalog usable from the browser bundle, the engine, and
 * a test with no database at all.
 */

export * from './name.ts'
export * from './vocabulary.ts'
export * from './catalog.ts'
export * from './event.ts'
export * from './registry.ts'
export * from './contract-hash.ts'

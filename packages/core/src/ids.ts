import { createId, isCuid } from '@paralleldrive/cuid2'
import { z } from 'zod'

/**
 * Identifiers (CONTRACTS C1).
 *
 * Every domain row id is a cuid2. ULID and UUIDv7 were rejected for a substantive
 * reason: ids appear in provenance chains, exports, and shared briefing artifacts, and a
 * sortable id **leaks creation time** to anyone who sees it. Opacity is a privacy
 * property here, not a style preference.
 *
 * The corollary: never `ORDER BY id`. Order by `createdAt` with the id as a stable
 * tiebreaker. The four append-only stream tables that genuinely need monotonic cursors
 * (`event_store.seq`, `notification.id`, `job_run.id`, `agent_step.seq`) use
 * INTEGER AUTOINCREMENT instead — they are internal and never exported, so the
 * timestamp-leak objection does not apply to them.
 */

/** Branded id type. `Id<'Task'>` and `Id<'Node'>` are not interchangeable. */
export type Id<Brand extends string> = string & { readonly __brand: Brand }

/** Generate a new cuid2. The only sanctioned id source in the codebase. */
export function newId<Brand extends string = string>(): Id<Brand> {
  return createId() as Id<Brand>
}

/**
 * The one id validator any package, doc, or API boundary may use.
 *
 * Deliberately NOT `z.string().ulid()` — that was doc 06's original draft and would have
 * rejected every live id at the API boundary, since our ids are cuid2.
 */
export const id = () =>
  z.string().refine(isCuid, { message: 'expected a cuid2 identifier' })

/** Typed variant, for procedure inputs that want the brand to survive parsing. */
export const idOf = <Brand extends string>() =>
  id().transform((value) => value as Id<Brand>)

export { isCuid }

import type { Id } from '@nexus/core'

/**
 * A pointer to a domain entity, as UI components take it (doc 07 §4.2).
 *
 * The id is `Id<string>` from @nexus/core rather than a bare `string`, so a component that
 * accepts an entity reference cannot be handed a title or a slug by mistake. This is the
 * only shape of domain knowledge @nexus/ui carries: types, never access. Per boundaries.js
 * this package may reach @nexus/core and nothing below it — a component that can query is
 * a component that can be slow in a way no one can see.
 */
export interface EntityRef {
  readonly type: string
  readonly id: Id<string>
}

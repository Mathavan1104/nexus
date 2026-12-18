/**
 * Closed vocabularies the event catalog needs.
 *
 * **These belong in `@nexus/core`.** CONTRACTS C3 (edge kinds) and C4 (state machines)
 * are domain vocabulary, and the domain layer is where they should live — the contract
 * even says so: "the TypeScript union in `packages/core` is the same list — generated from
 * one source". `@nexus/core` does not yet export them (it currently ships ids, results,
 * and the job kernel), and this package may not reach past it.
 *
 * So they are transcribed here, verbatim from CONTRACTS, with one obligation attached:
 * when core gains its domain vocabulary module, delete these and re-export core's. Two
 * copies of a closed vocabulary is exactly the drift CONTRACTS exists to stop, and the
 * only thing keeping it honest right now is this comment plus the test that pins the
 * values.
 */

/** CONTRACTS C3 — the nine canonical edge kinds. `belongs_to`/`relates_to` are renames. */
export const EDGE_KINDS = [
  'part_of',
  'blocks',
  'derived_from',
  'references',
  'about',
  'mentions',
  'supports',
  'contradicts',
  'similar_to',
] as const
export type EdgeKind = (typeof EDGE_KINDS)[number]

/** CONTRACTS C4 — Deal stages. The pipeline entity is `Deal`, never `Lead`. */
export const DEAL_STAGES = ['lead', 'qualify', 'propose', 'negotiate', 'won', 'lost'] as const
export type DealStage = (typeof DEAL_STAGES)[number]

/**
 * Goal horizons, from `Goal.horizon` in the shipped Prisma schema.
 *
 * Doc 02 §7 event 9 sketched `'quarter'|'year'` only. The schema stores `long_term` as
 * well, so a catalog that omitted it would make activating a long-term goal unemittable —
 * the write would succeed and the outbox insert would fail Zod validation inside the same
 * transaction, rolling back a legitimate user action.
 */
export const GOAL_HORIZONS = ['quarter', 'year', 'long_term'] as const
export type GoalHorizon = (typeof GOAL_HORIZONS)[number]

/**
 * Agent identities, from doc 05 / doc 06 §5.10 (`AgentKey`).
 *
 * Doc 02 §7 event 40 wrote `agentId`. Agents are declared in code, not stored as rows, so
 * a cuid2 would point at nothing — `id()` would reject `'planner'` at the outbox boundary
 * and the run-completed event could never be written. Corrected to a key.
 */
export const AGENT_KEYS = ['planner', 'curator', 'writer', 'strategy'] as const
export type AgentKey = (typeof AGENT_KEYS)[number]

/**
 * Severity for raised flags.
 *
 * Doc 02 §7 fixes this vocabulary for `cognitive.burnout.flagged@1` (event 24) and leaves
 * it open for the general `insights.flag.raised@1` (event 45). One vocabulary, shared: a
 * burnout flag is a flag, and letting the generic event carry a second severity scale
 * would mean the notification layer has to map between two ladders that mean the same
 * thing.
 */
export const FLAG_SEVERITIES = ['watch', 'warning'] as const
export type FlagSeverity = (typeof FLAG_SEVERITIES)[number]

/** Recommendation kinds, from `Recommendation.kind` in the shipped Prisma schema. */
export const RECOMMENDATION_KINDS = [
  'focus_task',
  'risk_flag',
  'suggested_action',
  'agent_proposal',
  'review_due',
] as const
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number]

import { FEATURE_IDS, type FeatureId, type TaskTier } from './types.ts'

/**
 * The per-feature routing table (doc 04 §2.6).
 *
 * Every feature declares its tier, whether the budget ladder may downgrade it, its cache
 * policy, and — the part that matters most — what it does when the model is unavailable.
 * Offline behaviour is a *field*, not a comment: a feature whose degradation path is not
 * declared here cannot be shipped, which is the mechanical version of principle 9.
 */

/** How a feature behaves when offline, over budget, or behind an open circuit. */
export const OFFLINE_BEHAVIOURS = [
  /** Serve the deterministic algorithmic baseline; badge the UI honestly (ADR-019). */
  'floor',
  /** Enqueue for the next window; the user action itself still succeeds. */
  'queue',
  /** Skip the stage entirely; the pipeline's earlier output stands. */
  'skip',
  /** Checkpoint and pause; resume when the circuit closes (Cortex runs, doc 05). */
  'pause',
] as const

export type OfflineBehaviour = (typeof OFFLINE_BEHAVIOURS)[number]

/** `null` TTL means content-addressed and immortal — same inputs, same answer, forever. */
export type CachePolicy = { readonly mode: 'bypass' } | { readonly mode: 'read-write'; readonly ttlSeconds: number | null }

export interface RoutingRow {
  readonly tier: TaskTier
  /**
   * Whether the 80%-of-cap rung may drop `standard` to `fast`.
   *
   * Note this does NOT gate `reasoning → standard`: CONTRACTS C7 makes that rung
   * "uniform across every feature" and C7 outranks doc 04, so it applies even to rows
   * marked non-downgradable. What a row can refuse is the second step down, where the
   * quality floor genuinely breaks (prose narration on a `fast` model reads as a
   * different product).
   */
  readonly downgradable: boolean
  readonly cache: CachePolicy
  readonly offline: OfflineBehaviour
  /** Why this row looks the way it does — surfaced in the Inspector, not just in code. */
  readonly note: string
}

const HOUR = 3600
const DAY = 24 * HOUR

export const ROUTING_TABLE: Readonly<Record<FeatureId, RoutingRow>> = {
  'chat.converse': {
    tier: 'reasoning',
    downgradable: false,
    cache: { mode: 'bypass' },
    offline: 'floor',
    note: 'Chat input stays open; NEXUS answers from retrieval alone under a "found, not synthesized" banner.',
  },
  'agent.step': {
    tier: 'reasoning',
    downgradable: false,
    cache: { mode: 'bypass' },
    offline: 'pause',
    note: 'Cortex checkpoints and pauses the run; it resumes when the circuit closes.',
  },
  'briefing.morning.narrate': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: DAY },
    offline: 'floor',
    note: 'Deterministic template renderer over the same selected items; briefing marked "algorithmic mode".',
  },
  'briefing.review.narrate': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: DAY },
    offline: 'floor',
    note: 'Same template fallback as the morning briefing.',
  },
  'decision.redteam': {
    tier: 'reasoning',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: 7 * DAY },
    offline: 'queue',
    note: 'Button shows "queued — offline"; the job runs on reconnect.',
  },
  'enrich.summary': {
    tier: 'standard',
    downgradable: true,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'floor',
    note: 'Extractive fallback: first two sentences plus a metadata line; re-queued for refinement.',
  },
  'enrich.score.refine': {
    tier: 'standard',
    downgradable: true,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'skip',
    note: 'Floor score stands. This is the designed normal, not an error (ADR-019).',
  },
  'enrich.extract.concepts': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'queue',
    note: 'Queued; notes remain searchable via FTS meanwhile.',
  },
  'learning.flashcard.generate': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'queue',
    note: 'Queued; the user can author cards manually.',
  },
  'learning.quiz.judge': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'bypass' },
    offline: 'skip',
    note: 'Quiz modes hidden offline; flashcard self-grading is unaffected.',
  },
  'memory.day.summarize': {
    tier: 'standard',
    downgradable: true,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'queue',
    note: 'Queued — episodic summaries tolerate days of lag.',
  },
  'memory.fact.extract': {
    tier: 'standard',
    downgradable: true,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'queue',
    note: 'Queued.',
  },
  'retrieval.rerank': {
    tier: 'fast',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: HOUR },
    offline: 'skip',
    note: 'Stage skipped; the fusion order is returned unchanged.',
  },
  'capture.classify': {
    tier: 'fast',
    downgradable: false,
    cache: { mode: 'read-write', ttlSeconds: null },
    offline: 'floor',
    note: 'Rule-based classifier: keyword rules plus nearest-neighbour over existing typed nodes; marked lower-confidence.',
  },
  'eval.judge': {
    tier: 'standard',
    downgradable: false,
    cache: { mode: 'bypass' },
    offline: 'skip',
    note: 'Evals requiring the judge are skipped and reported as "not run" — never as passed.',
  },
}

export function routingFor(feature: FeatureId): RoutingRow {
  const row = ROUTING_TABLE[feature]
  // `Record<FeatureId, RoutingRow>` makes this unreachable through the type system, but
  // FeatureId also arrives from Zod-parsed job payloads, so the runtime guard earns its
  // keep: a typo would otherwise route with `undefined` and crash inside the reservation.
  if (row === undefined) throw new Error(`No routing row for feature "${feature}"`)
  return row
}

/** Every feature id must have a row. Asserted by the test suite, not by hope. */
export const ROUTED_FEATURES: readonly FeatureId[] = FEATURE_IDS

// ---------------------------------------------------------------------------
// The degradation ladder (CONTRACTS C7, doc 04 §2.5)

/** Fraction of cap at which the first rung engages, as an integer percentage. */
export const DEGRADE_AT_PERCENT = 80

const NEXT_TIER_DOWN: Readonly<Record<TaskTier, TaskTier | null>> = {
  reasoning: 'standard',
  standard: 'fast',
  fast: null,
}

/**
 * Decide the tier a call actually runs at, given today's spend against the cap.
 *
 * Integer arithmetic on purpose: `spent / cap >= 0.8` introduces a float into the one
 * decision that governs money, and CONTRACTS C2 bans floats from that path. Comparing
 * `spent * 100 >= cap * DEGRADE_AT_PERCENT` is exact for every value we can hold.
 */
export function degradeTier(
  requested: TaskTier,
  spentMicroUsd: number,
  capMicroUsd: number,
  downgradable: boolean,
): TaskTier {
  if (capMicroUsd <= 0) return requested
  if (spentMicroUsd * 100 < capMicroUsd * DEGRADE_AT_PERCENT) return requested

  const next = NEXT_TIER_DOWN[requested]
  if (next === null) return requested

  // C7 is unconditional about the top rung; only the second step consults the row.
  if (requested === 'reasoning') return next
  return downgradable ? next : requested
}

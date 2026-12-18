import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Recommendation lifecycle (states fixed by CONTRACTS C4, which 02 §10 omitted).
 *
 * `proposed→surfaced` · `surfaced→accepted | snoozed | dismissed` · `snoozed⇄surfaced` ·
 * `*→expired`.
 *
 * **`snoozed` is not `dismissed`.** C4 calls this out and doc 03 omitted it. Collapsing
 * the two poisons the Agentic Grounding Rate metric: AGR measures accepted-within-48h over
 * surfaced, and counting "not right now" as a rejection would make the system read its own
 * good timing as a bad suggestion and stop making it.
 *
 * `proposed` vs `surfaced` matters for the same reason. The selector proposes more than it
 * shows; only what the user actually saw belongs in the AGR denominator, and
 * `surfacedAt` — set on this transition — is what the 28-day rollup window keys off.
 */

export const RECOMMENDATION_STATES = [
  'proposed',
  'surfaced',
  'accepted',
  'snoozed',
  'dismissed',
  'expired',
] as const
export type RecommendationState = (typeof RECOMMENDATION_STATES)[number]

export const RECOMMENDATION_COMMANDS = [
  'SURFACE',
  'ACCEPT',
  'SNOOZE',
  'DISMISS',
  'EXPIRE',
] as const
export type RecommendationCommand = (typeof RECOMMENDATION_COMMANDS)[number]

export const RECOMMENDATION_EVENTS = [
  'insights.recommendation.surfaced@1',
  'insights.recommendation.accepted@1',
  'insights.recommendation.snoozed@1',
  'insights.recommendation.dismissed@1',
  'insights.recommendation.expired@1',
] as const
export type RecommendationEvent = (typeof RECOMMENDATION_EVENTS)[number]

export interface RecommendationGuardContext {
  readonly nowMs: number
  /** `Recommendation.expiresAt` as epoch ms; `null` when it does not go stale. */
  readonly expiresAtMs: number | null
}

const isPastExpiry = defineGuard<RecommendationGuardContext>(
  'isPastExpiry',
  'the recommendation has no expiry or has not reached it',
  (context) => context.expiresAtMs !== null && context.nowMs >= context.expiresAtMs,
)

const surfaced = { to: 'surfaced', events: ['insights.recommendation.surfaced@1'] } as const
const dismissed = { to: 'dismissed', events: ['insights.recommendation.dismissed@1'] } as const
const expired = {
  to: 'expired',
  events: ['insights.recommendation.expired@1'],
  guard: isPastExpiry,
} as const
const terminal = {
  SURFACE: null,
  ACCEPT: null,
  SNOOZE: null,
  DISMISS: null,
  EXPIRE: null,
} as const

export const recommendationMachine = defineMachine<
  RecommendationState,
  RecommendationCommand,
  RecommendationEvent,
  RecommendationGuardContext
>({
  name: 'Recommendation',
  initial: 'proposed',
  states: RECOMMENDATION_STATES,
  commands: RECOMMENDATION_COMMANDS,
  transitions: {
    proposed: {
      SURFACE: surfaced,
      // Nothing the user never saw can be accepted, snoozed, or dismissed by them.
      ACCEPT: null,
      SNOOZE: null,
      DISMISS: null,
      EXPIRE: expired,
    },
    surfaced: {
      SURFACE: null,
      ACCEPT: { to: 'accepted', events: ['insights.recommendation.accepted@1'] },
      SNOOZE: { to: 'snoozed', events: ['insights.recommendation.snoozed@1'] },
      DISMISS: dismissed,
      EXPIRE: expired,
    },
    snoozed: {
      // Re-surfacing is the point of snoozing; it re-enters the same state the AGR
      // denominator counts, and `surfacedAt` moves with it.
      SURFACE: surfaced,
      ACCEPT: null,
      SNOOZE: null,
      DISMISS: dismissed,
      EXPIRE: expired,
    },
    accepted: terminal,
    dismissed: terminal,
    expired: terminal,
  },
})

import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Decision lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `draft→open` (COMMIT_OPTIONS) · `open→decided` (DECIDE) · `decided→outcome_pending`
 * (auto at the `review_by` date) · `outcome_pending→closed` (RECORD_OUTCOME) ·
 * `*→abandoned`.
 *
 * **Event naming.** The doc 02 §7 catalog lists `decision.decided@1` (event 36), which is
 * two segments and therefore violates the C5 grammar `context.entity.verb_past@version`.
 * C5 corrected exactly this defect elsewhere — 06 §8's `capture.created` became
 * `capture.item.created@1` — so the same repair is applied here: context `decision`,
 * entity `decision`. `decision.outcome.recorded@1` (event 37) was already well formed and
 * is used verbatim.
 */

export const DECISION_STATES = [
  'draft',
  'open',
  'decided',
  'outcome_pending',
  'closed',
  'abandoned',
] as const
export type DecisionState = (typeof DECISION_STATES)[number]

export const DECISION_COMMANDS = [
  'COMMIT_OPTIONS',
  'DECIDE',
  'REVIEW_DUE',
  'RECORD_OUTCOME',
  'ABANDON',
] as const
export type DecisionCommand = (typeof DECISION_COMMANDS)[number]

export const DECISION_EVENTS = [
  'decision.decision.opened@1',
  'decision.decision.decided@1',
  'decision.outcome.requested@1',
  'decision.outcome.recorded@1',
  'decision.decision.abandoned@1',
] as const
export type DecisionEvent = (typeof DECISION_EVENTS)[number]

export interface DecisionGuardContext {
  readonly nowMs: number
  /** `Decision.reviewByAt` as epoch ms; `null` when the user set no review date. */
  readonly reviewByAtMs: number | null
}

/**
 * The sweep that drives `decided→outcome_pending` runs on a schedule and sees every
 * decided decision. Without this guard it would drag all of them into `outcome_pending`
 * on its first pass, and the follow-up nudge (`insights.flag.raised@1`, kind
 * `decision_review_due`) would fire months early — which teaches the user to ignore it.
 */
const reviewDateReached = defineGuard<DecisionGuardContext>(
  'reviewDateReached',
  'the review-by date has not arrived yet',
  (context) => context.reviewByAtMs !== null && context.nowMs >= context.reviewByAtMs,
)

const abandoned = { to: 'abandoned', events: ['decision.decision.abandoned@1'] } as const

export const decisionMachine = defineMachine<
  DecisionState,
  DecisionCommand,
  DecisionEvent,
  DecisionGuardContext
>({
  name: 'Decision',
  initial: 'draft',
  states: DECISION_STATES,
  commands: DECISION_COMMANDS,
  transitions: {
    draft: {
      COMMIT_OPTIONS: { to: 'open', events: ['decision.decision.opened@1'] },
      DECIDE: null,
      REVIEW_DUE: null,
      RECORD_OUTCOME: null,
      ABANDON: abandoned,
    },
    open: {
      COMMIT_OPTIONS: null,
      DECIDE: { to: 'decided', events: ['decision.decision.decided@1'] },
      REVIEW_DUE: null,
      RECORD_OUTCOME: null,
      ABANDON: abandoned,
    },
    decided: {
      COMMIT_OPTIONS: null,
      DECIDE: null,
      REVIEW_DUE: {
        to: 'outcome_pending',
        events: ['decision.outcome.requested@1'],
        guard: reviewDateReached,
      },
      RECORD_OUTCOME: null,
      ABANDON: abandoned,
    },
    outcome_pending: {
      COMMIT_OPTIONS: null,
      DECIDE: null,
      REVIEW_DUE: null,
      RECORD_OUTCOME: { to: 'closed', events: ['decision.outcome.recorded@1'] },
      ABANDON: abandoned,
    },
    closed: {
      COMMIT_OPTIONS: null,
      DECIDE: null,
      REVIEW_DUE: null,
      RECORD_OUTCOME: null,
      ABANDON: null,
    },
    abandoned: {
      COMMIT_OPTIONS: null,
      DECIDE: null,
      REVIEW_DUE: null,
      RECORD_OUTCOME: null,
      ABANDON: null,
    },
  },
})

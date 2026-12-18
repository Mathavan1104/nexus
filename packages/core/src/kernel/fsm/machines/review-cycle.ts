import { defineGuard, defineMachine } from '../machine.ts'

/**
 * ReviewCycle lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `scheduled→in_progress` (BEGIN) · `in_progress→completed` (FINISH) ·
 * `scheduled→skipped` (nightly expiry).
 *
 * The missing transition is the interesting one: there is no path from `scheduled` back to
 * `scheduled`, and no "overdue" state. A missed evening review is **skipped, never
 * nagged** (product principle 7) — the machine has no way to express a reminder because
 * the product has no intention of sending one.
 */

export const REVIEW_CYCLE_STATES = [
  'scheduled',
  'in_progress',
  'completed',
  'skipped',
] as const
export type ReviewCycleState = (typeof REVIEW_CYCLE_STATES)[number]

export const REVIEW_CYCLE_COMMANDS = ['BEGIN', 'FINISH', 'EXPIRE'] as const
export type ReviewCycleCommand = (typeof REVIEW_CYCLE_COMMANDS)[number]

export const REVIEW_CYCLE_EVENTS = [
  'insights.review_cycle.started@1',
  'insights.review_cycle.completed@1',
  'insights.review_cycle.skipped@1',
] as const
export type ReviewCycleEvent = (typeof REVIEW_CYCLE_EVENTS)[number]

export interface ReviewCycleGuardContext {
  readonly nowMs: number
  /** End of the window in which this cycle could still be started, as epoch ms. */
  readonly windowClosesAtMs: number
}

/**
 * Guards the nightly sweep against skipping a cycle whose window is still open — the
 * failure mode is a review that vanishes from the user's evening while they are still in
 * it, which reads as data loss even though nothing was lost.
 */
const reviewWindowClosed = defineGuard<ReviewCycleGuardContext>(
  'reviewWindowClosed',
  'the review window is still open',
  (context) => context.nowMs >= context.windowClosesAtMs,
)

export const reviewCycleMachine = defineMachine<
  ReviewCycleState,
  ReviewCycleCommand,
  ReviewCycleEvent,
  ReviewCycleGuardContext
>({
  name: 'ReviewCycle',
  initial: 'scheduled',
  states: REVIEW_CYCLE_STATES,
  commands: REVIEW_CYCLE_COMMANDS,
  transitions: {
    scheduled: {
      BEGIN: { to: 'in_progress', events: ['insights.review_cycle.started@1'] },
      FINISH: null,
      EXPIRE: {
        to: 'skipped',
        events: ['insights.review_cycle.skipped@1'],
        guard: reviewWindowClosed,
      },
    },
    in_progress: {
      BEGIN: null,
      FINISH: { to: 'completed', events: ['insights.review_cycle.completed@1'] },
      // A cycle the user actually opened is never skipped out from under them, however
      // long they leave it sitting.
      EXPIRE: null,
    },
    completed: { BEGIN: null, FINISH: null, EXPIRE: null },
    skipped: { BEGIN: null, FINISH: null, EXPIRE: null },
  },
})

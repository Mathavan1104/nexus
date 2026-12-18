import { JOB_STATUSES, type JobStatus } from '../../jobs/types.ts'
import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Job lifecycle (ADR-005, doc 02 §8; states fixed by CONTRACTS C4).
 *
 * The state set is imported from `kernel/jobs/types.ts` rather than restated — one list,
 * one CHECK constraint, one union type, as C4 requires.
 *
 * **Why `claimed` is not a state.** 03 proposed it; C4 dropped it. The claim is a single
 * `UPDATE … WHERE status='pending' RETURNING` under SQLite's writer lock, so `pending →
 * running` happens atomically and `claimed` is never observable. A state no observer can
 * ever see is a state that only exists to be wrong.
 *
 * `dead` was likewise renamed `quarantined`, matching 02 §8's poison-job handling and the
 * AgentRun machine — the Inspector shows one dead-letter concept, not two.
 */

export type JobState = JobStatus
export const JOB_STATES = JOB_STATUSES

export const JOB_COMMANDS = [
  'CLAIM',
  'SUCCEED',
  'FAIL',
  'RETRY',
  'QUARANTINE',
  'REQUEUE',
  'CANCEL',
] as const
export type JobCommand = (typeof JOB_COMMANDS)[number]

export const JOB_EVENTS = [
  'system.job.started@1',
  'system.job.succeeded@1',
  'system.job.failed@1',
  'system.job.retried@1',
  'system.job.quarantined@1',
  'system.job.requeued@1',
  'system.job.cancelled@1',
] as const
export type JobEvent = (typeof JOB_EVENTS)[number]

/** Named `JobGuardContext` because `JobContext` is already the handler-facing type. */
export interface JobGuardContext {
  /** Incremented at claim time, so a crashed attempt has already been counted. */
  readonly attempts: number
  readonly maxAttempts: number
}

const attemptsRemain = defineGuard<JobGuardContext>(
  'attemptsRemain',
  'the job has used all of its attempts — it quarantines instead of retrying',
  (context) => context.attempts < context.maxAttempts,
)

const attemptsExhausted = defineGuard<JobGuardContext>(
  'attemptsExhausted',
  'the job still has attempts left — retry it before quarantining',
  (context) => context.attempts >= context.maxAttempts,
)

const cancelled = { to: 'cancelled', events: ['system.job.cancelled@1'] } as const

export const jobMachine = defineMachine<JobState, JobCommand, JobEvent, JobGuardContext>({
  name: 'Job',
  initial: 'pending',
  states: JOB_STATES,
  commands: JOB_COMMANDS,
  transitions: {
    pending: {
      CLAIM: { to: 'running', events: ['system.job.started@1'] },
      SUCCEED: null,
      FAIL: null,
      RETRY: null,
      QUARANTINE: null,
      REQUEUE: null,
      CANCEL: cancelled,
    },
    running: {
      CLAIM: null,
      SUCCEED: { to: 'succeeded', events: ['system.job.succeeded@1'] },
      FAIL: { to: 'failed', events: ['system.job.failed@1'] },
      RETRY: null,
      // Unguarded, unlike the `failed` path: 02 §8 quarantines a payload that fails Zod
      // parsing *immediately*. A deterministic failure will fail identically five more
      // times, so burning the retry budget on it only delays the dead-letter by an hour.
      QUARANTINE: { to: 'quarantined', events: ['system.job.quarantined@1'] },
      REQUEUE: null,
      CANCEL: cancelled,
    },
    // `failed` is a decision point, not an outcome: the runner immediately either
    // reschedules with backoff or dead-letters. Keeping it a real state means every
    // attempt's failure is visible in the Inspector rather than inferred from a gap.
    failed: {
      CLAIM: null,
      SUCCEED: null,
      FAIL: null,
      RETRY: { to: 'pending', events: ['system.job.retried@1'], guard: attemptsRemain },
      QUARANTINE: {
        to: 'quarantined',
        events: ['system.job.quarantined@1'],
        guard: attemptsExhausted,
      },
      REQUEUE: null,
      CANCEL: cancelled,
    },
    // Dead-letter, manually retryable from the Inspector with attempts reset (02 §8).
    quarantined: {
      CLAIM: null,
      SUCCEED: null,
      FAIL: null,
      RETRY: null,
      QUARANTINE: null,
      REQUEUE: { to: 'pending', events: ['system.job.requeued@1'] },
      CANCEL: cancelled,
    },
    succeeded: {
      CLAIM: null,
      SUCCEED: null,
      FAIL: null,
      RETRY: null,
      QUARANTINE: null,
      REQUEUE: null,
      CANCEL: null,
    },
    cancelled: {
      CLAIM: null,
      SUCCEED: null,
      FAIL: null,
      RETRY: null,
      QUARANTINE: null,
      REQUEUE: null,
      CANCEL: null,
    },
  },
})

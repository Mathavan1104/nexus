import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Task lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `backlog→planned` · `planned→active` · `planned/active→blocked` (auto on dependency) ·
 * `blocked→planned` (auto on dependency completion) · `active→review` ·
 * `active/review→done` · `*→dropped`.
 *
 * **Per-verb events, not a generic `task.transitioned`.** C5 rejected 06 §8's proposal to
 * collapse these into one event carrying `{from, to, cause}`, and the reason is load
 * bearing here: consumers subscribe to *meaning*. The enrichment job cares about
 * `completed` and must not wake for every `backlog→planned` edit, and 02 §6's
 * cascade-unblock worked example subscribes to `execution.task.completed@1` with a payload
 * (`{taskId, projectId, goalIds, ...}`) that a generic transition event cannot carry.
 *
 * `execution.task.created@1` is deliberately absent: creation is not a transition, so the
 * repository emits it alongside the INSERT rather than the machine emitting it here.
 */

export const TASK_STATES = [
  'backlog',
  'planned',
  'active',
  'blocked',
  'review',
  'done',
  'dropped',
] as const
export type TaskState = (typeof TASK_STATES)[number]

export const TASK_COMMANDS = [
  'PLAN',
  'START',
  'BLOCK',
  'UNBLOCK',
  'SUBMIT',
  'COMPLETE',
  'DROP',
] as const
export type TaskCommand = (typeof TASK_COMMANDS)[number]

export const TASK_EVENTS = [
  'execution.task.planned@1',
  'execution.task.started@1',
  'execution.task.blocked@1',
  'execution.task.unblocked@1',
  'execution.task.submitted@1',
  'execution.task.completed@1',
  'execution.task.dropped@1',
] as const
export type TaskEvent = (typeof TASK_EVENTS)[number]

/**
 * `openBlockerCount` = rows in `task_dependency` for this task whose blocking task is not
 * yet `done`/`dropped`. Both guards read it, which is what keeps BLOCK and UNBLOCK from
 * disagreeing about the same fact.
 */
export interface TaskGuardContext {
  readonly openBlockerCount: number
}

const hasOpenBlockers = defineGuard<TaskGuardContext>(
  'hasOpenBlockers',
  'nothing is blocking this task, so it cannot be marked blocked',
  (context) => context.openBlockerCount > 0,
)

/**
 * 02 §6's cascade-unblock fires per completed dependency. Without this guard, a task
 * blocked by three dependencies would unblock when the *first* one completed — the exact
 * bug that makes a dependency graph worse than no dependency graph.
 */
const allBlockersCleared = defineGuard<TaskGuardContext>(
  'allBlockersCleared',
  'other dependencies are still open',
  (context) => context.openBlockerCount === 0,
)

const dropped = { to: 'dropped', events: ['execution.task.dropped@1'] } as const
const blocked = {
  to: 'blocked',
  events: ['execution.task.blocked@1'],
  guard: hasOpenBlockers,
} as const
const completed = { to: 'done', events: ['execution.task.completed@1'] } as const

export const taskMachine = defineMachine<TaskState, TaskCommand, TaskEvent, TaskGuardContext>({
  name: 'Task',
  initial: 'backlog',
  states: TASK_STATES,
  commands: TASK_COMMANDS,
  transitions: {
    backlog: {
      PLAN: { to: 'planned', events: ['execution.task.planned@1'] },
      START: null,
      BLOCK: null,
      UNBLOCK: null,
      SUBMIT: null,
      COMPLETE: null,
      DROP: dropped,
    },
    planned: {
      PLAN: null,
      START: { to: 'active', events: ['execution.task.started@1'] },
      BLOCK: blocked,
      UNBLOCK: null,
      SUBMIT: null,
      COMPLETE: null,
      DROP: dropped,
    },
    active: {
      PLAN: null,
      START: null,
      BLOCK: blocked,
      UNBLOCK: null,
      SUBMIT: { to: 'review', events: ['execution.task.submitted@1'] },
      COMPLETE: completed,
      DROP: dropped,
    },
    blocked: {
      PLAN: null,
      START: null,
      BLOCK: null,
      // Returns to `planned`, not to whatever it was before: the FSM stores one status
      // column and no history, and re-planning is the honest thing to ask of the user
      // after an interruption long enough to have been modelled as a dependency.
      UNBLOCK: {
        to: 'planned',
        events: ['execution.task.unblocked@1'],
        guard: allBlockersCleared,
      },
      SUBMIT: null,
      COMPLETE: null,
      DROP: dropped,
    },
    review: {
      PLAN: null,
      START: null,
      BLOCK: null,
      UNBLOCK: null,
      SUBMIT: null,
      COMPLETE: completed,
      DROP: dropped,
    },
    done: {
      PLAN: null,
      START: null,
      BLOCK: null,
      UNBLOCK: null,
      SUBMIT: null,
      COMPLETE: null,
      DROP: null,
    },
    dropped: {
      PLAN: null,
      START: null,
      BLOCK: null,
      UNBLOCK: null,
      SUBMIT: null,
      COMPLETE: null,
      DROP: null,
    },
  },
})

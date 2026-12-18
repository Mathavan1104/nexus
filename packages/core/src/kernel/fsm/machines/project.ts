import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Project lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `proposed→active` (ACCEPT — e.g. accepting a Planner proposal) · `active⇄paused` ·
 * `active→done` (guard: no open tasks) · `*→cancelled`.
 */

export const PROJECT_STATES = ['proposed', 'active', 'paused', 'done', 'cancelled'] as const
export type ProjectState = (typeof PROJECT_STATES)[number]

export const PROJECT_COMMANDS = ['ACCEPT', 'PAUSE', 'RESUME', 'COMPLETE', 'CANCEL'] as const
export type ProjectCommand = (typeof PROJECT_COMMANDS)[number]

export const PROJECT_EVENTS = [
  'execution.project.activated@1',
  'execution.project.paused@1',
  'execution.project.resumed@1',
  'execution.project.completed@1',
  'execution.project.cancelled@1',
] as const
export type ProjectEvent = (typeof PROJECT_EVENTS)[number]

/** `openTaskCount` = tasks on this project in any state other than `done`/`dropped`. */
export interface ProjectGuardContext {
  readonly openTaskCount: number
}

const noOpenTasks = defineGuard<ProjectGuardContext>(
  'noOpenTasks',
  'the project still has open tasks — drop or complete them first',
  (context) => context.openTaskCount === 0,
)

export const projectMachine = defineMachine<
  ProjectState,
  ProjectCommand,
  ProjectEvent,
  ProjectGuardContext
>({
  name: 'Project',
  initial: 'proposed',
  states: PROJECT_STATES,
  commands: PROJECT_COMMANDS,
  transitions: {
    proposed: {
      ACCEPT: { to: 'active', events: ['execution.project.activated@1'] },
      PAUSE: null,
      RESUME: null,
      COMPLETE: null,
      CANCEL: { to: 'cancelled', events: ['execution.project.cancelled@1'] },
    },
    active: {
      ACCEPT: null,
      PAUSE: { to: 'paused', events: ['execution.project.paused@1'] },
      RESUME: null,
      COMPLETE: {
        to: 'done',
        events: ['execution.project.completed@1'],
        guard: noOpenTasks,
      },
      CANCEL: { to: 'cancelled', events: ['execution.project.cancelled@1'] },
    },
    paused: {
      ACCEPT: null,
      PAUSE: null,
      RESUME: { to: 'active', events: ['execution.project.resumed@1'] },
      // Completing straight from `paused` would skip the "is this actually finished?"
      // moment that resuming forces. 02 §10 lists only active→done; we do not widen it.
      COMPLETE: null,
      CANCEL: { to: 'cancelled', events: ['execution.project.cancelled@1'] },
    },
    done: { ACCEPT: null, PAUSE: null, RESUME: null, COMPLETE: null, CANCEL: null },
    cancelled: { ACCEPT: null, PAUSE: null, RESUME: null, COMPLETE: null, CANCEL: null },
  },
})

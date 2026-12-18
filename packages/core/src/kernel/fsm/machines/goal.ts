import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Goal lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `draft→active` · `active⇄paused` · `active→achieved` (guard: all projects terminal) ·
 * `*→abandoned`.
 */

export const GOAL_STATES = ['draft', 'active', 'paused', 'achieved', 'abandoned'] as const
export type GoalState = (typeof GOAL_STATES)[number]

export const GOAL_COMMANDS = ['ACTIVATE', 'PAUSE', 'RESUME', 'ACHIEVE', 'ABANDON'] as const
export type GoalCommand = (typeof GOAL_COMMANDS)[number]

export const GOAL_EVENTS = [
  'execution.goal.activated@1',
  'execution.goal.paused@1',
  'execution.goal.resumed@1',
  'execution.goal.achieved@1',
  'execution.goal.abandoned@1',
] as const
export type GoalEvent = (typeof GOAL_EVENTS)[number]

/**
 * `openProjectCount` counts this goal's projects that are neither `done` nor `cancelled`.
 * The caller resolves it — the FSM stays pure, which is what makes it testable without a
 * database (boundaries.js: core knows nothing about storage).
 */
export interface GoalGuardContext {
  readonly openProjectCount: number
}

const allProjectsTerminal = defineGuard<GoalGuardContext>(
  'allProjectsTerminal',
  'every project under this goal must be done or cancelled first',
  (context) => context.openProjectCount === 0,
)

export const goalMachine = defineMachine<GoalState, GoalCommand, GoalEvent, GoalGuardContext>({
  name: 'Goal',
  initial: 'draft',
  states: GOAL_STATES,
  commands: GOAL_COMMANDS,
  transitions: {
    draft: {
      ACTIVATE: { to: 'active', events: ['execution.goal.activated@1'] },
      PAUSE: null,
      RESUME: null,
      // A draft goal cannot be achieved: there is nothing to have achieved yet, and
      // allowing it would let the "goals achieved" metric count wishes.
      ACHIEVE: null,
      ABANDON: { to: 'abandoned', events: ['execution.goal.abandoned@1'] },
    },
    active: {
      ACTIVATE: null,
      PAUSE: { to: 'paused', events: ['execution.goal.paused@1'] },
      RESUME: null,
      ACHIEVE: {
        to: 'achieved',
        events: ['execution.goal.achieved@1'],
        guard: allProjectsTerminal,
      },
      ABANDON: { to: 'abandoned', events: ['execution.goal.abandoned@1'] },
    },
    paused: {
      ACTIVATE: null,
      PAUSE: null,
      RESUME: { to: 'active', events: ['execution.goal.resumed@1'] },
      ACHIEVE: null,
      ABANDON: { to: 'abandoned', events: ['execution.goal.abandoned@1'] },
    },
    achieved: { ACTIVATE: null, PAUSE: null, RESUME: null, ACHIEVE: null, ABANDON: null },
    abandoned: { ACTIVATE: null, PAUSE: null, RESUME: null, ACHIEVE: null, ABANDON: null },
  },
})

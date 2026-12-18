import { defineMachine, type NoContext } from '../machine.ts'

/**
 * Habit lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `draft→active` · `active⇄paused` · `*→retired`.
 *
 * Streak state is data, not FSM state — 02 §10 is explicit about this. A broken streak
 * emits `health.habit.streak_broken@1` from the streak job and leaves the habit `active`,
 * because a habit you missed on Tuesday is still a habit you have.
 */

export const HABIT_STATES = ['draft', 'active', 'paused', 'retired'] as const
export type HabitState = (typeof HABIT_STATES)[number]

export const HABIT_COMMANDS = ['ACTIVATE', 'PAUSE', 'RESUME', 'RETIRE'] as const
export type HabitCommand = (typeof HABIT_COMMANDS)[number]

export const HABIT_EVENTS = [
  'health.habit.activated@1',
  'health.habit.paused@1',
  'health.habit.resumed@1',
  'health.habit.retired@1',
] as const
export type HabitEvent = (typeof HABIT_EVENTS)[number]

const retired = { to: 'retired', events: ['health.habit.retired@1'] } as const

export const habitMachine = defineMachine<HabitState, HabitCommand, HabitEvent, NoContext>({
  name: 'Habit',
  initial: 'draft',
  states: HABIT_STATES,
  commands: HABIT_COMMANDS,
  transitions: {
    draft: {
      ACTIVATE: { to: 'active', events: ['health.habit.activated@1'] },
      PAUSE: null,
      RESUME: null,
      RETIRE: retired,
    },
    active: {
      ACTIVATE: null,
      PAUSE: { to: 'paused', events: ['health.habit.paused@1'] },
      RESUME: null,
      RETIRE: retired,
    },
    paused: {
      ACTIVATE: null,
      PAUSE: null,
      RESUME: { to: 'active', events: ['health.habit.resumed@1'] },
      RETIRE: retired,
    },
    retired: { ACTIVATE: null, PAUSE: null, RESUME: null, RETIRE: null },
  },
})

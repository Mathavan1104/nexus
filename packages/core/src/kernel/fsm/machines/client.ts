import { defineMachine, type NoContext } from '../machine.ts'

/**
 * Client lifecycle (states fixed by CONTRACTS C4, which 02 §10 omitted).
 *
 * Transitions follow the schema's own note (06 §5.7): activate / mark_dormant /
 * reactivate / mark_churned.
 *
 * `dormant` and `churned` are deliberately different states rather than one "inactive"
 * word. The cadence scan that produces the "Northgate has gone quiet" nudge keys off
 * `dormant`; churned clients are excluded from it, because prompting the user to reach out
 * to someone who fired them is worse than saying nothing.
 */

export const CLIENT_STATES = ['lead', 'active', 'dormant', 'churned'] as const
export type ClientState = (typeof CLIENT_STATES)[number]

export const CLIENT_COMMANDS = [
  'ACTIVATE',
  'MARK_DORMANT',
  'REACTIVATE',
  'MARK_CHURNED',
] as const
export type ClientCommand = (typeof CLIENT_COMMANDS)[number]

export const CLIENT_EVENTS = [
  'business.client.activated@1',
  'business.client.marked_dormant@1',
  'business.client.reactivated@1',
  'business.client.churned@1',
] as const
export type ClientEvent = (typeof CLIENT_EVENTS)[number]

const churned = { to: 'churned', events: ['business.client.churned@1'] } as const

export const clientMachine = defineMachine<ClientState, ClientCommand, ClientEvent, NoContext>({
  name: 'Client',
  initial: 'lead',
  states: CLIENT_STATES,
  commands: CLIENT_COMMANDS,
  transitions: {
    lead: {
      ACTIVATE: { to: 'active', events: ['business.client.activated@1'] },
      MARK_DORMANT: null,
      REACTIVATE: null,
      // A lead that goes nowhere is churned, not dormant: it was never warm enough to
      // have gone quiet.
      MARK_CHURNED: churned,
    },
    active: {
      ACTIVATE: null,
      MARK_DORMANT: { to: 'dormant', events: ['business.client.marked_dormant@1'] },
      REACTIVATE: null,
      MARK_CHURNED: churned,
    },
    dormant: {
      ACTIVATE: null,
      MARK_DORMANT: null,
      REACTIVATE: { to: 'active', events: ['business.client.reactivated@1'] },
      MARK_CHURNED: churned,
    },
    churned: {
      ACTIVATE: null,
      MARK_DORMANT: null,
      REACTIVATE: null,
      MARK_CHURNED: null,
    },
  },
})

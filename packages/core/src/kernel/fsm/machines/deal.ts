import { defineMachine, type NoContext } from '../machine.ts'

/**
 * Deal pipeline (states fixed by CONTRACTS C4, which 02 §10 omitted).
 *
 * C4 settles the naming: the pipeline entity is **`Deal`**, not `Lead` (03 §3.6 was the
 * lone dissenter). `Lead` survives only as the first stage of `Client`, and as this
 * machine's first stage.
 *
 * **The one machine that keeps a generic transition event.** Everywhere else C5 insists on
 * per-verb events, and the Task machine documents why. `business.deal.stage_changed@1`
 * (02 §7 event 26) is canonical precisely because pipeline *movement itself* is the
 * meaning here — forecast and velocity consumers want every hop with `{from, to,
 * valueMinor, currency}`. `won` and `lost` additionally emit their own events, because
 * revenue recognition and win-rate consumers must not have to re-derive terminality from
 * a state tuple.
 *
 * Money in those payloads is `valueMinor` + `currency` — integer minor units per C2.
 * Never a float, and never micro-USD: that unit is for LLM cost only.
 */

export const DEAL_STATES = [
  'lead',
  'qualify',
  'propose',
  'negotiate',
  'won',
  'lost',
] as const
export type DealState = (typeof DEAL_STATES)[number]

export const DEAL_COMMANDS = ['QUALIFY', 'PROPOSE', 'NEGOTIATE', 'WIN', 'LOSE'] as const
export type DealCommand = (typeof DEAL_COMMANDS)[number]

export const DEAL_EVENTS = [
  'business.deal.stage_changed@1',
  'business.deal.won@1',
  'business.deal.lost@1',
] as const
export type DealEvent = (typeof DEAL_EVENTS)[number]

const won = {
  to: 'won',
  events: ['business.deal.stage_changed@1', 'business.deal.won@1'],
} as const
const lost = {
  to: 'lost',
  events: ['business.deal.stage_changed@1', 'business.deal.lost@1'],
} as const

export const dealMachine = defineMachine<DealState, DealCommand, DealEvent, NoContext>({
  name: 'Deal',
  initial: 'lead',
  states: DEAL_STATES,
  commands: DEAL_COMMANDS,
  transitions: {
    lead: {
      QUALIFY: { to: 'qualify', events: ['business.deal.stage_changed@1'] },
      PROPOSE: null,
      NEGOTIATE: null,
      // An unqualified lead cannot be won: allowing it would let the pipeline report a
      // conversion for a deal that never had a stage history to learn from, which is
      // exactly the data the Brier calibration record needs (04 §6).
      WIN: null,
      LOSE: lost,
    },
    qualify: {
      QUALIFY: null,
      PROPOSE: { to: 'propose', events: ['business.deal.stage_changed@1'] },
      NEGOTIATE: null,
      WIN: null,
      LOSE: lost,
    },
    propose: {
      QUALIFY: null,
      PROPOSE: null,
      NEGOTIATE: { to: 'negotiate', events: ['business.deal.stage_changed@1'] },
      // A proposal accepted as written skips negotiation — common, and losing that path
      // would force the user to fake a stage.
      WIN: won,
      LOSE: lost,
    },
    negotiate: {
      QUALIFY: null,
      PROPOSE: null,
      NEGOTIATE: null,
      WIN: won,
      LOSE: lost,
    },
    won: { QUALIFY: null, PROPOSE: null, NEGOTIATE: null, WIN: null, LOSE: null },
    lost: { QUALIFY: null, PROPOSE: null, NEGOTIATE: null, WIN: null, LOSE: null },
  },
})

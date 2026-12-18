import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Briefing lifecycle (doc 02 §10, states fixed by CONTRACTS C4).
 *
 * `scheduled→assembling` (job start) · `assembling→narrating` (floor complete, online and
 * within budget) · `assembling→ready` (floor complete, offline — narration skipped) ·
 * `narrating→ready` (narration done **or** failed) · `ready→viewed` (OPEN) ·
 * `viewed→archived` (nightly job).
 *
 * **`assembling` and `narrating` are distinct because of ADR-019.** The algorithmic floor
 * is a renderable briefing on its own; narration is a refinement layered on top. Splitting
 * the states is what lets an offline morning still produce a briefing instead of an error,
 * and it is why `narrating→ready` fires on narration *failure* too — a failed narration
 * degrades the briefing, it does not fail it.
 */

export const BRIEFING_STATES = [
  'scheduled',
  'assembling',
  'narrating',
  'ready',
  'viewed',
  'archived',
] as const
export type BriefingState = (typeof BRIEFING_STATES)[number]

export const BRIEFING_COMMANDS = [
  'BEGIN_ASSEMBLY',
  'BEGIN_NARRATION',
  'COMPLETE_WITHOUT_NARRATION',
  'COMPLETE_NARRATION',
  'OPEN',
  'ARCHIVE',
] as const
export type BriefingCommand = (typeof BRIEFING_COMMANDS)[number]

/**
 * `insights.briefing.ready@1` is taken verbatim from the doc 02 §7 catalog (event 44).
 * It is the one name here that reads as an adjective rather than a past-tense verb;
 * C5 makes 02 §7 canonical and did not correct it, so neither do we.
 */
export const BRIEFING_EVENTS = [
  'insights.briefing.started@1',
  'insights.briefing.narration_started@1',
  'insights.briefing.ready@1',
  'insights.briefing.viewed@1',
  'insights.briefing.archived@1',
] as const
export type BriefingEvent = (typeof BRIEFING_EVENTS)[number]

/**
 * Narration is the only part of a briefing that costs money and needs the network.
 * `withinBudget` is the C7 reservation check, already performed by the caller — the FSM
 * takes the answer, never the ledger.
 */
export interface BriefingGuardContext {
  readonly online: boolean
  readonly withinBudget: boolean
}

const narrationAvailable = defineGuard<BriefingGuardContext>(
  'narrationAvailable',
  'narration needs the network and remaining budget — the floor briefing ships without it (ADR-019)',
  (context) => context.online && context.withinBudget,
)

const ready = { to: 'ready', events: ['insights.briefing.ready@1'] } as const

export const briefingMachine = defineMachine<
  BriefingState,
  BriefingCommand,
  BriefingEvent,
  BriefingGuardContext
>({
  name: 'Briefing',
  initial: 'scheduled',
  states: BRIEFING_STATES,
  commands: BRIEFING_COMMANDS,
  transitions: {
    scheduled: {
      BEGIN_ASSEMBLY: { to: 'assembling', events: ['insights.briefing.started@1'] },
      BEGIN_NARRATION: null,
      COMPLETE_WITHOUT_NARRATION: null,
      COMPLETE_NARRATION: null,
      OPEN: null,
      ARCHIVE: null,
    },
    assembling: {
      BEGIN_ASSEMBLY: null,
      BEGIN_NARRATION: {
        to: 'narrating',
        events: ['insights.briefing.narration_started@1'],
        guard: narrationAvailable,
      },
      COMPLETE_WITHOUT_NARRATION: ready,
      COMPLETE_NARRATION: null,
      OPEN: null,
      ARCHIVE: null,
    },
    narrating: {
      BEGIN_ASSEMBLY: null,
      BEGIN_NARRATION: null,
      COMPLETE_WITHOUT_NARRATION: null,
      // Unguarded on purpose: this fires whether narration succeeded or threw.
      COMPLETE_NARRATION: ready,
      OPEN: null,
      ARCHIVE: null,
    },
    ready: {
      BEGIN_ASSEMBLY: null,
      BEGIN_NARRATION: null,
      COMPLETE_WITHOUT_NARRATION: null,
      COMPLETE_NARRATION: null,
      OPEN: { to: 'viewed', events: ['insights.briefing.viewed@1'] },
      ARCHIVE: null,
    },
    viewed: {
      BEGIN_ASSEMBLY: null,
      BEGIN_NARRATION: null,
      COMPLETE_WITHOUT_NARRATION: null,
      COMPLETE_NARRATION: null,
      OPEN: null,
      ARCHIVE: { to: 'archived', events: ['insights.briefing.archived@1'] },
    },
    archived: {
      BEGIN_ASSEMBLY: null,
      BEGIN_NARRATION: null,
      COMPLETE_WITHOUT_NARRATION: null,
      COMPLETE_NARRATION: null,
      OPEN: null,
      ARCHIVE: null,
    },
  },
})

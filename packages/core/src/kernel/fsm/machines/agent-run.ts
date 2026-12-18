import { defineGuard, defineMachine } from '../machine.ts'

/**
 * AgentRun lifecycle (doc 02 §10 + the CONTRACTS C4 amendment).
 *
 * `pending→running` (CLAIM by Cortex) · `running→waiting_approval` (GATE) ·
 * `waiting_approval→running` (gate resolved, approved or rejected-and-continue) ·
 * `running→completed` · `running→failed` (error / budget exceeded / timeout) ·
 * `pending|running|waiting_approval→cancelled` · `→quarantined`.
 *
 * **Two vocabulary reconciliations, both from C4.**
 *
 * 1. `quarantined` exists because 05 §7.2 stops auto-resuming a run once `resume_count`
 *    reaches 3, and 02 §10's set had nowhere to put that. Doc 05 calls it `poisoned`;
 *    C4 renames it `quarantined` to match ADR-005's poison-job handling, so the Inspector
 *    shows one concept rather than two.
 * 2. Doc 05 also names `expired` (approval gate timed out) and `budget_exceeded` as run
 *    statuses. C4's set has neither, and 02 §10 explicitly routes BUDGET_EXCEEDED to
 *    `failed`. So a gate that expires fails the run — salvage (05 §7.3) still applies,
 *    since it keys off "terminal but unsuccessful", not off a particular status.
 *
 * The state word is `completed`, never `succeeded` (C4: "02's word wins").
 */

export const AGENT_RUN_STATES = [
  'pending',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
  'quarantined',
] as const
export type AgentRunState = (typeof AGENT_RUN_STATES)[number]

export const AGENT_RUN_COMMANDS = [
  'CLAIM',
  'GATE',
  'RESOLVE_GATE',
  'FINISH',
  'FAIL',
  'CANCEL',
  'QUARANTINE',
] as const
export type AgentRunCommand = (typeof AGENT_RUN_COMMANDS)[number]

/**
 * `agents.approval.requested@1` / `agents.approval.resolved@1` are the C5-corrected names
 * for what 05 §1.2 called `agent.run.waiting_approval` and `agent.approval.granted`.
 * Per-node progress is deliberately not here: 05's `agent.node.completed` is an
 * `agent_step` row plus a notification (C10), not a domain event, or the store fills with
 * intra-run chatter nobody subscribes to.
 */
export const AGENT_RUN_EVENTS = [
  'agents.run.started@1',
  'agents.approval.requested@1',
  'agents.approval.resolved@1',
  'agents.run.completed@1',
  'agents.run.failed@1',
  'agents.run.cancelled@1',
  'agents.run.quarantined@1',
] as const
export type AgentRunEvent = (typeof AGENT_RUN_EVENTS)[number]

/** 05 §7.2: interrupted runs increment `resume_count`; three is the poison threshold. */
export const MAX_RESUME_COUNT = 3

export interface AgentRunGuardContext {
  readonly resumeCount: number
}

const resumeBudgetExhausted = defineGuard<AgentRunGuardContext>(
  'resumeBudgetExhausted',
  `a run is only quarantined once it has been resumed ${String(MAX_RESUME_COUNT)} times (05 §7.2)`,
  (context) => context.resumeCount >= MAX_RESUME_COUNT,
)

const cancelled = { to: 'cancelled', events: ['agents.run.cancelled@1'] } as const
const quarantined = {
  to: 'quarantined',
  events: ['agents.run.quarantined@1'],
  guard: resumeBudgetExhausted,
} as const

export const agentRunMachine = defineMachine<
  AgentRunState,
  AgentRunCommand,
  AgentRunEvent,
  AgentRunGuardContext
>({
  name: 'AgentRun',
  initial: 'pending',
  states: AGENT_RUN_STATES,
  commands: AGENT_RUN_COMMANDS,
  transitions: {
    pending: {
      CLAIM: { to: 'running', events: ['agents.run.started@1'] },
      GATE: null,
      RESOLVE_GATE: null,
      FINISH: null,
      FAIL: null,
      CANCEL: cancelled,
      QUARANTINE: quarantined,
    },
    running: {
      CLAIM: null,
      GATE: { to: 'waiting_approval', events: ['agents.approval.requested@1'] },
      RESOLVE_GATE: null,
      FINISH: { to: 'completed', events: ['agents.run.completed@1'] },
      FAIL: { to: 'failed', events: ['agents.run.failed@1'] },
      CANCEL: cancelled,
      QUARANTINE: quarantined,
    },
    waiting_approval: {
      CLAIM: null,
      GATE: null,
      // Approve and reject-and-continue both return the run to `running`; the resolution
      // travels in the event payload. A rejection is an input to the graph, not a failure
      // of it — the run decides what to do with "no" at the next node.
      RESOLVE_GATE: { to: 'running', events: ['agents.approval.resolved@1'] },
      FINISH: null,
      // Gate expiry (05 §7.1) lands here: C4 has no `expired` run status.
      FAIL: { to: 'failed', events: ['agents.run.failed@1'] },
      CANCEL: cancelled,
      QUARANTINE: quarantined,
    },
    completed: {
      CLAIM: null,
      GATE: null,
      RESOLVE_GATE: null,
      FINISH: null,
      FAIL: null,
      CANCEL: null,
      QUARANTINE: null,
    },
    failed: {
      CLAIM: null,
      GATE: null,
      RESOLVE_GATE: null,
      FINISH: null,
      FAIL: null,
      CANCEL: null,
      QUARANTINE: null,
    },
    cancelled: {
      CLAIM: null,
      GATE: null,
      RESOLVE_GATE: null,
      FINISH: null,
      FAIL: null,
      CANCEL: null,
      QUARANTINE: null,
    },
    // Quarantine is a dead-letter, not a grave. 05 §7.2 gives the user a "resume anyway"
    // and a "salvage and close" choice from the Inspector; only the *automatic* recovery
    // sweep skips these runs, which is what stops one pathological run from wedging the
    // engine's restart loop. Modelling it as terminal would delete both buttons.
    quarantined: {
      CLAIM: { to: 'running', events: ['agents.run.started@1'] },
      GATE: null,
      RESOLVE_GATE: null,
      FINISH: null,
      FAIL: { to: 'failed', events: ['agents.run.failed@1'] },
      CANCEL: cancelled,
      QUARANTINE: null,
    },
  },
})

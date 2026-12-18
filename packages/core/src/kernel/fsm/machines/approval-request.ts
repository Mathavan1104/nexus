import { defineGuard, defineMachine } from '../machine.ts'

/**
 * ApprovalRequest lifecycle (states fixed by CONTRACTS C4, which 02 §10 omitted).
 *
 * `pending→granted` · `pending→denied` · `pending→expired`.
 *
 * `expired` exists because an unanswered gate must not pin a run forever (05 §3.2, and
 * the schema's own note on `expiresAt`). The paired AgentRun transition is
 * `waiting_approval→failed` — C4's run state set has no `expired`, so the run fails and
 * salvage applies.
 *
 * Both GRANT and DENY emit `agents.approval.resolved@1` (02 §7 event 42, C5-corrected
 * from 05's `agent.approval.granted`). The resolution — `approved | rejected | edited` —
 * travels in the payload, because the ApprovalTray consumer wants every resolution and
 * splitting them into three event names would make it subscribe three times to answer one
 * question. Expiry gets its own name: nobody decided anything, and a consumer that treats
 * a timeout as a rejection is lying about consent.
 */

export const APPROVAL_REQUEST_STATES = ['pending', 'granted', 'denied', 'expired'] as const
export type ApprovalRequestState = (typeof APPROVAL_REQUEST_STATES)[number]

export const APPROVAL_REQUEST_COMMANDS = ['GRANT', 'DENY', 'EXPIRE'] as const
export type ApprovalRequestCommand = (typeof APPROVAL_REQUEST_COMMANDS)[number]

export const APPROVAL_REQUEST_EVENTS = [
  'agents.approval.resolved@1',
  'agents.approval.expired@1',
] as const
export type ApprovalRequestEvent = (typeof APPROVAL_REQUEST_EVENTS)[number]

export interface ApprovalRequestGuardContext {
  readonly nowMs: number
  /** `ApprovalRequest.expiresAt` as epoch ms. NOT NULL in the schema. */
  readonly expiresAtMs: number
}

const isPastExpiry = defineGuard<ApprovalRequestGuardContext>(
  'isPastExpiry',
  'the approval window has not closed yet',
  (context) => context.nowMs >= context.expiresAtMs,
)

const terminal = { GRANT: null, DENY: null, EXPIRE: null } as const

export const approvalRequestMachine = defineMachine<
  ApprovalRequestState,
  ApprovalRequestCommand,
  ApprovalRequestEvent,
  ApprovalRequestGuardContext
>({
  name: 'ApprovalRequest',
  initial: 'pending',
  states: APPROVAL_REQUEST_STATES,
  commands: APPROVAL_REQUEST_COMMANDS,
  transitions: {
    pending: {
      GRANT: { to: 'granted', events: ['agents.approval.resolved@1'] },
      DENY: { to: 'denied', events: ['agents.approval.resolved@1'] },
      EXPIRE: {
        to: 'expired',
        events: ['agents.approval.expired@1'],
        guard: isPastExpiry,
      },
    },
    // All three outcomes are terminal. A user who wants to change their mind after
    // granting is asking to un-ring a bell: the act-tool already ran, and the effect
    // journal (C11) is the only honest place to look at what happened.
    granted: terminal,
    denied: terminal,
    expired: terminal,
  },
})

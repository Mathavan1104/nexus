import { defineGuard, defineMachine } from '../machine.ts'

/**
 * Invoice lifecycle (states fixed by CONTRACTS C4, which 02 §10 omitted).
 *
 * `draft→sent` · `sent→paid` · `sent→overdue` (nightly scan, once past `dueAt`) ·
 * `overdue→paid` · `draft|sent|overdue→void`.
 *
 * `overdue` is a real state rather than a computed `dueAt < now` predicate because it is
 * the top runway-risk signal: the flag evaluator and the Inspector both need something
 * indexable (`@@index([workspaceId, status, dueAt])`), and a derived predicate cannot be
 * an index prefix.
 *
 * Amounts are `amountMinor` + `currency` (integer minor units, C2). `paid` never means
 * "partially paid" — a part payment is an `Entry`, and the invoice stays where it is.
 */

export const INVOICE_STATES = ['draft', 'sent', 'paid', 'overdue', 'void'] as const
export type InvoiceState = (typeof INVOICE_STATES)[number]

export const INVOICE_COMMANDS = ['SEND', 'MARK_PAID', 'MARK_OVERDUE', 'VOID'] as const
export type InvoiceCommand = (typeof INVOICE_COMMANDS)[number]

export const INVOICE_EVENTS = [
  'business.invoice.sent@1',
  'business.invoice.paid@1',
  'business.invoice.marked_overdue@1',
  'business.invoice.voided@1',
] as const
export type InvoiceEvent = (typeof INVOICE_EVENTS)[number]

export interface InvoiceGuardContext {
  readonly nowMs: number
  /** `Invoice.dueAt` as epoch ms; `null` when the user set no due date. */
  readonly dueAtMs: number | null
}

/**
 * An invoice with no due date can never go overdue — `null` is not "immediately late".
 * The nightly scan sees every sent invoice, so without this guard the first sweep would
 * flag the entire ledger and the runway-risk signal would be pure noise on day one.
 */
const isPastDue = defineGuard<InvoiceGuardContext>(
  'isPastDue',
  'the invoice has no due date or is not yet past it',
  (context) => context.dueAtMs !== null && context.nowMs > context.dueAtMs,
)

const paid = { to: 'paid', events: ['business.invoice.paid@1'] } as const
const voided = { to: 'void', events: ['business.invoice.voided@1'] } as const

export const invoiceMachine = defineMachine<
  InvoiceState,
  InvoiceCommand,
  InvoiceEvent,
  InvoiceGuardContext
>({
  name: 'Invoice',
  initial: 'draft',
  states: INVOICE_STATES,
  commands: INVOICE_COMMANDS,
  transitions: {
    draft: {
      SEND: { to: 'sent', events: ['business.invoice.sent@1'] },
      // A draft was never issued, so it cannot have been paid against.
      MARK_PAID: null,
      MARK_OVERDUE: null,
      VOID: voided,
    },
    sent: {
      SEND: null,
      MARK_PAID: paid,
      MARK_OVERDUE: {
        to: 'overdue',
        events: ['business.invoice.marked_overdue@1'],
        guard: isPastDue,
      },
      VOID: voided,
    },
    overdue: {
      SEND: null,
      MARK_PAID: paid,
      MARK_OVERDUE: null,
      VOID: voided,
    },
    // Paid is terminal: a refund or correction is a new `Entry`, not a rewind. Reversing
    // a paid invoice in place would silently rewrite revenue history that runway already
    // reported on.
    paid: { SEND: null, MARK_PAID: null, MARK_OVERDUE: null, VOID: null },
    void: { SEND: null, MARK_PAID: null, MARK_OVERDUE: null, VOID: null },
  },
})

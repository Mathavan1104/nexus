import type { MachineDescription } from '../machine.ts'
import { agentRunMachine } from './agent-run.ts'
import { approvalRequestMachine } from './approval-request.ts'
import { briefingMachine } from './briefing.ts'
import { clientMachine } from './client.ts'
import { dealMachine } from './deal.ts'
import { decisionMachine } from './decision.ts'
import { goalMachine } from './goal.ts'
import { habitMachine } from './habit.ts'
import { invoiceMachine } from './invoice.ts'
import { jobMachine } from './job.ts'
import { projectMachine } from './project.ts'
import { recommendationMachine } from './recommendation.ts'
import { reviewCycleMachine } from './review-cycle.ts'
import { taskMachine } from './task.ts'

export * from './agent-run.ts'
export * from './approval-request.ts'
export * from './briefing.ts'
export * from './client.ts'
export * from './deal.ts'
export * from './decision.ts'
export * from './goal.ts'
export * from './habit.ts'
export * from './invoice.ts'
export * from './job.ts'
export * from './project.ts'
export * from './recommendation.ts'
export * from './review-cycle.ts'
export * from './task.ts'

/**
 * Erased descriptions of every machine, for consumers that need to reason about all of
 * them at once — the `packages/events` catalog completeness check, the Inspector's state
 * diagrams, and the matrix tests. Machines have different guard-context types, so a
 * heterogeneous array of `Machine<...>` is not expressible; the erased view is.
 *
 * The nine from 02 §10 followed by the five C4 added.
 */
export const MACHINE_DESCRIPTIONS: readonly MachineDescription[] = [
  goalMachine.describe(),
  projectMachine.describe(),
  taskMachine.describe(),
  habitMachine.describe(),
  agentRunMachine.describe(),
  briefingMachine.describe(),
  decisionMachine.describe(),
  reviewCycleMachine.describe(),
  jobMachine.describe(),
  dealMachine.describe(),
  clientMachine.describe(),
  invoiceMachine.describe(),
  approvalRequestMachine.describe(),
  recommendationMachine.describe(),
]

/**
 * Every domain event any FSM can emit, deduplicated and sorted.
 *
 * `packages/events` asserts this is a subset of the registered catalog: an FSM that emits
 * a name nobody registered produces an event with no schema and no consumer, which is
 * indistinguishable from a typo until someone goes looking for the data six months later.
 */
export const FSM_EMITTED_EVENTS: readonly string[] = [
  ...new Set(MACHINE_DESCRIPTIONS.flatMap((machine) => machine.events)),
].sort()

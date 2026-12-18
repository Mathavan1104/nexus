import { describe, expect, it } from 'vitest'
import type { DomainError, Result } from '../../result.ts'
import { isDomainEventName, parseEventName } from './event-names.ts'
import type { MachineDescription } from './machine.ts'
import {
  FSM_EMITTED_EVENTS,
  MACHINE_DESCRIPTIONS,
  agentRunMachine,
  approvalRequestMachine,
  briefingMachine,
  clientMachine,
  dealMachine,
  decisionMachine,
  goalMachine,
  habitMachine,
  invoiceMachine,
  jobMachine,
  projectMachine,
  recommendationMachine,
  reviewCycleMachine,
  taskMachine,
} from './machines/index.ts'

/**
 * The state × command matrix for all fourteen machines.
 *
 * Each machine declares its legal transitions here **as data transcribed from the docs**,
 * independently of the transition table it is being tested against. The point is not to
 * restate the implementation: it is that a transition silently added, retargeted, or given
 * a different event name shows up as a diff between two independently authored lists.
 * 02 §10 requires this enumeration explicitly.
 */

type ErasedOutcome = { readonly to: string; readonly events: readonly string[] }
type ApplyFn = (from: string, command: string) => Result<ErasedOutcome, DomainError>

interface MachineCase {
  readonly description: MachineDescription
  readonly apply: ApplyFn
  /** `from --COMMAND--> to [event,event]`, transcribed from 02 §10 / CONTRACTS C4. */
  readonly legal: readonly string[]
}

const render = (rule: {
  from: string
  command: string
  to: string
  events: readonly string[]
}): string => `${rule.from} --${rule.command}--> ${rule.to} [${rule.events.join(',')}]`

function expectErr<T>(result: Result<T, DomainError>): DomainError {
  if (result.ok) throw new Error(`expected Err, received Ok: ${JSON.stringify(result.value)}`)
  return result.error
}

const CASES: readonly MachineCase[] = [
  {
    description: goalMachine.describe(),
    apply: (from, command) => goalMachine.applyUnchecked(from, command, { openProjectCount: 0 }),
    legal: [
      'draft --ACTIVATE--> active [execution.goal.activated@1]',
      'draft --ABANDON--> abandoned [execution.goal.abandoned@1]',
      'active --PAUSE--> paused [execution.goal.paused@1]',
      'active --ACHIEVE--> achieved [execution.goal.achieved@1]',
      'active --ABANDON--> abandoned [execution.goal.abandoned@1]',
      'paused --RESUME--> active [execution.goal.resumed@1]',
      'paused --ABANDON--> abandoned [execution.goal.abandoned@1]',
    ],
  },
  {
    description: projectMachine.describe(),
    apply: (from, command) => projectMachine.applyUnchecked(from, command, { openTaskCount: 0 }),
    legal: [
      'proposed --ACCEPT--> active [execution.project.activated@1]',
      'proposed --CANCEL--> cancelled [execution.project.cancelled@1]',
      'active --PAUSE--> paused [execution.project.paused@1]',
      'active --COMPLETE--> done [execution.project.completed@1]',
      'active --CANCEL--> cancelled [execution.project.cancelled@1]',
      'paused --RESUME--> active [execution.project.resumed@1]',
      'paused --CANCEL--> cancelled [execution.project.cancelled@1]',
    ],
  },
  {
    description: taskMachine.describe(),
    apply: (from, command) => taskMachine.applyUnchecked(from, command, { openBlockerCount: 0 }),
    legal: [
      'backlog --PLAN--> planned [execution.task.planned@1]',
      'backlog --DROP--> dropped [execution.task.dropped@1]',
      'planned --START--> active [execution.task.started@1]',
      'planned --BLOCK--> blocked [execution.task.blocked@1]',
      'planned --DROP--> dropped [execution.task.dropped@1]',
      'active --BLOCK--> blocked [execution.task.blocked@1]',
      'active --SUBMIT--> review [execution.task.submitted@1]',
      'active --COMPLETE--> done [execution.task.completed@1]',
      'active --DROP--> dropped [execution.task.dropped@1]',
      'blocked --UNBLOCK--> planned [execution.task.unblocked@1]',
      'blocked --DROP--> dropped [execution.task.dropped@1]',
      'review --COMPLETE--> done [execution.task.completed@1]',
      'review --DROP--> dropped [execution.task.dropped@1]',
    ],
  },
  {
    description: habitMachine.describe(),
    apply: (from, command) => habitMachine.applyUnchecked(from, command, {}),
    legal: [
      'draft --ACTIVATE--> active [health.habit.activated@1]',
      'draft --RETIRE--> retired [health.habit.retired@1]',
      'active --PAUSE--> paused [health.habit.paused@1]',
      'active --RETIRE--> retired [health.habit.retired@1]',
      'paused --RESUME--> active [health.habit.resumed@1]',
      'paused --RETIRE--> retired [health.habit.retired@1]',
    ],
  },
  {
    description: agentRunMachine.describe(),
    apply: (from, command) => agentRunMachine.applyUnchecked(from, command, { resumeCount: 3 }),
    legal: [
      'pending --CLAIM--> running [agents.run.started@1]',
      'pending --CANCEL--> cancelled [agents.run.cancelled@1]',
      'pending --QUARANTINE--> quarantined [agents.run.quarantined@1]',
      'running --GATE--> waiting_approval [agents.approval.requested@1]',
      'running --FINISH--> completed [agents.run.completed@1]',
      'running --FAIL--> failed [agents.run.failed@1]',
      'running --CANCEL--> cancelled [agents.run.cancelled@1]',
      'running --QUARANTINE--> quarantined [agents.run.quarantined@1]',
      'waiting_approval --RESOLVE_GATE--> running [agents.approval.resolved@1]',
      'waiting_approval --FAIL--> failed [agents.run.failed@1]',
      'waiting_approval --CANCEL--> cancelled [agents.run.cancelled@1]',
      'waiting_approval --QUARANTINE--> quarantined [agents.run.quarantined@1]',
      'quarantined --CLAIM--> running [agents.run.started@1]',
      'quarantined --FAIL--> failed [agents.run.failed@1]',
      'quarantined --CANCEL--> cancelled [agents.run.cancelled@1]',
    ],
  },
  {
    description: briefingMachine.describe(),
    apply: (from, command) =>
      briefingMachine.applyUnchecked(from, command, { online: true, withinBudget: true }),
    legal: [
      'scheduled --BEGIN_ASSEMBLY--> assembling [insights.briefing.started@1]',
      'assembling --BEGIN_NARRATION--> narrating [insights.briefing.narration_started@1]',
      'assembling --COMPLETE_WITHOUT_NARRATION--> ready [insights.briefing.ready@1]',
      'narrating --COMPLETE_NARRATION--> ready [insights.briefing.ready@1]',
      'ready --OPEN--> viewed [insights.briefing.viewed@1]',
      'viewed --ARCHIVE--> archived [insights.briefing.archived@1]',
    ],
  },
  {
    description: decisionMachine.describe(),
    apply: (from, command) =>
      decisionMachine.applyUnchecked(from, command, { nowMs: 1_000, reviewByAtMs: 0 }),
    legal: [
      'draft --COMMIT_OPTIONS--> open [decision.decision.opened@1]',
      'draft --ABANDON--> abandoned [decision.decision.abandoned@1]',
      'open --DECIDE--> decided [decision.decision.decided@1]',
      'open --ABANDON--> abandoned [decision.decision.abandoned@1]',
      'decided --REVIEW_DUE--> outcome_pending [decision.outcome.requested@1]',
      'decided --ABANDON--> abandoned [decision.decision.abandoned@1]',
      'outcome_pending --RECORD_OUTCOME--> closed [decision.outcome.recorded@1]',
      'outcome_pending --ABANDON--> abandoned [decision.decision.abandoned@1]',
    ],
  },
  {
    description: reviewCycleMachine.describe(),
    apply: (from, command) =>
      reviewCycleMachine.applyUnchecked(from, command, { nowMs: 1_000, windowClosesAtMs: 0 }),
    legal: [
      'scheduled --BEGIN--> in_progress [insights.review_cycle.started@1]',
      'scheduled --EXPIRE--> skipped [insights.review_cycle.skipped@1]',
      'in_progress --FINISH--> completed [insights.review_cycle.completed@1]',
    ],
  },
  {
    description: jobMachine.describe(),
    apply: (from, command) =>
      jobMachine.applyUnchecked(from, command, { attempts: 5, maxAttempts: 5 }),
    legal: [
      'pending --CLAIM--> running [system.job.started@1]',
      'pending --CANCEL--> cancelled [system.job.cancelled@1]',
      'running --SUCCEED--> succeeded [system.job.succeeded@1]',
      'running --FAIL--> failed [system.job.failed@1]',
      'running --QUARANTINE--> quarantined [system.job.quarantined@1]',
      'running --CANCEL--> cancelled [system.job.cancelled@1]',
      'failed --RETRY--> pending [system.job.retried@1]',
      'failed --QUARANTINE--> quarantined [system.job.quarantined@1]',
      'failed --CANCEL--> cancelled [system.job.cancelled@1]',
      'quarantined --REQUEUE--> pending [system.job.requeued@1]',
      'quarantined --CANCEL--> cancelled [system.job.cancelled@1]',
    ],
  },
  {
    description: dealMachine.describe(),
    apply: (from, command) => dealMachine.applyUnchecked(from, command, {}),
    legal: [
      'lead --QUALIFY--> qualify [business.deal.stage_changed@1]',
      'lead --LOSE--> lost [business.deal.stage_changed@1,business.deal.lost@1]',
      'qualify --PROPOSE--> propose [business.deal.stage_changed@1]',
      'qualify --LOSE--> lost [business.deal.stage_changed@1,business.deal.lost@1]',
      'propose --NEGOTIATE--> negotiate [business.deal.stage_changed@1]',
      'propose --WIN--> won [business.deal.stage_changed@1,business.deal.won@1]',
      'propose --LOSE--> lost [business.deal.stage_changed@1,business.deal.lost@1]',
      'negotiate --WIN--> won [business.deal.stage_changed@1,business.deal.won@1]',
      'negotiate --LOSE--> lost [business.deal.stage_changed@1,business.deal.lost@1]',
    ],
  },
  {
    description: clientMachine.describe(),
    apply: (from, command) => clientMachine.applyUnchecked(from, command, {}),
    legal: [
      'lead --ACTIVATE--> active [business.client.activated@1]',
      'lead --MARK_CHURNED--> churned [business.client.churned@1]',
      'active --MARK_DORMANT--> dormant [business.client.marked_dormant@1]',
      'active --MARK_CHURNED--> churned [business.client.churned@1]',
      'dormant --REACTIVATE--> active [business.client.reactivated@1]',
      'dormant --MARK_CHURNED--> churned [business.client.churned@1]',
    ],
  },
  {
    description: invoiceMachine.describe(),
    apply: (from, command) =>
      invoiceMachine.applyUnchecked(from, command, { nowMs: 1_000, dueAtMs: 0 }),
    legal: [
      'draft --SEND--> sent [business.invoice.sent@1]',
      'draft --VOID--> void [business.invoice.voided@1]',
      'sent --MARK_PAID--> paid [business.invoice.paid@1]',
      'sent --MARK_OVERDUE--> overdue [business.invoice.marked_overdue@1]',
      'sent --VOID--> void [business.invoice.voided@1]',
      'overdue --MARK_PAID--> paid [business.invoice.paid@1]',
      'overdue --VOID--> void [business.invoice.voided@1]',
    ],
  },
  {
    description: approvalRequestMachine.describe(),
    apply: (from, command) =>
      approvalRequestMachine.applyUnchecked(from, command, { nowMs: 1_000, expiresAtMs: 0 }),
    legal: [
      'pending --GRANT--> granted [agents.approval.resolved@1]',
      'pending --DENY--> denied [agents.approval.resolved@1]',
      'pending --EXPIRE--> expired [agents.approval.expired@1]',
    ],
  },
  {
    description: recommendationMachine.describe(),
    apply: (from, command) =>
      recommendationMachine.applyUnchecked(from, command, { nowMs: 1_000, expiresAtMs: 0 }),
    legal: [
      'proposed --SURFACE--> surfaced [insights.recommendation.surfaced@1]',
      'proposed --EXPIRE--> expired [insights.recommendation.expired@1]',
      'surfaced --ACCEPT--> accepted [insights.recommendation.accepted@1]',
      'surfaced --SNOOZE--> snoozed [insights.recommendation.snoozed@1]',
      'surfaced --DISMISS--> dismissed [insights.recommendation.dismissed@1]',
      'surfaced --EXPIRE--> expired [insights.recommendation.expired@1]',
      'snoozed --SURFACE--> surfaced [insights.recommendation.surfaced@1]',
      'snoozed --DISMISS--> dismissed [insights.recommendation.dismissed@1]',
      'snoozed --EXPIRE--> expired [insights.recommendation.expired@1]',
    ],
  },
]

describe('all fourteen machines are registered', () => {
  it('covers the nine from 02 §10 plus the five CONTRACTS C4 added', () => {
    expect(CASES.map((testCase) => testCase.description.name)).toEqual([
      'Goal',
      'Project',
      'Task',
      'Habit',
      'AgentRun',
      'Briefing',
      'Decision',
      'ReviewCycle',
      'Job',
      'Deal',
      'Client',
      'Invoice',
      'ApprovalRequest',
      'Recommendation',
    ])
  })

  it('exposes the same set through MACHINE_DESCRIPTIONS', () => {
    expect(MACHINE_DESCRIPTIONS.map((machine) => machine.name).sort()).toEqual(
      CASES.map((testCase) => testCase.description.name).sort(),
    )
  })
})

describe.each(CASES.map((testCase) => [testCase.description.name, testCase] as const))(
  '%s',
  (_name, testCase) => {
    const { description, apply, legal } = testCase
    const legalSet = new Set(legal)
    const legalPairs = new Set(legal.map((entry) => entry.split(' --')[0] + '|' + entry.split('--')[1]))

    it('has exactly the transitions the docs specify, with the docs’ event names', () => {
      expect(description.rules.map(render).sort()).toEqual([...legalSet].sort())
    })

    it('returns InvalidTransition for every illegal (state, command) pair', () => {
      const illegal: string[] = []
      for (const state of description.states) {
        for (const command of description.commands) {
          if (legalPairs.has(`${state}|${command}`)) continue
          illegal.push(`${state}|${command}`)
          const error = expectErr(apply(state, command))
          expect(error.code, `${state} + ${command}`).toBe('INVALID_TRANSITION')
          expect(error.detail?.['kind'], `${state} + ${command}`).toBe('no_rule')
        }
      }
      // The matrix must actually have been walked; a machine whose every pair is legal
      // would otherwise pass this test vacuously.
      const total = description.states.length * description.commands.length
      expect(illegal.length).toBe(total - legalPairs.size)
      expect(illegal.length).toBeGreaterThan(0)
    })

    it('never answers a legal pair with "no rule"', () => {
      for (const entry of legal) {
        const [state, command] = [entry.split(' --')[0] ?? '', entry.split('--')[1] ?? '']
        const result = apply(state, command)
        if (result.ok) continue
        // A guard may still refuse — that is a different, explained answer.
        expect(result.error.detail?.['kind'], `${state} + ${command}`).toBe('guard_failed')
      }
    })

    it('has terminal states that accept no command at all', () => {
      for (const state of description.terminalStates) {
        for (const command of description.commands) {
          expect(expectErr(apply(state, command)).code).toBe('INVALID_TRANSITION')
        }
      }
    })

    it('rejects a status value outside its vocabulary as VALIDATION_FAILED', () => {
      const command = description.commands[0] ?? ''
      expect(expectErr(apply('not_a_state', command)).code).toBe('VALIDATION_FAILED')
    })

    it('can reach every non-initial state through some transition', () => {
      // An unreachable state is either a missing transition or a state nobody needs;
      // both are bugs, and both are invisible without this check.
      const reachable = new Set(description.rules.map((rule) => rule.to))
      for (const state of description.states) {
        if (state === description.initial) continue
        expect(reachable.has(state), `${description.name}.${state} is unreachable`).toBe(true)
      }
    })
  },
)

describe('state vocabularies match CONTRACTS C4 exactly', () => {
  const C4_STATES: Record<string, readonly string[]> = {
    Goal: ['draft', 'active', 'paused', 'achieved', 'abandoned'],
    Project: ['proposed', 'active', 'paused', 'done', 'cancelled'],
    Task: ['backlog', 'planned', 'active', 'blocked', 'review', 'done', 'dropped'],
    Habit: ['draft', 'active', 'paused', 'retired'],
    AgentRun: [
      'pending',
      'running',
      'waiting_approval',
      'completed',
      'failed',
      'cancelled',
      'quarantined',
    ],
    Briefing: ['scheduled', 'assembling', 'narrating', 'ready', 'viewed', 'archived'],
    Decision: ['draft', 'open', 'decided', 'outcome_pending', 'closed', 'abandoned'],
    ReviewCycle: ['scheduled', 'in_progress', 'completed', 'skipped'],
    Job: ['pending', 'running', 'succeeded', 'failed', 'quarantined', 'cancelled'],
    Deal: ['lead', 'qualify', 'propose', 'negotiate', 'won', 'lost'],
    Client: ['lead', 'active', 'dormant', 'churned'],
    Invoice: ['draft', 'sent', 'paid', 'overdue', 'void'],
    ApprovalRequest: ['pending', 'granted', 'denied', 'expired'],
    Recommendation: ['proposed', 'surfaced', 'accepted', 'snoozed', 'dismissed', 'expired'],
  }

  it.each(MACHINE_DESCRIPTIONS.map((machine) => [machine.name, machine] as const))(
    '%s',
    (name, machine) => {
      expect([...machine.states].sort()).toEqual([...(C4_STATES[name] ?? [])].sort())
    },
  )

  it('keeps Task.blocked, which 03 dropped and stranded the whole dependency feature', () => {
    expect(taskMachine.states).toContain('blocked')
  })

  it('keeps AgentRun.quarantined and says completed, not succeeded (C4 amendment)', () => {
    expect(agentRunMachine.states).toContain('quarantined')
    expect(agentRunMachine.states).toContain('completed')
    expect(agentRunMachine.states).not.toContain('succeeded')
  })

  it('has no Job.claimed or Job.dead — the atomic claim makes one unobservable', () => {
    expect(jobMachine.states).not.toContain('claimed')
    expect(jobMachine.states).not.toContain('dead')
  })
})

describe('emitted event names follow the CONTRACTS C5 grammar', () => {
  it('every event is context.entity.verb_past@version', () => {
    for (const event of FSM_EMITTED_EVENTS) {
      expect(isDomainEventName(event), event).toBe(true)
      const parsed = parseEventName(event)
      expect(parsed?.version, event).toBe(1)
      expect(parsed?.entity.length, event).toBeGreaterThan(0)
      expect(parsed?.verb.length, event).toBeGreaterThan(0)
    }
  })

  it('has no two-segment names — the defect C5 corrected in 06 §8', () => {
    for (const event of FSM_EMITTED_EVENTS) {
      expect(event.split('@')[0]?.split('.').length, event).toBe(3)
    }
  })

  it('keeps per-verb task events instead of a generic transitioned event (C5)', () => {
    expect(taskMachine.events).toEqual(
      expect.arrayContaining([
        'execution.task.planned@1',
        'execution.task.started@1',
        'execution.task.blocked@1',
        'execution.task.unblocked@1',
        'execution.task.completed@1',
        'execution.task.dropped@1',
      ]),
    )
    expect(taskMachine.events.some((event) => event.includes('transitioned'))).toBe(false)
  })

  it('uses the C5-corrected agent event names, not doc 05’s drafts', () => {
    expect(agentRunMachine.events).toContain('agents.run.completed@1')
    expect(agentRunMachine.events).toContain('agents.approval.requested@1')
    expect(agentRunMachine.events).toContain('agents.approval.resolved@1')
    for (const event of agentRunMachine.events) {
      expect(event.startsWith('agent.')).toBe(false)
    }
  })

  it('emits no per-node agent progress events (C5: those are agent_step rows)', () => {
    expect(agentRunMachine.events.some((event) => event.includes('.node.'))).toBe(false)
  })
})

describe('guards block the transitions the docs say they block', () => {
  it('Goal ACHIEVE requires every project terminal (02 §10)', () => {
    const blocked = expectErr(goalMachine.apply('active', 'ACHIEVE', { openProjectCount: 2 }))
    expect(blocked.detail?.['kind']).toBe('guard_failed')
    expect(blocked.detail?.['guard']).toBe('allProjectsTerminal')
    expect(goalMachine.apply('active', 'ACHIEVE', { openProjectCount: 0 }).ok).toBe(true)
  })

  it('Project COMPLETE requires no open tasks (02 §10)', () => {
    expect(expectErr(projectMachine.apply('active', 'COMPLETE', { openTaskCount: 1 })).detail?.[
      'guard'
    ]).toBe('noOpenTasks')
    expect(projectMachine.apply('active', 'COMPLETE', { openTaskCount: 0 }).ok).toBe(true)
  })

  it('Task UNBLOCK waits for the LAST dependency, not the first (02 §6 cascade-unblock)', () => {
    expect(taskMachine.apply('blocked', 'UNBLOCK', { openBlockerCount: 2 }).ok).toBe(false)
    expect(taskMachine.apply('blocked', 'UNBLOCK', { openBlockerCount: 0 }).ok).toBe(true)
  })

  it('Task BLOCK requires something to actually be blocking it', () => {
    expect(taskMachine.apply('active', 'BLOCK', { openBlockerCount: 0 }).ok).toBe(false)
    expect(taskMachine.apply('active', 'BLOCK', { openBlockerCount: 1 }).ok).toBe(true)
  })

  it('Briefing narration is skipped offline or over budget, and the floor still ships (ADR-019)', () => {
    const offline = { online: false, withinBudget: true }
    expect(briefingMachine.apply('assembling', 'BEGIN_NARRATION', offline).ok).toBe(false)
    // The degradation path stays open: the briefing still reaches `ready`.
    expect(briefingMachine.apply('assembling', 'COMPLETE_WITHOUT_NARRATION', offline).ok).toBe(true)

    const broke = { online: true, withinBudget: false }
    expect(briefingMachine.apply('assembling', 'BEGIN_NARRATION', broke).ok).toBe(false)
    expect(
      briefingMachine.apply('assembling', 'BEGIN_NARRATION', { online: true, withinBudget: true })
        .ok,
    ).toBe(true)
  })

  it('Briefing reaches ready when narration FAILS, because that is not a briefing failure', () => {
    const outcome = briefingMachine.apply('narrating', 'COMPLETE_NARRATION', {
      online: false,
      withinBudget: false,
    })
    expect(outcome.ok).toBe(true)
  })

  it('AgentRun quarantines only at resumeCount 3 (05 §7.2)', () => {
    expect(agentRunMachine.apply('running', 'QUARANTINE', { resumeCount: 2 }).ok).toBe(false)
    expect(agentRunMachine.apply('running', 'QUARANTINE', { resumeCount: 3 }).ok).toBe(true)
  })

  it('Job retries while attempts remain and quarantines once they do not (02 §8)', () => {
    const early = { attempts: 1, maxAttempts: 5 }
    expect(jobMachine.apply('failed', 'RETRY', early).ok).toBe(true)
    expect(jobMachine.apply('failed', 'QUARANTINE', early).ok).toBe(false)

    const spent = { attempts: 5, maxAttempts: 5 }
    expect(jobMachine.apply('failed', 'RETRY', spent).ok).toBe(false)
    expect(jobMachine.apply('failed', 'QUARANTINE', spent).ok).toBe(true)
  })

  it('Job quarantines a running job immediately, bypassing the attempt budget', () => {
    // 02 §8: a payload that fails Zod parsing must not burn five retries proving it.
    expect(jobMachine.apply('running', 'QUARANTINE', { attempts: 1, maxAttempts: 5 }).ok).toBe(true)
  })

  it('Invoice never goes overdue without a due date, or before it', () => {
    expect(invoiceMachine.apply('sent', 'MARK_OVERDUE', { nowMs: 9_000, dueAtMs: null }).ok).toBe(
      false,
    )
    expect(invoiceMachine.apply('sent', 'MARK_OVERDUE', { nowMs: 100, dueAtMs: 9_000 }).ok).toBe(
      false,
    )
    expect(invoiceMachine.apply('sent', 'MARK_OVERDUE', { nowMs: 9_001, dueAtMs: 9_000 }).ok).toBe(
      true,
    )
  })

  it('ApprovalRequest expires only after its window closes', () => {
    expect(
      approvalRequestMachine.apply('pending', 'EXPIRE', { nowMs: 10, expiresAtMs: 100 }).ok,
    ).toBe(false)
    expect(
      approvalRequestMachine.apply('pending', 'EXPIRE', { nowMs: 100, expiresAtMs: 100 }).ok,
    ).toBe(true)
  })

  it('Recommendation with no expiry never expires', () => {
    expect(
      recommendationMachine.apply('surfaced', 'EXPIRE', { nowMs: 9_999, expiresAtMs: null }).ok,
    ).toBe(false)
  })

  it('Decision waits for the review-by date before asking for an outcome', () => {
    expect(decisionMachine.apply('decided', 'REVIEW_DUE', { nowMs: 5, reviewByAtMs: 10 }).ok).toBe(
      false,
    )
    expect(decisionMachine.apply('decided', 'REVIEW_DUE', { nowMs: 5, reviewByAtMs: null }).ok).toBe(
      false,
    )
    expect(decisionMachine.apply('decided', 'REVIEW_DUE', { nowMs: 10, reviewByAtMs: 10 }).ok).toBe(
      true,
    )
  })

  it('ReviewCycle is never skipped while its window is still open (principle 7)', () => {
    expect(
      reviewCycleMachine.apply('scheduled', 'EXPIRE', { nowMs: 5, windowClosesAtMs: 10 }).ok,
    ).toBe(false)
    expect(
      reviewCycleMachine.apply('scheduled', 'EXPIRE', { nowMs: 10, windowClosesAtMs: 10 }).ok,
    ).toBe(true)
  })

  it('ReviewCycle in progress is never skipped out from under the user', () => {
    const result = reviewCycleMachine.apply('in_progress', 'EXPIRE', {
      nowMs: 9_999,
      windowClosesAtMs: 0,
    })
    expect(expectErr(result).detail?.['kind']).toBe('no_rule')
  })
})

describe('worked lifecycle paths', () => {
  it('drives a task from backlog to done, collecting one event per verb', () => {
    const context = { openBlockerCount: 0 }
    const path: [string, string][] = [
      ['backlog', 'PLAN'],
      ['planned', 'START'],
      ['active', 'SUBMIT'],
      ['review', 'COMPLETE'],
    ]
    const emitted: string[] = []
    let state = 'backlog'
    for (const [expectedState, command] of path) {
      expect(state).toBe(expectedState)
      const result = taskMachine.applyUnchecked(state, command, context)
      if (!result.ok) throw new Error(result.error.message)
      state = result.value.to
      emitted.push(...result.value.events)
    }
    expect(state).toBe('done')
    expect(emitted).toEqual([
      'execution.task.planned@1',
      'execution.task.started@1',
      'execution.task.submitted@1',
      'execution.task.completed@1',
    ])
  })

  it('takes a deal to won, emitting both the stage hop and the terminal verb', () => {
    const won = dealMachine.apply('negotiate', 'WIN', {})
    if (!won.ok) throw new Error(won.error.message)
    expect(won.value.events).toEqual([
      'business.deal.stage_changed@1',
      'business.deal.won@1',
    ])
  })

  it('lets a quarantined job be requeued by hand but not claimed directly', () => {
    const context = { attempts: 5, maxAttempts: 5 }
    expect(jobMachine.apply('quarantined', 'CLAIM', context).ok).toBe(false)
    const requeued = jobMachine.apply('quarantined', 'REQUEUE', context)
    if (!requeued.ok) throw new Error(requeued.error.message)
    expect(requeued.value.to).toBe('pending')
  })
})

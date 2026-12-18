import { id, unwrap } from '@nexus/core'
import { z } from 'zod'
import { parseEventName, type EventNameString } from './name.ts'
import {
  AGENT_KEYS,
  DEAL_STAGES,
  EDGE_KINDS,
  FLAG_SEVERITIES,
  GOAL_HORIZONS,
  RECOMMENDATION_KINDS,
} from './vocabulary.ts'

/**
 * The v1 event catalog (doc 02 §7, CONTRACTS C5).
 *
 * One typed catalog, imported by both processes. That is not a stylistic preference: doc
 * 06 §9.3's startup contract-hash check compares catalogs between builds, so exactly one
 * naming scheme can physically exist. A second catalog would not be caught by review — it
 * would be caught by a user whose engine silently stopped consuming half its events.
 *
 * ## Conventions
 *
 * **Every name is `context.entity.verb_past@version`.** The version is parsed *out of the
 * name* rather than declared beside it, so the two can never disagree. Doc 02 §7's
 * versioning rules: additive optional payload fields do not bump the version; renames,
 * removals, and type or semantic changes do. Producers emit only the latest version.
 *
 * **Absent scalars are `null`, not missing.** Doc 02 §7 sketches several fields with `?`.
 * They are modelled `.nullable()` rather than `.optional()` for a mechanical reason:
 * payloads round-trip through `JSON.stringify` into `event_store.payload_json`, and
 * `JSON.stringify` *drops* keys whose value is `undefined`. An optional field therefore
 * changes shape between the producer and every consumer, and `exactOptionalPropertyTypes`
 * makes constructing one conditionally painful besides. `null` survives the round trip and
 * says "asked and absent" rather than "nobody looked".
 *
 * **Money is integer micro-USD for LLM cost and integer minor units + currency for
 * business money (C2).** Doc 02 §7 event 40 said `costMicrocents`; microcents are banned.
 *
 * ## Deviations from doc 02 §7, and why
 *
 * Each is marked at its entry. Summarised here so they are reviewable in one place:
 *
 * 1. `decision.decided`, `memory.written`, `memory.corrected` had only two segments and so
 *    violated C5's own grammar. Given three segments as
 *    `decision.decision.decided@1`, `memory.memory.written@1`,
 *    `memory.memory.corrected@1` — the context and the entity genuinely share a name here,
 *    the same way `identity.settings.updated@1` repeats nothing but reads fine.
 * 2. `learning.review.answered@1` grades 0–3, not 0–5 (C9 names event 31 as the dissenter;
 *    under SM-2's `>= 3` pass rule a 0–5 schema would have scored every "good" answer as a
 *    lapse and reset the card).
 * 3. `agents.run.completed@1` carries `costMicroUsd` (C2) and `agentKey` (agents are code,
 *    not rows — see vocabulary.ts).
 * 4. `execution.goal.activated@1` accepts `long_term`, which the shipped schema stores.
 * 5. `capture.item.created@1` and `insights.recommendation.feedback_given@1` are added:
 *    C5 mandates both names explicitly and doc 02 §7's table lists neither. Payloads follow
 *    doc 06 §8's concrete Zod.
 */

// ---------------------------------------------------------------------------
// Field builders. Shared so a unit or format is spelled once.
// ---------------------------------------------------------------------------

/** UTC ISO-8601, per C2. Payloads are JSON; `Date` has no JSON representation. */
const iso = () => z.string().datetime()

/** A calendar day with no time or zone — a plan is "for the 3rd", not "for 00:00Z". */
const calendarDay = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD')

/**
 * A reference to `event_store.seq`. The provenance currency of the whole system: a flag,
 * a score, or a memory points back at the exact events that produced it (ADR-012).
 */
const seqRef = () => z.number().int().nonnegative()

const count = () => z.number().int().nonnegative()

/** Normalised 0–1 score. Every cognitive index and confidence figure uses this range. */
const unitInterval = () => z.number().min(0).max(1)

const rating1to5 = () => z.number().int().min(1).max(5)

/** C2: business money is integer minor units, always paired with a currency. */
const minorAmount = () => z.number().int()
const currencyCode = () => z.string().regex(/^[A-Z]{3}$/, 'expected an ISO-4217 code')

/**
 * A pointer at any entity.
 *
 * `type` is an open string rather than a closed enum on purpose: node types are declared
 * by module manifests (02 §9), so a closed list here would force a catalog edit — and a
 * contract-hash bump, and a "NEXUS was updated, reload" prompt — every time a module adds
 * an entity type. The closed `NodeType` union belongs in `@nexus/core` next to the CHECK
 * constraint that enforces it in SQL.
 */
const entityRef = () => z.object({ type: z.string().min(1).max(40), id: id() })

// ---------------------------------------------------------------------------
// Catalog entry shape
// ---------------------------------------------------------------------------

/**
 * The version-and-shape view of an entry, with the payload type erased. This is what
 * `contractHash` and the dispatcher consume; keeping it separate lets those take a plain
 * `Record<string, CatalogEntry>` (so tests can hash a two-event fixture catalog) without
 * dragging generics through.
 */
export interface CatalogEntry {
  readonly name: string
  readonly version: number
  readonly schema: z.ZodTypeAny
}

export interface EventSpec<Name extends EventNameString, Schema extends z.ZodTypeAny>
  extends CatalogEntry {
  readonly name: Name
  readonly schema: Schema
  /**
   * A payload that satisfies `schema`, kept beside it rather than in a fixtures file.
   *
   * ADR-017 requires contract tests that replay every registered consumer twice against a
   * fixture event to prove second-run no-ops. Those fixtures have to exist somewhere; here
   * they cannot rot, because the catalog test parses every example against its own schema.
   */
  readonly example: z.infer<Schema>
}

function defineEvent<Name extends EventNameString, Schema extends z.ZodTypeAny>(
  name: Name,
  schema: Schema,
  example: z.infer<Schema>,
): EventSpec<Name, Schema> {
  // Version is derived, never declared twice. `unwrap` is right here and nowhere else in
  // this package: the catalog is a source literal evaluated at import, so a malformed name
  // is a programmer error that must stop the process at load rather than degrade into a
  // silently unversioned event.
  const { version } = unwrap(parseEventName(name))
  return { name, version, schema, example }
}

// Deterministic stand-in ids for the examples: real cuid2 shape (C1), fixed value, so a
// snapshot of an example never churns. `newId()` would be a moving target in fixtures.
const fx = (seed: string): string => `${seed}q3m8xk2p9v4t7n1c5j6b0zdhy7`.slice(0, 24)
const AT = '2026-01-15T09:30:00.000Z'

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

export const EVENT_CATALOG = {
  // --- Identity -----------------------------------------------------------
  'identity.workspace.created@1': defineEvent(
    'identity.workspace.created@1',
    z.object({
      name: z.string().min(1).max(80),
      kind: z.enum(['personal', 'business']),
    }),
    { name: 'Personal', kind: 'personal' },
  ),

  'identity.settings.updated@1': defineEvent(
    'identity.settings.updated@1',
    // Keys only, never values: settings hold budget caps and briefing times today and
    // could hold anything tomorrow. The event store is durable and user-visible, so it
    // must not become the place a secret leaks into plaintext (C11).
    z.object({ keys: z.array(z.string().min(1)).min(1) }),
    { keys: ['briefing.morningAt', 'model.dailyCapMicroUsd'] },
  ),

  // --- Capture ------------------------------------------------------------
  // Mandated by C5 ("06 §8 registered `capture.created` — missing the context segment.
  // Correct: `capture.item.created@1`"); payload from 06 §8.
  'capture.item.created@1': defineEvent(
    'capture.item.created@1',
    z.object({ nodeId: id(), kindHint: z.string().min(1).max(40).nullable() }),
    { nodeId: fx('cap'), kindHint: 'task' },
  ),

  // --- Knowledge ----------------------------------------------------------
  'knowledge.node.created@1': defineEvent(
    'knowledge.node.created@1',
    z.object({
      nodeId: id(),
      kind: z.string().min(1).max(40),
      title: z.string().max(500),
      origin: z.enum(['capture', 'import', 'mirror', 'agent']),
    }),
    { nodeId: fx('node'), kind: 'note', title: 'Pricing research', origin: 'capture' },
  ),

  'knowledge.node.updated@1': defineEvent(
    'knowledge.node.updated@1',
    // `changed` carries field names, not values. Consumers that need the new value read
    // the row; consumers that only need to know *whether* to wake (enrichment cares about
    // `body`, not `title`) can decide from the event alone without a query.
    z.object({ nodeId: id(), changed: z.array(z.string().min(1)).min(1) }),
    { nodeId: fx('node'), changed: ['title', 'body'] },
  ),

  'knowledge.node.archived@1': defineEvent(
    'knowledge.node.archived@1',
    z.object({ nodeId: id() }),
    { nodeId: fx('node') },
  ),

  'knowledge.edge.proposed@1': defineEvent(
    'knowledge.edge.proposed@1',
    z.object({
      edgeId: id(),
      srcId: id(),
      dstId: id(),
      kind: z.enum(EDGE_KINDS),
      method: z.enum(['mention', 'similarity', 'agent']),
      score: unitInterval(),
    }),
    {
      edgeId: fx('edge'),
      srcId: fx('src'),
      dstId: fx('dst'),
      kind: 'mentions',
      method: 'mention',
      score: 0.72,
    },
  ),

  'knowledge.edge.confirmed@1': defineEvent(
    'knowledge.edge.confirmed@1',
    z.object({ edgeId: id(), confirmedBy: z.enum(['user', 'auto']) }),
    { edgeId: fx('edge'), confirmedBy: 'user' },
  ),

  'knowledge.import.completed@1': defineEvent(
    'knowledge.import.completed@1',
    z.object({
      batchId: id(),
      fileKind: z.enum(['csv', 'markdown', 'text']),
      rows: count(),
      nodeIds: z.array(id()),
    }),
    { batchId: fx('batch'), fileKind: 'markdown', rows: 12, nodeIds: [fx('node')] },
  ),

  // --- Execution ----------------------------------------------------------
  // C5 rejects collapsing these into a single `task.transitioned@2` carrying {from,to}.
  // Consumers subscribe to meaning: the enrichment job wants `completed` and must not wake
  // for every backlog→planned edit, and a generic transition event forces every consumer
  // to re-implement the same filter.
  'execution.goal.activated@1': defineEvent(
    'execution.goal.activated@1',
    // `long_term` added: the shipped schema stores it (see GOAL_HORIZONS).
    z.object({ goalId: id(), horizon: z.enum(GOAL_HORIZONS) }),
    { goalId: fx('goal'), horizon: 'quarter' },
  ),

  'execution.goal.achieved@1': defineEvent(
    'execution.goal.achieved@1',
    z.object({ goalId: id(), daysActive: count() }),
    { goalId: fx('goal'), daysActive: 84 },
  ),

  'execution.project.created@1': defineEvent(
    'execution.project.created@1',
    // `goalId` nullable: `Project.goalId` is optional in the schema, and a project created
    // from the inbox before it is attached to a goal is the normal path, not an edge case.
    z.object({ projectId: id(), goalId: id().nullable() }),
    { projectId: fx('proj'), goalId: fx('goal') },
  ),

  'execution.task.created@1': defineEvent(
    'execution.task.created@1',
    z.object({
      taskId: id(),
      projectId: id().nullable(),
      source: z.enum(['user', 'planner', 'recommendation']),
    }),
    { taskId: fx('task'), projectId: fx('proj'), source: 'user' },
  ),

  'execution.task.planned@1': defineEvent(
    'execution.task.planned@1',
    z.object({ taskId: id(), plannedFor: calendarDay() }),
    { taskId: fx('task'), plannedFor: '2026-01-16' },
  ),

  'execution.task.started@1': defineEvent(
    'execution.task.started@1',
    z.object({ taskId: id(), sessionId: id().nullable() }),
    { taskId: fx('task'), sessionId: fx('sess') },
  ),

  'execution.task.completed@1': defineEvent(
    'execution.task.completed@1',
    // The payload C5 defends by name. Doc 02 §6's entire worked example subscribes to this
    // event and needs `goalIds` to roll a completion up to every goal it advances — a
    // generic transition event cannot carry that, which is why per-verb events stay.
    z.object({
      taskId: id(),
      projectId: id().nullable(),
      goalIds: z.array(id()),
      completedAt: iso(),
      activeSessionId: id().nullable(),
    }),
    {
      taskId: fx('task'),
      projectId: fx('proj'),
      goalIds: [fx('goal')],
      completedAt: AT,
      activeSessionId: null,
    },
  ),

  'execution.task.blocked@1': defineEvent(
    'execution.task.blocked@1',
    z.object({ taskId: id(), byTaskIds: z.array(id()).min(1) }),
    { taskId: fx('task'), byTaskIds: [fx('blkr')] },
  ),

  'execution.task.unblocked@1': defineEvent(
    'execution.task.unblocked@1',
    // `byCompletionOf` is the task whose completion cleared the last blocker — the cascade
    // unblock in 02 §6. Nullable because a user can also delete the dependency by hand.
    z.object({ taskId: id(), byCompletionOf: id().nullable() }),
    { taskId: fx('task'), byCompletionOf: fx('blkr') },
  ),

  'execution.task.dropped@1': defineEvent(
    'execution.task.dropped@1',
    z.object({ taskId: id(), reason: z.string().max(500).nullable() }),
    { taskId: fx('task'), reason: 'superseded by the Q1 plan' },
  ),

  'execution.session.started@1': defineEvent(
    'execution.session.started@1',
    z.object({
      sessionId: id(),
      taskId: id().nullable(),
      plannedMinutes: z.number().int().positive().nullable(),
    }),
    { sessionId: fx('sess'), taskId: fx('task'), plannedMinutes: 50 },
  ),

  'execution.session.ended@1': defineEvent(
    'execution.session.ended@1',
    z.object({
      sessionId: id(),
      minutes: count(),
      // Context switches during the session — the raw signal behind the focus indices.
      switches: count(),
      completedTask: z.boolean(),
    }),
    { sessionId: fx('sess'), minutes: 47, switches: 2, completedTask: true },
  ),

  'execution.plan.published@1': defineEvent(
    'execution.plan.published@1',
    z.object({ planId: id(), date: calendarDay(), itemCount: count() }),
    { planId: fx('plan'), date: '2026-01-16', itemCount: 7 },
  ),

  // --- Cognitive ----------------------------------------------------------
  'cognitive.report.logged@1': defineEvent(
    'cognitive.report.logged@1',
    z.object({ energy: rating1to5(), mood: rating1to5(), stress: rating1to5() }),
    { energy: 4, mood: 3, stress: 2 },
  ),

  'cognitive.indices.updated@1': defineEvent(
    'cognitive.indices.updated@1',
    z.object({
      indices: z.object({
        deepWork: unitInterval().nullable(),
        fatigue: unitInterval().nullable(),
        burnoutRisk: unitInterval().nullable(),
      }),
      // C6: `inputsHash` is a skip-recompute optimisation ONLY, never the provenance
      // record. The reproducible input snapshot lives on the score row, not here.
      inputsHash: z.string().min(1).max(128),
    }),
    {
      indices: { deepWork: 0.61, fatigue: 0.34, burnoutRisk: null },
      inputsHash: 'sha256:2f1c',
    },
  ),

  'cognitive.burnout.flagged@1': defineEvent(
    'cognitive.burnout.flagged@1',
    z.object({ severity: z.enum(FLAG_SEVERITIES), evidence: z.array(seqRef()).min(1) }),
    { severity: 'watch', evidence: [4412, 4488] },
  ),

  // --- Business -----------------------------------------------------------
  'business.client.created@1': defineEvent(
    'business.client.created@1',
    z.object({ clientId: id(), companyId: id().nullable() }),
    { clientId: fx('clnt'), companyId: null },
  ),

  'business.deal.stage_changed@1': defineEvent(
    'business.deal.stage_changed@1',
    z.object({
      dealId: id(),
      from: z.enum(DEAL_STAGES),
      to: z.enum(DEAL_STAGES),
      // Nullable: `Deal.valueMinor` is optional until the deal is scoped. Currency is not
      // — C2 forbids an unlabelled amount, because a runway figure summed across mixed
      // currencies without one is silently wrong.
      valueMinor: minorAmount().nullable(),
      currency: currencyCode(),
    }),
    { dealId: fx('deal'), from: 'qualify', to: 'propose', valueMinor: 450_000, currency: 'USD' },
  ),

  'business.transaction.recorded@1': defineEvent(
    'business.transaction.recorded@1',
    z.object({
      entryId: id(),
      amountMinor: minorAmount(),
      currency: currencyCode(),
      kind: z.enum(['revenue', 'expense']),
      category: z.string().min(1).max(60).nullable(),
      source: z.enum(['manual', 'import']),
    }),
    {
      entryId: fx('entr'),
      amountMinor: 120_000,
      currency: 'USD',
      kind: 'revenue',
      category: 'consulting',
      source: 'manual',
    },
  ),

  'business.invoice.paid@1': defineEvent(
    'business.invoice.paid@1',
    z.object({
      invoiceId: id(),
      clientId: id(),
      amountMinor: minorAmount(),
      currency: currencyCode(),
      daysOutstanding: count(),
    }),
    {
      invoiceId: fx('invc'),
      clientId: fx('clnt'),
      amountMinor: 250_000,
      currency: 'USD',
      daysOutstanding: 21,
    },
  ),

  'business.runway.updated@1': defineEvent(
    'business.runway.updated@1',
    z.object({
      // Months are a derived float (C14 — a rollup, never a source of truth). Burn is not:
      // it is money, so it stays integer minor units.
      months: z.number().nonnegative(),
      deltaMonths: z.number(),
      burnMinor: minorAmount(),
      currency: currencyCode(),
    }),
    { months: 9.4, deltaMonths: -0.6, burnMinor: 810_000, currency: 'USD' },
  ),

  // --- Learning -----------------------------------------------------------
  'learning.cards.generated@1': defineEvent(
    'learning.cards.generated@1',
    z.object({
      conceptNodeId: id(),
      cardIds: z.array(id()).min(1),
      awaitingApproval: z.boolean(),
    }),
    { conceptNodeId: fx('conc'), cardIds: [fx('card')], awaitingApproval: true },
  ),

  'learning.review.answered@1': defineEvent(
    'learning.review.answered@1',
    z.object({
      cardId: id(),
      conceptNodeId: id(),
      // C9: 0 again, 1 hard, 2 good, 3 easy. Doc 02 §7 said 0–5 and C9 names it as the
      // dissenter. This is not cosmetic — SM-2 treats `>= 3` as a pass, so on a 0–3 scale
      // a "good" answer (2) would have been scored a lapse and reset the card's interval,
      // silently destroying the user's schedule. The scheduler is FSRS-lite, not SM-2.
      grade: z.number().int().min(0).max(3),
      newIntervalDays: z.number().nonnegative(),
    }),
    { cardId: fx('card'), conceptNodeId: fx('conc'), grade: 2, newIntervalDays: 12.5 },
  ),

  'learning.concept.weakened@1': defineEvent(
    'learning.concept.weakened@1',
    z.object({
      conceptNodeId: id(),
      retention: unitInterval(),
      threshold: unitInterval(),
    }),
    { conceptNodeId: fx('conc'), retention: 0.58, threshold: 0.7 },
  ),

  // --- Health -------------------------------------------------------------
  'health.log.recorded@1': defineEvent(
    'health.log.recorded@1',
    z.object({
      logId: id(),
      sleepHours: z.number().min(0).max(24).nullable(),
      sleepQuality: rating1to5().nullable(),
      exerciseMinutes: count().nullable(),
      energy: rating1to5().nullable(),
      mood: rating1to5().nullable(),
    }),
    {
      logId: fx('hlog'),
      sleepHours: 7.5,
      sleepQuality: 4,
      exerciseMinutes: 30,
      energy: 4,
      mood: 4,
    },
  ),

  'health.habit.completed@1': defineEvent(
    'health.habit.completed@1',
    z.object({ habitId: id(), streak: count() }),
    { habitId: fx('hbit'), streak: 14 },
  ),

  'health.habit.streak_broken@1': defineEvent(
    'health.habit.streak_broken@1',
    z.object({ habitId: id(), previousStreak: count() }),
    { habitId: fx('hbit'), previousStreak: 14 },
  ),

  // --- Decision -----------------------------------------------------------
  // Doc 02 §7 wrote `decision.decided@1` and `decision.outcome.recorded@1`. The first has
  // two segments and violates C5's grammar; given the entity segment it becomes
  // `decision.decision.decided@1`.
  'decision.decision.decided@1': defineEvent(
    'decision.decision.decided@1',
    z.object({
      decisionId: id(),
      chosenOptionId: id(),
      // Expected value of the chosen option. Signed — a defensive decision can have a
      // negative EV and still be the best available option.
      ev: z.number(),
      confidence: unitInterval(),
      // When the outcome should be revisited. This is what moves the decision from
      // `decided` to `outcome_pending` (C4) and what the calibration record scores against.
      reviewBy: calendarDay(),
    }),
    {
      decisionId: fx('decn'),
      chosenOptionId: fx('optn'),
      ev: 1.8,
      confidence: 0.7,
      reviewBy: '2026-04-15',
    },
  ),

  'decision.outcome.recorded@1': defineEvent(
    'decision.outcome.recorded@1',
    z.object({
      decisionId: id(),
      outcome: z.enum(['better', 'as_expected', 'worse']),
      notes: z.string().max(2000).nullable(),
    }),
    { decisionId: fx('decn'), outcome: 'as_expected', notes: null },
  ),

  // --- Memory -------------------------------------------------------------
  // Doc 02 §7's `memory.written@1` / `memory.corrected@1` had two segments; given the
  // entity segment they become `memory.memory.*`.
  'memory.memory.written@1': defineEvent(
    'memory.memory.written@1',
    z.object({
      memoryId: id(),
      kind: z.enum(['semantic', 'procedural']),
      confidence: unitInterval(),
      // The events this memory was derived from. ADR-012 makes the chain bidirectional, so
      // "why do you believe this?" resolves without a separate provenance write.
      sourceSeqs: z.array(seqRef()).min(1),
    }),
    { memoryId: fx('mem'), kind: 'semantic', confidence: 0.82, sourceSeqs: [4412] },
  ),

  'memory.memory.corrected@1': defineEvent(
    'memory.memory.corrected@1',
    z.object({ memoryId: id(), by: z.enum(['user', 'consolidation']) }),
    { memoryId: fx('mem'), by: 'user' },
  ),

  // --- Agents -------------------------------------------------------------
  // C5: per-node progress is deliberately NOT an event. It is an `agent_step` row plus a
  // notification (C10). Domain events are for cross-context meaning, not intra-run
  // progress, or the event store fills with node chatter nobody subscribes to.
  'agents.run.completed@1': defineEvent(
    'agents.run.completed@1',
    z.object({
      runId: id(),
      agentKey: z.enum(AGENT_KEYS),
      steps: count(),
      tokens: count(),
      // C2: integer micro-USD. Doc 02 §7 said `costMicrocents`, which C2 bans by name —
      // and integer cents would round a real $0.0021 call to zero, so the Inspector spend
      // meter would read zero forever.
      costMicroUsd: z.number().int().nonnegative(),
      outputRef: id().nullable(),
    }),
    {
      runId: fx('run'),
      agentKey: 'planner',
      steps: 9,
      tokens: 18_400,
      costMicroUsd: 21_500,
      outputRef: fx('outp'),
    },
  ),

  'agents.approval.requested@1': defineEvent(
    'agents.approval.requested@1',
    z.object({
      approvalId: id(),
      runId: id(),
      action: z.string().min(1).max(80),
      // A rendered preview, bounded. The full proposal lives on `approval_request` (C11);
      // copying arbitrary tool payloads into a table that is durable, user-visible, and
      // never rewritten is how an event store turns into a blob store.
      payloadPreview: z.string().max(2000),
    }),
    {
      approvalId: fx('appr'),
      runId: fx('run'),
      action: 'send_email',
      payloadPreview: 'To: dana@example.com — "Following up on the proposal…"',
    },
  ),

  'agents.approval.resolved@1': defineEvent(
    'agents.approval.resolved@1',
    z.object({
      approvalId: id(),
      resolution: z.enum(['approved', 'rejected', 'edited']),
    }),
    { approvalId: fx('appr'), resolution: 'approved' },
  ),

  // --- Insights -----------------------------------------------------------
  'insights.score.updated@1': defineEvent(
    'insights.score.updated@1',
    z.object({
      entityRefs: z.array(entityRef()).min(1),
      // e.g. 'priority@3' (C6). Stored on every score row so a value can be traced to the
      // algorithm that produced it.
      algoVersion: z.string().min(1).max(60),
      trigger: seqRef(),
    }),
    {
      entityRefs: [{ type: 'task', id: fx('task') }],
      algoVersion: 'priority@3',
      trigger: 4488,
    },
  ),

  'insights.briefing.ready@1': defineEvent(
    'insights.briefing.ready@1',
    z.object({
      briefingId: id(),
      kind: z.enum(['morning', 'weekly']),
      // `false` means the algorithmic fallback layout was used — offline or over budget
      // (C7). Carried on the event so the UI can badge it honestly (principle 10) without
      // inferring degradation from a missing field.
      narrated: z.boolean(),
      itemCount: count(),
    }),
    { briefingId: fx('brf'), kind: 'morning', narrated: true, itemCount: 6 },
  ),

  'insights.flag.raised@1': defineEvent(
    'insights.flag.raised@1',
    z.object({
      flagId: id(),
      // Open string: flags are contributed by module manifests (02 §9), so a closed enum
      // would make adding a flag a contract-hash-bumping change.
      kind: z.string().min(1).max(60),
      severity: z.enum(FLAG_SEVERITIES),
      entityRef: entityRef(),
      evidence: z.array(seqRef()).min(1),
    }),
    {
      flagId: fx('flag'),
      kind: 'deal_stalled',
      severity: 'warning',
      entityRef: { type: 'deal', id: fx('deal') },
      evidence: [4501],
    },
  ),

  'insights.recommendation.created@1': defineEvent(
    'insights.recommendation.created@1',
    z.object({
      recommendationId: id(),
      kind: z.enum(RECOMMENDATION_KINDS),
      entityRef: entityRef().nullable(),
      // Doc 02 §7 leaves `evidence` untyped. Event seqs, matching `insights.flag.raised@1`
      // and `insights.score.updated@1`: one provenance currency across the context, so the
      // "why?" endpoint resolves every insight the same way.
      evidence: z.array(seqRef()),
    }),
    {
      recommendationId: fx('reco'),
      kind: 'focus_task',
      entityRef: { type: 'task', id: fx('task') },
      evidence: [4488],
    },
  ),

  'insights.recommendation.accepted@1': defineEvent(
    'insights.recommendation.accepted@1',
    // The AGR numerator (acted within 48 h of surfacing). `latencyHours` is a float
    // because the metric is a distribution, not a bucket count.
    z.object({ recommendationId: id(), latencyHours: z.number().nonnegative() }),
    { recommendationId: fx('reco'), latencyHours: 1.75 },
  ),

  // Mandated by C5 ("06 §8 registered `recommendation.feedback` — missing the context
  // segment"); payload from 06 §8 and 06 §5.12's `command.itemAction`.
  'insights.recommendation.feedback_given@1': defineEvent(
    'insights.recommendation.feedback_given@1',
    z.object({
      recommendationId: id(),
      action: z.enum(['accept', 'snooze', 'dismiss']),
      // C4 keeps `snoozed` distinct from `dismissed`: a recommendation the user defers is
      // not one they rejected, and collapsing the two would poison the AGR metric.
      reason: z.enum(['not_relevant', 'bad_timing', 'wrong', 'already_done']).nullable(),
    }),
    { recommendationId: fx('reco'), action: 'dismiss', reason: 'not_relevant' },
  ),

  'insights.review_cycle.completed@1': defineEvent(
    'insights.review_cycle.completed@1',
    z.object({
      cycleId: id(),
      kind: z.enum(['evening', 'weekly', 'monthly']),
      minutesSpent: count(),
      // A count, not the answers themselves: doc 02 §7 leaves the type open, the answers
      // live on the review-cycle row, and the only consumer of this event is the
      // review-cadence metric, which needs the number.
      answers: count(),
    }),
    { cycleId: fx('cycl'), kind: 'evening', minutesSpent: 4, answers: 5 },
  ),
} as const

// ---------------------------------------------------------------------------
// Derived types and accessors
// ---------------------------------------------------------------------------

/**
 * Every event name in the catalog, as a union of string literals.
 *
 * This is the type that makes an unknown name a compile error: `PayloadOf<'nope'>`,
 * `consumer({ events: ['nope'] })`, and `emit('nope', …)` all fail to typecheck.
 */
export type EventName = keyof typeof EVENT_CATALOG

/** The fully typed payload for one event name. */
export type PayloadOf<Name extends EventName> = z.infer<(typeof EVENT_CATALOG)[Name]['schema']>

/** Sorted for determinism — callers iterate this to build hashes and registries. */
export const EVENT_NAMES: readonly EventName[] = Object.keys(EVENT_CATALOG).sort() as EventName[]

const EVENT_NAME_SET: ReadonlySet<string> = new Set<string>(EVENT_NAMES)

/**
 * Narrow a string that arrived from the database, a config file, or a plugin manifest.
 *
 * The outbox dispatcher reads `event_store.type` as a plain `TEXT` column; rows written by
 * an older build can name events this build has never heard of. That is an expected
 * condition, so it is a predicate, not an assertion.
 */
export function isEventName(raw: string): raw is EventName {
  return EVENT_NAME_SET.has(raw)
}

/** The catalog entry for a known name. Total, because `Name` is proven by the type. */
export function catalogEntry<Name extends EventName>(name: Name): (typeof EVENT_CATALOG)[Name] {
  return EVENT_CATALOG[name]
}

/** The Zod schema for a known name, for validating a payload at a boundary. */
export function schemaFor<Name extends EventName>(
  name: Name,
): (typeof EVENT_CATALOG)[Name]['schema'] {
  return EVENT_CATALOG[name].schema
}

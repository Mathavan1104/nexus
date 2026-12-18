# NEXUS — Phase 5: Agent Architecture (Cortex)

> Document 05 of the design series. Consistent with `BRIEF.md`, ADR-000..ADR-019, and the
> product vision (doc 01). This document specifies the Cortex runtime (ADR-010) precisely
> enough to implement: the typed state-graph model, executor, checkpoint/resume semantics,
> the ToolRegistry and v1 tool catalog, the permission model, the twelve-agent roster, the
> Chief-of-Staff orchestration pattern, the autonomous cadence, and failure handling.
> Everything here runs locally; the only socket out is the ModelGateway (ADR-009).

## Table of contents

1. [Cortex runtime specification](#1-cortex-runtime-specification)
2. [ToolRegistry and the v1 tool catalog](#2-toolregistry-and-the-v1-tool-catalog)
3. [Safety and permissions](#3-safety-and-permissions)
4. [The agent roster](#4-the-agent-roster)
5. [Orchestration: the Chief-of-Staff pattern](#5-orchestration-the-chief-of-staff-pattern)
6. [Autonomous operation: the scheduled cadence](#6-autonomous-operation-the-scheduled-cadence)
7. [Failure handling](#7-failure-handling)
8. [Worked example: the Weekly Review agent end-to-end](#8-worked-example-the-weekly-review-agent-end-to-end)
9. [Open questions](#9-open-questions)

---

## 1. Cortex runtime specification

Cortex lives in `packages/ai/src/cortex/`. It executes **typed state graphs**: an agent is
a versioned graph definition; a run is one execution of that graph over a Zod-schema'd
state object, checkpointed to SQLite after every node.

### 1.1 The graph model

```ts
// packages/ai/src/cortex/graph.ts
export type NodeKind = 'llm' | 'tool' | 'compute' | 'branch' | 'approval-gate' | 'subagent';

export interface AgentGraph<S extends z.ZodObject<z.ZodRawShape>> {
  name: string;                    // 'weekly-review', unique in the AgentCatalog
  version: number;                 // bumped on any structural change; runs pin a version
  stateSchema: S;                  // the single source of truth for run state shape
  entry: string;                   // id of the first node
  nodes: Record<string, CortexNode<z.infer<S>>>;
  edges: CortexEdge<z.infer<S>>[];
  budget: BudgetSpec;              // per-run defaults; caller may only lower them
  permissionTier: 'read' | 'suggest' | 'act';  // ceiling for every tool this graph binds
}

export interface CortexEdge<State> {
  from: string;
  to: string;
  when?: { label: string; predicate: (s: State) => boolean };  // required on branch fan-out
}
```

Every node returns a **state patch**, never a whole state. The executor merges the patch,
then validates the merged object against `stateSchema` — a node that produces an invalid
state fails immediately rather than corrupting downstream nodes.

```ts
export type NodeResult<State> =
  | { patch: Partial<State> }                       // normal completion
  | { patch: Partial<State>; suspend: Suspension }; // approval-gate / ask_user parks the run

export interface CortexNode<State> {
  id: string;
  kind: NodeKind;
  timeoutMs: number;               // hard per-node ceiling, enforced with AbortSignal
  retry: RetryPolicy;              // see section 7.1; defaults per kind
  run: NodeSpec<State>;            // discriminated on kind, sketched below
}
```

Per-kind `NodeSpec` shapes:

- **`llm`** — `{ tier: 'reasoning' | 'standard' | 'fast'; promptId: string;
  buildInput: (s) => PromptVars; outputSchema: z.ZodType; maxOutputTokens: number }`.
  The call goes through ModelGateway; the output is Zod-parsed with up to 2 re-asks on
  schema mismatch (ADR-003), the parse failure appended to the retry prompt.
- **`tool`** — `{ tool: string; buildInput: (s) => unknown; assign: (s, out) => Partial<S> }`.
  The tool must exist in the ToolRegistry and its permission level must not exceed the
  graph's `permissionTier`. Checked at graph registration, not at runtime — misconfigured
  graphs fail to load, not mid-run.
- **`compute`** — `{ fn: (s) => Partial<S> }`. **Must be pure and deterministic** (no I/O,
  no `Date.now()`, no randomness — clock and RNG are injected via state if needed). This
  is a hard rule because resume correctness depends on it (section 1.4).
- **`branch`** — no body; routing is entirely in outgoing `when` edges, evaluated in
  declaration order, first match wins; a `default` edge (no predicate) is mandatory.
  Predicates must be pure for the same reason compute nodes must.
- **`approval-gate`** — `{ buildRequest: (s) => ApprovalRequest; onApprove: (s, decision)
  => Partial<S>; onReject: (s, decision) => Partial<S>; expiresAfterHours: number }`.
  Suspends the run (section 3.2).
- **`subagent`** — `{ spawn: (s) => ChildSpec[]; joinPolicy: 'all' | 'any' |
  { required: string[] }; assign: (s, results) => Partial<S> }`. Spawns child AgentRuns
  and suspends until the join policy is satisfied (section 5).

**Trade-off — patches over reducers.** LangGraph-style channel reducers allow concurrent
node writes; we deliberately run nodes strictly sequentially per run (parallelism comes
from subagent children, which are separate runs). Sequential execution makes checkpoints a
total order, makes the Inspector timeline trivially readable, and removes a whole class of
merge bugs. The cost — no intra-run parallelism — is real but small: the slow steps are
LLM calls, and those parallelize cleanly as child runs when it matters.

### 1.2 Persistence model

Three tables in `packages/db` (Prisma models `AgentRun`, `AgentCheckpoint`,
`EffectJournal`; snake_case in SQLite):

```
agent_run
  id            TEXT PK (cuid2)     graph_name     TEXT      graph_version  INTEGER
  workspace_id  TEXT                status         TEXT      -- FSM below
  parent_run_id TEXT NULL           depth          INTEGER   -- 0 for roots
  trigger       TEXT                -- 'schedule:<cronId>' | 'event:<eventId>' | 'user:<sessionId>' | 'parent:<runId>'
  budget_json   TEXT                spent_json     TEXT      -- {tokens, costUsd, steps, wallClockMs}
  correlation_id TEXT               created_at / started_at / finished_at
  error_json    TEXT NULL           resume_count   INTEGER DEFAULT 0

agent_checkpoint
  run_id TEXT   seq INTEGER         -- (run_id, seq) PK, seq strictly increasing
  node_id TEXT  state_json TEXT     -- full validated state AFTER the node's patch
  spent_json TEXT                   -- cumulative budget consumption at this point
  created_at
  -- also written once at seq=0 with the validated initial state, before any node runs

effect_journal
  id TEXT PK    run_id TEXT   node_id TEXT   invocation INTEGER  -- ordinal within node (retries share it? no — see 1.4)
  tool TEXT     input_json TEXT
  status TEXT   -- 'intent' | 'committed'
  output_json TEXT NULL             committed_at DATETIME NULL
  UNIQUE(run_id, node_id, invocation)
```

`AgentRun` is an ADR-013 FSM:

```
queued → running → waiting_approval → running → … → succeeded
                 ↘ failed | cancelled | budget_exceeded | expired | poisoned
running → cancelling → cancelled
```

Checkpoint writes are one SQLite transaction containing: the checkpoint row, the
`spent_json` update on `agent_run`, and an `agent_step` row written (per-node progress is a
row plus an SSE frame, **not** a domain event — CONTRACTS C5: the event store is for
cross-context meaning, and node chatter nobody subscribes to would swamp it) appended to the
event store (ADR-006). One fsync per node is the price of perfect resumability; at
personal scale (a node every few seconds at worst) it is unmeasurable.

### 1.3 The executor loop

The executor runs inside `apps/engine` as a job handler (`agent.run.execute` job type —
agents ride the ADR-005 job system; there is no separate agent scheduler process).

```
loop:
  1. status check     — if run.status = 'cancelling' → finalize as cancelled; stop.
  2. budget check     — steps+1 ≤ maxSteps; elapsed ≤ maxWallClockMs; for llm nodes,
                        spent.costMicroUsd + worstCaseCost(node) ≤ maxMicroUsd (worst case =
                        maxOutputTokens at the tier's per-token price + prompt estimate).
                        Breach → finalize as budget_exceeded (salvage, section 7.3); stop.
  3. resolve node     — entry node, or the target of the edge chosen after the previous
                        node (branch: evaluate `when` predicates against current state).
                        No outgoing edge → finalize as succeeded.
  4. execute node     — with AbortSignal wired to: node timeoutMs, remaining wall-clock,
                        and the cancellation poller. Per-kind execution as in 1.1.
  5. merge + validate — apply patch, stateSchema.parse(merged). Parse failure → node
                        failure (not silent truncation).
  6. checkpoint       — transactional write per 1.2 (checkpoint + spend + event).
  7. suspend?         — if the node returned a Suspension (approval-gate, ask_user,
                        subagent join): set status accordingly, write the wake condition
                        (approval id / question id / child run ids), release the worker.
                        The run resumes via a new `agent.run.execute` job enqueued by the
                        approval decision handler / child-completion event consumer.
  8. goto 1.
```

Suspension is **not** a blocked worker thread: a suspended run holds no memory and no
worker slot; it is rows in SQLite plus a wake condition. This is what makes hundreds of
pending approvals or week-long gate expiries free.

**Cancellation** is cooperative and two-phase: the UI (or a parent run) sets
`status = 'cancelling'`; the executor observes it at the top of the loop and also via the
AbortSignal mid-node (ModelGateway aborts the stream; tools receive the signal and should
return early — read tools may just be killed, act tools finish their single transaction or
don't start it). The final checkpoint is retained; a cancelled run is inspectable exactly
like a failed one.

**Timeouts** exist at three nested levels, innermost wins: per-node `timeoutMs`, per-run
`maxWallClockMs`, and the job system's per-job timeout (set to `maxWallClockMs` + 60 s
grace so the job layer only fires if the executor itself is wedged — that path is the
crash-recovery path, section 1.4).

### 1.4 Resume semantics — exactly what is replayed vs restored

The engine process can die at any instant (power loss, OOM, kill). On engine startup, a
recovery sweep finds `agent_run` rows in `running` whose job lease is dead and enqueues
resume jobs. Resume is defined by one sentence and three rules:

> **Completed nodes are restored, never replayed; the interrupted node is re-executed
> from the last checkpointed state; act-effects are deduplicated by the effect journal.**

1. **Restored:** the executor loads the highest-`seq` checkpoint and continues from the
   edge out of that node. Nothing before it re-runs — no LLM call is repeated, no tool is
   re-invoked, no cost is re-spent. This is why compute/branch purity matters: edge
   selection after restore re-evaluates predicates against the checkpointed state and must
   choose the same edge it would have chosen before the crash.
2. **Re-executed:** the node that was in flight when the process died has no checkpoint,
   so it runs again from the same input state. For `llm` nodes this at worst re-spends
   tokens (the gateway's response cache, keyed on prompt-version + input hash per
   ADR-009, usually absorbs even that). For `compute`/`branch` it is free by purity. For
   `tool` nodes, see rule 3. `resume_count` increments; at 3 the run is poisoned
   (section 7.2) instead of resumed — a run that kills the engine repeatedly must not
   keep doing so.
3. **Act-effect dedup:** every `act`-tier tool invocation writes an `effect_journal` row
   with `status='intent'` in its own transaction *before* executing, then performs its
   domain mutation **and** flips the row to `'committed'` (storing the output) **in one
   SQLite transaction**. On re-execution the tool runner checks the journal first:
   `committed` → return the recorded output without re-doing anything (exactly-once
   observed effect); `intent` → the mutation transaction never committed, so the effect
   did not happen — safe to execute again. Because effect + journal-flip are atomic in
   SQLite, the journal is never wrong. This property is exactly why ADR-005 chose
   DB-transactional jobs over Redis; Cortex inherits it for free. Read and suggest tools
   skip the journal — re-running them is harmless (suggest tools create proposal rows
   idempotently keyed on `runId:nodeId`).

### 1.5 Budget enforcement

`BudgetSpec = { maxTokens: number; maxMicroUsd: number; maxSteps: number;
maxWallClockMs: number; maxChildren: number; maxDepth: number }`.

Budgets are enforced by the executor and the gateway, never by prompt instructions:

- **Steps** and **wall-clock**: checked at loop top (1.3 step 2). Suspended time (waiting
  at a gate) does *not* count against wall-clock — `maxWallClockMs` measures execution
  time, summed across resume segments; gates have their own `expiresAfterHours`.
- **Tokens/cost**: the executor pre-reserves worst case before each `llm` node and each
  `costClass:'model'` tool; ModelGateway debits actuals into `spent_json` at the
  checkpoint. The gateway additionally enforces its own per-day global budgets (ADR-009)
  — a run can be individually under budget and still be refused by the gateway on an
  over-budget day, which surfaces as a designed `budget_exceeded` outcome with salvage,
  not an error.
- **Children**: a `subagent` node leases part of the parent's *remaining* budget to each
  child (the ChildSpec names the lease). Child spend debits the parent transactionally on
  child completion; unused lease returns. The sum of leases can never exceed remaining
  parent budget, so a delegation tree can never outspend its root grant.

---

## 2. ToolRegistry and the v1 tool catalog

### 2.1 The tool contract

```ts
// packages/ai/src/cortex/tools/registry.ts
export interface ToolDef<I extends z.ZodType, O extends z.ZodType> {
  name: string;                       // snake_case, unique
  description: string;                // shown to LLM nodes that select tools, and in Inspector
  input: I;
  output: O;
  permission: 'read' | 'suggest' | 'act';
  costClass: 'free' | 'compute' | 'model';
  // 'free'    — SQLite reads/writes, microseconds
  // 'compute' — heavier local work (embedding search, graph sweep, statistics)
  // 'model'   — internally calls ModelGateway; debits the run's token/cost budget
  execute(ctx: ToolCtx, input: z.infer<I>, signal: AbortSignal): Promise<z.infer<O>>;
}
// ToolCtx: { workspaceId, runId, nodeId, agentName, db (repositories only), gateway,
//            mandate: StandingMandate | null }
```

Tools receive repositories, never a raw connection — workspace scoping (ADR-008) and the
effect journal are applied in one place. Tools **cannot** import network modules; a lint
rule (`no-restricted-imports` on `http`, `https`, `net`, `undici`, `fetch` usage) plus a
test that walks the registry and asserts no tool's module graph reaches a socket API make
"local-only" a checked property, not a convention.

### 2.2 v1 tool catalog (19 tools)

| Tool | Permission | Cost | What it does |
|---|---|---|---|
| `search_knowledge` | read | compute | Full ADR-011 hybrid retrieval (BM25 + cosine + RRF + spreading activation) over the corpus; returns chunks with node ids and scores. |
| `get_entity` | read | free | Load one entity by id with its Insight contract (ADR-019) and FSM state. |
| `traverse_graph` | read | free | Neighborhood expansion from a node: recursive CTE, edge-type filter, max 3 hops, decay-weighted. |
| `query_metrics` | read | free | Named analytic queries (window-function SQL): `revenue_trend`, `runway`, `task_throughput`, `focus_hours`, `retention_curve`, `habit_adherence`, `pipeline_by_stage`, `score_deltas`. Enum-guarded — not free-form SQL. |
| `recall_memory` | read | compute | Retrieve semantic + procedural memories (ADR-012) relevant to a query, with confidence and provenance. |
| `list_events` | read | free | Episodic slice of the event store: time range + event-type filter + entity filter. |
| `get_run_artifacts` | read | free | Outputs of prior AgentRuns (own graph or children) — how parents read child results and how weekly reads daily. |
| `read_user_file` | read | free | Read a file the user imported or placed under `./data/files/`; path-sandboxed to that root (no `..`, no symlink escape — resolved path must be inside the root). |
| `write_draft` | suggest | free | Create/update a document node in `draft` state, linked to its sources; idempotent on `runId:nodeId`. |
| `propose_tasks` | suggest | free | Create a `Proposal` entity containing a task/project tree; renders in the ApprovalTray; nothing enters the real task list until accepted. |
| `propose_edges` | suggest | free | Machine-suggested graph links (marked `machine_proposed`, per vision 5.4). |
| `propose_decision` | suggest | free | Draft a `Decision` entity with structured options and EV fields, in `draft` state for the user to take up. |
| `ask_user` | suggest | free | Post a question card to the user and **suspend the run** (same machinery as approval gates); answer lands in state on resume. |
| `create_task` | act | free | Create a real Task (used to commit an accepted Proposal). |
| `update_task_state` | act | free | Drive a Task FSM transition via its command handler (never raw column writes). |
| `link_entities` | act | free | Write confirmed graph edges. |
| `update_scores` | act | compute | Recompute the algorithmic-floor Insight scores for an entity set and persist with algorithm version + input snapshot (ADR-019). |
| `record_memory` | act | free | Write a semantic memory with provenance event ids (ADR-012). |
| `schedule_job` | act | free | Create/update a row in the recurring-schedule table (how Automation Engineer installs automations and reviews are re-tuned). The most powerful tool in the catalog — always gated, never mandated (section 3.3). |
| `publish_document` | act | free | Promote a draft document to `published` (reports, briefings) and emit `insights.report.published@1`. |

That is 8 read, 5 suggest, 7 act — one over the count because `ask_user` straddles
categories; it is classified `suggest` since it creates a user-facing card but mutates no
domain state.

Deliberate omission: there is no `run_llm` tool. LLM calls are `llm` *nodes* so the
executor sees and budgets every one; a tool that hid model calls inside itself would
bypass step-level tracing. (`costClass:'model'` exists only for tools like
`search_knowledge` when its optional rerank stage is enabled.)

---

## 3. Safety and permissions

### 3.1 The three tiers

- **read** — the agent can look at anything in its workspace and produce *ephemeral*
  output (its final state, shown in the Inspector). It cannot create even a draft.
- **suggest** — read, plus creating proposal-shaped artifacts: drafts, proposed tasks,
  proposed edges, draft decisions, questions. Suggest output is visible and useful but
  inert — nothing an agent suggests changes what the Execution Engine, scores, or
  briefings treat as real until the user accepts it.
- **act** — suggest, plus real domain mutations via act tools. Every act invocation is
  either (a) downstream of an approval-gate node that was approved in this run, or
  (b) covered by a standing mandate (3.3). The tool runner enforces this — an act tool
  called without an approval or mandate in scope throws, fails the node, and the
  violation is logged. Defense in depth: graph registration already prevents binding act
  tools into lower-tier graphs; the runtime check catches graph-author mistakes.

The tier is a property of the *graph*, the strictest place it can live: an agent cannot
escalate itself at runtime, and the Inspector can display "what can this agent ever do?"
statically.

### 3.2 Approval-gate UX

An `approval-gate` node produces an `approval_request` row: `{ id, runId, nodeId, title,
summaryMd, payloadJson, riskNote, expiresAt, status: pending | approved | rejected |
edited | expired }`. The run suspends (holds nothing in memory).

- Requests surface in the **ApprovalTray** — a dock badge with a count, never a modal
  (vision principle 7). Each card shows: what will happen (rendered concretely — the
  actual task titles, the actual edges), which agent asked and why (one-click provenance
  into the run's Inspector timeline), the budget already spent, and expiry.
- Actions: **Approve** (keyboard `y`), **Reject** (`n`, with optional one-line reason —
  written to the event store; recurring rejection reasons are gold for the Adapt stage of
  the core loop), **Edit-then-approve** (the payload is editable where the request schema
  allows — e.g. trim two tasks from a proposed plan; the edited payload is what
  `onApprove` receives), or ignore until expiry.
- Expiry (default 72 h, per-node override) transitions the run to `expired` — a designed
  terminal state with salvage, not a failure. Silence means no.

### 3.3 Standing mandates

"Side-effectful actions route through an approval gate **by default**" (ADR-010). The
deliberate exception is a `standing_mandate` row the user grants explicitly:
`{ agentName, tool, scopeJson, constraintJson, expiresAt, revokedAt }` — e.g. *Knowledge
Curator may `link_entities` when edge confidence ≥ 0.85, max 200 edges/week* or *Learning
Coach may `update_scores` on flashcard retention nightly*. Mandates are visible and
revocable in one place (Settings → Agents → Mandates), every mandated action still writes
the effect journal and event store, and a weekly digest line reports what mandates did.
`schedule_job` and `update_task_state` on user-created tasks are never mandatable —
changing what runs automatically, and changing what the user said they'd do, always ask.

**Trade-off.** Mandates reintroduce autonomy risk in exchange for killing approval
fatigue on provably low-stakes maintenance. The mitigations are scope constraints
enforced in the tool runner (not trusted to the agent), rate caps, and total visibility.
Without mandates, the Curator would generate 40 approval cards a week and the user would
rubber-stamp them — which is worse safety, not better.

### 3.4 Spend caps and the no-network rule

Per-agent spend is capped twice: the graph's `BudgetSpec.maxMicroUsd` per run, and a
per-agent daily ceiling table (`agent_spend_cap`: agentName, dailyUsd) checked by the
gateway using its per-call log. Defaults ship conservative (scheduled report runs
$0.15–$0.60 each; orchestrator runs $1.50) and are user-editable next to the SpendMeter
in the Inspector. When a cap trips, the run finishes on its algorithmic floor where one
exists (ADR-019) or salvages (7.3).

The no-network rule restated as enforcement, not policy: agents execute only registry
tools + gateway calls; the registry is lint- and test-verified socket-free (2.1); the
gateway is the single module allowed to open a connection (ADR-009). There is no
"browser tool" and no "http tool" to misuse — the capability is absent, not forbidden.

---

## 4. The agent roster

Conventions: every agent below is one registered `AgentGraph`. **Inputs** arrive as the
validated initial state (seq-0 checkpoint). All agents read shared context through
`search_knowledge` / `recall_memory` / `traverse_graph` — none has private storage
(section 5.2). Node lists are the real graph shapes (edges are linear unless noted).

### 4.1 Planner — tier: act

- **Mission.** Turn a goal into a project/milestone/task tree with dependencies, effort
  estimates, and priorities — proposed, approved, then committed.
- **Triggers.** User-invoked ("plan this goal"); event-driven on `goal.created`.
- **Inputs.** Goal id; planning horizon; user constraints (hours/week available).
- **Tools.** `get_entity`, `traverse_graph`, `recall_memory`, `query_metrics`
  (task_throughput — plans calibrate against real velocity), `propose_tasks`,
  `create_task`, `link_entities`.
- **Outputs.** Committed task tree with dependency edges; planning-rationale draft doc.
- **Graph.** `load_goal_context` (tool) → `draft_decomposition` (llm, reasoning) →
  `validate_structure` (compute: dependency cycle check, effort-sum sanity vs. horizon,
  orphan check) → `propose_plan` (tool: propose_tasks) → `await_approval`
  (approval-gate; edit-then-approve is the expected path) → `commit_plan` (tool:
  create_task + link_entities batch).

### 4.2 Researcher — tier: suggest

- **Mission.** Deep synthesis over the **local corpus only**: multi-angle retrieval,
  contradiction surfacing, evidence-graded synthesis. Honestly scoped: NEXUS has no web
  access (ADR-000), so the Researcher's contract is *"what does everything you've
  captured say about X — and what does it not say?"* Its most valuable output is often
  the **gap report**: named sub-questions the corpus cannot answer, which become
  capture/reading suggestions rather than hallucinated filler. It never presents an
  ungrounded claim as a finding; every claim in a memo carries source node ids.
- **Triggers.** User-invoked; delegated by orchestrator or Strategy Consultant.
- **Inputs.** Research question; optional scope filter (node types, date range, project).
- **Tools.** `search_knowledge`, `traverse_graph`, `get_entity`, `list_events`,
  `recall_memory`, `read_user_file`, `write_draft`, `propose_edges`.
- **Outputs.** Research memo (draft doc) with per-claim citations, a contradictions
  section (`contradicts` edge proposals), and the coverage-gap list.
- **Graph.** `decompose_question` (llm, standard: 3–6 sub-questions) →
  `retrieve_evidence` (tool; loops sub-questions via a branch edge back to itself until
  all are retrieved, max 8 iterations) → `synthesize` (llm, reasoning) →
  `grade_and_cite` (compute: verify every claim maps to retrieved chunk ids; strip or
  flag those that don't) → `save_memo` (tool: write_draft + propose_edges).

### 4.3 Writer — tier: suggest

- **Mission.** Produce prose artifacts — proposals, posts, summaries, letters — from
  graph context, in the user's voice (procedural memory holds style patterns learned
  from accepted edits).
- **Triggers.** User-invoked; delegated (CEO and reviews delegate narration here).
- **Inputs.** Brief (what, audience, length, tone); source node ids.
- **Tools.** `search_knowledge`, `get_entity`, `recall_memory`, `read_user_file`,
  `write_draft`.
- **Outputs.** Draft document linked to sources; never publishes (its callers gate that).
- **Graph.** `gather_context` (tool) → `outline` (llm, standard) → `draft` (llm,
  reasoning) → `self_critique_and_revise` (llm, standard: checklist critique — factual
  grounding against context, tone match, length; one revision pass) → `save_draft` (tool).

### 4.4 Developer — tier: suggest

- **Mission.** Technical thinking over the user's *imported* technical material: draft
  specs, decompose technical tasks, write code snippets and review notes as draft
  artifacts. Honestly scoped: v1 has no code-execution sandbox and no repo integration —
  the Developer reasons about code the user placed under `./data/files/`, and its output
  is documents, not commits.
- **Triggers.** User-invoked; delegated by Planner for technical goals.
- **Inputs.** Task/idea id; relevant file paths.
- **Tools.** `read_user_file`, `search_knowledge`, `get_entity`, `write_draft`,
  `propose_tasks`.
- **Outputs.** Spec/snippet/review draft; proposed technical task breakdown.
- **Graph.** `load_material` (tool) → `plan_approach` (llm, reasoning) →
  `draft_artifact` (llm, reasoning) → `annotate_risks` (llm, standard: edge cases,
  unknowns, testing notes) → `save_outputs` (tool).

### 4.5 CEO — tier: act

- **Mission.** The executive synthesizer: owns Weekly/Monthly/Quarterly Business Reviews,
  frames the highest-leverage decision, and arbitrates between advisor outputs by
  drafting Decision entities (never by overruling — section 5.4).
- **Triggers.** Scheduled (business review cadence, section 6); user-invoked.
- **Inputs.** Review period; business workspace scope.
- **Tools.** `query_metrics`, `get_run_artifacts`, `list_events`, `recall_memory`,
  `propose_decision`, `write_draft`, `publish_document`; spawns subagents.
- **Outputs.** Published business review; 0–3 draft Decisions; delegation artifacts.
- **Graph.** `assess_state` (tool: metrics + events) → `delegate_analyses` (subagent:
  Financial Analyst + Marketing Advisor, joinPolicy `{required: ['financial']}`) →
  `synthesize` (llm, reasoning) → `frame_decisions` (llm reasoning + tool:
  propose_decision) → `publish_review` (approval-gate → publish_document).

### 4.6 Marketing Advisor — tier: suggest

- **Mission.** Diagnose funnel/content/positioning from captured marketing data (logged
  leads, content nodes, deal outcomes) and recommend the highest-leverage marketing
  action. No market data exists beyond what the user captured — it says so when thin.
- **Triggers.** Delegated by CEO; user-invoked; monthly Opportunity Report contributor.
- **Inputs.** Period; funnel scope.
- **Tools.** `query_metrics` (pipeline_by_stage), `search_knowledge`, `list_events`,
  `write_draft`, `propose_tasks`.
- **Outputs.** Diagnosis memo; proposed experiments as tasks-with-hypotheses.
- **Graph.** `load_funnel` (tool) → `diagnose` (llm, reasoning) → `recommend` (llm,
  standard) → `save_proposals` (tool).

### 4.7 Financial Analyst — tier: suggest

- **Mission.** Runway, burn, revenue trends, anomaly detection over imported
  transactions. The numbers are computed by deterministic tools (ADR-019 floor); the
  model only interprets them — the memo's every figure comes from `query_metrics`, so
  the agent cannot misreport arithmetic.
- **Triggers.** Scheduled (monthly Financial Report); delegated by CEO; event-driven on
  `business.runway.updated@1` when the delta exceeds the user's threshold.
- **Inputs.** Period; alert context if event-triggered.
- **Tools.** `query_metrics` (runway, revenue_trend), `list_events`, `get_entity`,
  `write_draft`, `propose_decision`.
- **Outputs.** Financial report draft; anomaly flags; draft Decision when a structural
  choice is implied (pricing, expense cut).
- **Graph.** `pull_financials` (tool) → `compute_indicators` (compute: EWMA deltas,
  burn variance, anomaly z-scores — pure, over pulled data) → `interpret` (llm,
  reasoning) → `save_report` (tool).

### 4.8 Health Coach — tier: suggest

- **Mission.** Trends and correlations over manually logged health data, with statistical
  honesty (minimum-sample gates, caveated phrasing — vision 5.6); propose small
  interventions as trackable experiments.
- **Triggers.** Scheduled (weekly Health Report); event-driven when an EWMA crossing
  fires (energy trending down ≥ 4 days).
- **Inputs.** Period; triggering signal if any.
- **Tools.** `query_metrics` (habit_adherence, focus_hours + health series),
  `recall_memory`, `write_draft`, `propose_tasks`, `propose_decision` (for intervention
  experiments framed as decisions with review dates).
- **Outputs.** Health report; at most one proposed intervention at a time (restraint is
  a feature).
- **Graph.** `pull_series` (tool) → `compute_trends` (compute: EWMA, lagged Pearson
  with sample-size gate) → `interpret` (llm, standard) → `save_outputs` (tool).

### 4.9 Learning Coach — tier: act

- **Mission.** Retention analytics, weak-concept surfacing, review-load balancing,
  learning-path proposals toward stated learning goals.
- **Triggers.** Scheduled (weekly Learning Report); event-driven on review-session
  completion when failure rate spikes.
- **Inputs.** Period; learning goals in scope.
- **Tools.** `query_metrics` (retention_curve), `traverse_graph` (concept dependencies),
  `get_entity`, `write_draft`, `propose_tasks` (path steps), `update_scores` (retention
  strength refresh — the one mandated act, nightly, algorithmic).
- **Outputs.** Learning report; proposed path adjustments; refreshed retention scores.
- **Graph.** `pull_retention` (tool) → `analyze_gaps` (compute: weak concepts by
  strength × centrality) → `plan_adjustments` (llm, standard) → `apply_and_report`
  (tool: mandated update_scores + write_draft; path changes go via propose_tasks).

### 4.10 Strategy Consultant — tier: suggest

- **Mission.** Pressure-test ideas and decisions: expected-value analysis, red-team
  argument, risk enumeration (Maya's audit-offering flow in vision §3); author the
  weekly Risk Report.
- **Triggers.** User-invoked on an idea/decision; delegated by CEO; scheduled (Risk
  Report); invoked by orchestrator on conflict (5.4).
- **Inputs.** Target entity id (idea, decision, plan); analysis mode (assess | red-team
  | risk-sweep).
- **Tools.** `get_entity`, `search_knowledge`, `query_metrics`, `recall_memory`
  (including calibration memories — "you underestimate delivery 1.4×"), `list_events`,
  `write_draft`, `propose_decision`.
- **Outputs.** Assessment memo with EV table and named risks; red-team addendum on
  Decision entities; Risk Report.
- **Graph.** `frame` (llm, standard) → `gather_evidence` (tool) → `analyze_ev`
  (compute: Σ(p×impact), opportunity cost vs. top-ranked alternative — vision 5.7) →
  `red_team` (llm, reasoning: argue against the leading option) → `save_assessment`
  (tool).

### 4.11 Automation Engineer — tier: act

- **Mission.** With no external services to automate (ADR-000), automation means NEXUS
  itself: mine the event store for repetitive user patterns ("every Monday you manually
  create the same three tasks", "you re-run this query weekly") and propose standing
  schedules, capture templates, and mandate candidates. It is the agent that grows the
  autonomous layer — always through gates, since its act tool is `schedule_job`.
- **Triggers.** Scheduled (monthly pattern sweep); user-invoked ("automate this").
- **Inputs.** Lookback window; optional target pattern.
- **Tools.** `list_events`, `query_metrics`, `recall_memory`, `write_draft`,
  `schedule_job` (gated, never mandated).
- **Outputs.** Automation proposals (what, trigger, what it will do, projected time
  saved); installed schedule rows on approval.
- **Graph.** `mine_patterns` (compute: sequence-frequency mining over event store) →
  `evaluate_candidates` (llm, standard: is this worth automating; false-positive check)
  → `propose_automations` (tool: write_draft) → `await_approval` (approval-gate) →
  `install` (tool: schedule_job).

### 4.12 Knowledge Curator — tier: act

- **Mission.** Graph gardening: link orphan nodes, propose duplicate merges, refresh
  stale summaries, flag contradictions — the maintenance that makes "the graph is the
  product" true without user toil.
- **Triggers.** Scheduled (weekly sweep); event-driven when orphan-node count crosses a
  threshold.
- **Inputs.** Sweep scope (full | recent | node-type).
- **Tools.** `traverse_graph`, `search_knowledge`, `get_entity`, `link_entities`
  (mandated: confidence ≥ 0.85, ≤ 200/week), `propose_edges` (below threshold),
  `update_scores` (mandated: centrality refresh), `write_draft` (summaries as drafts),
  `ask_user` (ambiguous duplicates).
- **Outputs.** Confirmed high-confidence edges; merge/edge proposals; refreshed
  summaries; a one-line digest of what it did (quiet, not silent).
- **Graph.** `sweep` (tool) → `score_candidates` (compute: similarity + co-occurrence +
  type rules) → `route` (branch: per-candidate confidence) → `auto_link` (tool,
  mandated) / `propose` (tool) → `summarize_and_digest` (llm standard + write_draft).

---

## 5. Orchestration: the Chief-of-Staff pattern

### 5.1 The orchestrator

The **Chief of Staff** is itself a Cortex graph (`chief-of-staff`, tier act, maxDepth 2)
— not a special runtime mode. Multi-agent work is the `subagent` node kind doing its job:

- **Decompose.** `plan_delegation` (llm, reasoning) maps the request to specialists and
  produces `ChildSpec[]`: `{ graphName, initialState, budgetLease, required }`.
- **Spawn.** The `subagent` node creates child `agent_run` rows (`parent_run_id`,
  `depth = parent.depth + 1`) and enqueues their `agent.run.execute` jobs; children run
  concurrently in the engine's worker pool. The parent suspends on the join condition —
  holding no worker while children work.
- **Join.** Each child terminal state emits `agents.run.completed@1`; a consumer checks the
  parent's join policy and, when satisfied, enqueues the parent's resume job. `all` waits
  for every child; `{required: [...]}` proceeds when required children finish, treating
  optional stragglers/failures as noted gaps (7.1).
- **Aggregate.** The parent reads child outputs via `get_run_artifacts` — outputs are
  graph nodes (drafts, proposals) plus final child state, not private messages.

Delegation limits, enforced by the executor at spawn time: `maxDepth = 2` (orchestrator →
specialist → helper; a helper cannot spawn), `maxChildren` per run (default 5), and
budget leases per 1.5 — so the delegation tree is bounded in depth, width, and dollars by
construction. **Trade-off:** depth 2 forbids elaborate agent hierarchies; that is the
point. Deep delegation chains are where multi-agent systems dissolve into unaccountable
token furnaces; every NEXUS delegation is one Inspector click from its root intent.

### 5.2 Shared memory, no private scratchpads

Agents share context exclusively through the system's durable layers:

1. **The graph** — child outputs are draft/proposal nodes linked to their subjects;
   any later agent retrieves them via ADR-011 like any other knowledge.
2. **Memory layers (ADR-012)** — semantic/procedural memories written via
   `record_memory` are readable by every agent through `recall_memory`, with provenance.
3. **Run state** — the parent passes initial state down and reads final state + artifacts
   up. Sibling children do not talk to each other mid-flight; if a step needs another
   step's output, that is sequencing, expressed as graph edges in the parent.

Banned: agent-private files, in-memory blackboards, and hidden channels. The rule buys
three properties worth its cost in flexibility: everything any agent "knows" is
inspectable in one place; a crashed orchestration loses nothing (all interchange is in
SQLite); and improving retrieval improves *inter-agent* communication for free.

### 5.3 Context packing

The parent never pastes its whole context into children (token multiplication). A
`ChildSpec.initialState` carries: the task framing, entity *ids* in scope, and retrieval
hints — children pull their own context through tools. This keeps each child's spend
proportional to its actual need and keeps context assembly in one audited pipeline.

### 5.4 Conflict resolution: the Decision entity is the arbitration record

Two agents will eventually recommend contradictory actions (Financial Analyst: *cut the
content budget*; Marketing Advisor: *double content output*). Resolution protocol:

1. **Detection.** The aggregating parent's `synthesize` step (or the briefing selector,
   for proposals from independent runs) detects that two live proposals conflict —
   structurally when they touch the same entity with opposing transitions, semantically
   via an llm check in the synthesis prompt.
2. **Neither wins.** Agents never overrule each other, and the orchestrator does not
   silently pick. Conflicting proposals are withdrawn from the ApprovalTray as separate
   items.
3. **A Decision is drafted** (`propose_decision`) with each recommendation as a
   structured option: the sponsoring agent's argument, EV estimate, and provenance (run
   ids). The Strategy Consultant may be spawned for a red-team pass across options.
4. **The user decides.** The Decision entity records the choice, rationale, and — via
   its review-by date — the eventual outcome (vision 5.7).
5. **The system learns.** The outcome writes semantic memories with provenance to both
   original runs; future syntheses recall which advisor's reasoning proved out in which
   contexts.

The Decision entity is thus the permanent arbitration record: what was contested, who
argued what, what was chosen, what happened. Disagreement becomes calibration data
instead of a hidden coin-flip.

---

## 6. Autonomous operation: the scheduled cadence

All cadence rows live in the ADR-005 scheduler table; each fires a job that starts the
producing agent's run. Every artifact is a document node; delivery is a dock-badge count
and a briefing section — never a modal, never a popup (vision principle 7).

| Artifact | Default schedule | Producing agent | Inputs | Output |
|---|---|---|---|---|
| Morning Briefing | daily 06:30 | Chief of Staff (thin run: algorithmic selector → llm narration) | overnight score deltas, due reviews, deadlines, risk flags, staged plan | Briefing doc, opens on first launch of the day |
| Evening Review | daily 21:00 | Chief of Staff (scaffold only — the review is the user's 3 minutes) | day's events, staged confirmations, one adaptive question | Completed review + labeled events |
| Weekly Review | Sun 17:00 | Chief of Staff (delegates per §8) | week's events, plan-vs-actual, subagent reports | Weekly Review doc + next-week proposed plan |
| Monthly Review | 1st, 07:00 | CEO | month rollup, weekly reviews, decision outcomes due | Monthly Review doc |
| Quarterly Review | Jan/Apr/Jul/Oct 1st | CEO + Strategy Consultant (subagent) | quarter metrics, goal progress, decision ledger | Quarterly Review + draft strategy Decisions |
| Annual Review | Jan 2, 08:00 | CEO (full delegation fan-out) | year event store, all quarterlies | Annual Review + proposed annual goals |
| Business Report | Mon 07:30 | CEO | pipeline, delivery, revenue week-over-week | Business section doc (feeds Monday briefing) |
| Learning Report | Sat 09:00 | Learning Coach | retention curves, review telemetry, path progress | Learning Report |
| Health Report | Sun 09:00 | Health Coach | logged series, habit adherence, correlations | Health Report |
| Financial Report | 1st, 07:30 | Financial Analyst | transactions, burn, runway | Financial Report |
| Risk Report | Wed 07:30 | Strategy Consultant | risk-score deltas, stale commitments, silent clients, slippage | Risk Report |
| Opportunity Report | 15th, 07:30 | CEO + Marketing Advisor | idea cluster scores, pipeline whitespace, capacity | Opportunity Report |

**Tuning and silencing.** Each row above is backed by a `report_subscription` row:
`{ reportType, cronExpr, enabled, deliveryMode: 'open' | 'badge' | 'archive', budgetUsd }`.
The CadenceSettings surface edits them directly; "silence" is `deliveryMode:'archive'`
(still produced if enabled — reviewable when wanted) or `enabled:false` (not produced;
its inputs still exist because scoring jobs are independent of reporting).

**Quiet by default.** Three mechanisms prevent notification fatigue, in priority order:

1. **Interruption budget** (hard rule): two scheduled surfacings per day — the briefing
   and the review. Every other artifact lands as a badge increment and a line in the
   *next* briefing. Threshold-crossing risk flags are the only exception, and thresholds
   are user-set.
2. **Engagement decay**: reports unopened 3 consecutive cycles are automatically
   downgraded (`open → badge → archive`), with a notice line in the briefing — restraint
   is visible (the Inspector shows suppressed/downgraded items), so trust survives it.
   Re-opening an archived report upgrades it back one level.
3. **Digest merging**: multiple artifacts landing the same morning are folded into one
   briefing section with links, never separate notifications.

---

## 7. Failure handling

### 7.1 Retry semantics per node kind

| Kind | Retryable failure | Policy |
|---|---|---|
| `llm` | Output fails Zod parse | Up to 2 re-asks in the same attempt, parse error appended to the prompt (ADR-003); then node failure. |
| `llm` | Gateway transport/5xx/rate-limit | Gateway-level backoff (3 tries, exp + jitter); response cache consulted first. |
| `llm` | Budget refusal | **Not retried.** Designed outcome → `budget_exceeded` + salvage. |
| `tool` (read/suggest) | `SQLITE_BUSY`, transient I/O | 3 retries, 50/200/800 ms + jitter. Suggest re-runs are safe (idempotent on `runId:nodeId`). |
| `tool` (act) | Any failure | **Never blindly retried.** Consult effect journal: `committed` → done, proceed; `intent` → effect never happened, one re-execution; second failure → node failure. |
| `compute` / `branch` | Any throw | **No retry.** Pure code that throws is a bug; retrying reproduces it. Node failure with stack preserved. |
| `approval-gate` | Expiry | Not a failure: run → `expired`, salvage applies. |
| `subagent` | Required child fails | Node failure (parent fails with pointer to child run). |
| `subagent` | Optional child fails | Join proceeds; the gap is recorded in state and must be surfaced in the aggregate ("Marketing analysis unavailable — run failed"), never papered over. |

A failed node fails the run (`failed` status) — Cortex has no automatic run-level retry.
Whether to re-attempt is the *trigger's* decision: scheduled reports re-attempt once
after 30 minutes (their job's retry policy), then wait for the next cycle; user-invoked
runs surface a "Retry from last checkpoint" button instead of auto-retrying — a run that
failed after spending $0.40 should not silently spend it again.

### 7.2 Poison runs

A run is **poisoned** — status `poisoned`, never auto-resumed — when (a) `resume_count`
reaches 3 (it keeps being interrupted, plausibly killing the engine itself), or (b) its
job crashes the worker without a catchable error twice. Poisoned runs are quarantined
exactly like ADR-005 poison jobs: full state retained, prominent Inspector flag, and a
manual "resume anyway" / "salvage and close" choice for the user. The recovery sweep
skips them, so one pathological run can never wedge the engine's restart loop.

### 7.3 Partial-output salvage

Failure rarely destroys value: by checkpoint design, everything before the failed node is
intact. On any terminal-but-unsuccessful state (`failed`, `budget_exceeded`, `expired`,
`cancelled`, `poisoned`):

- Artifacts already created (drafts, proposals) persist, tagged `from_incomplete_run` —
  visible in the run's Inspector page and on the artifact itself, so a half-finished
  memo is never mistaken for a finished one. They are excluded from briefing selection
  unless the user promotes them.
- The final checkpoint state is browsable; for report agents whose early nodes computed
  the algorithmic floor, the salvage panel offers "publish floor version" (the ADR-019
  degradation path: numbers without narration).
- Suggest artifacts in the ApprovalTray from that run are withdrawn (their premise may be
  stale) but linked from the salvage panel.

### 7.4 What the Inspector shows for a failed run

The RunTimeline view (ADR-016), for any run, failed ones especially: the node sequence
with per-node status, duration, and cost; per-node **state diff** (the patch, rendered);
for `llm` nodes the exact prompt (version id) and raw response; for `tool` nodes input,
output, and effect-journal rows; budget consumption bars (tokens/cost/steps/wall-clock
against limits); the failing node's error with stack and attempt history; the trigger
provenance (which schedule/event/user action started it, with correlation id linking web
request → job → run → model calls); child-run links; and the action row — *Retry from
last checkpoint*, *Salvage*, *Discard*. Nothing about a failure is inferred from logs —
the run's whole story is queryable rows.

---

## 8. Worked example: the Weekly Review agent end-to-end

`weekly-review` graph, version 3, tier act, budget `{ maxTokens: 60_000, maxMicroUsd:
0.60, maxSteps: 24, maxWallClockMs: 600_000, maxChildren: 3, maxDepth: 1 }` (it is
spawned by Chief of Staff in the full cadence; shown here as a root run for clarity).

State schema (abridged):

```ts
const WeeklyReviewState = z.object({
  period: z.object({ start: z.string(), end: z.string() }),
  metrics: MetricsSlice.optional(),          // plan-vs-actual, throughput, score deltas
  childReports: z.array(ChildReportRef).optional(),
  narrative: z.string().optional(),
  proposedPlan: ProposedPlan.optional(),     // next week's task/plan proposal
  approval: ApprovalOutcome.optional(),
  publishedDocId: z.string().optional(),
});
```

Lifecycle, step by step:

1. **Trigger.** Sunday 17:00 — the engine's scheduler tick matches the `weekly_review`
   cron row and enqueues job `agent.run.execute` with an idempotency key
   `weekly-review:2026-W29` (a crashed scheduler cannot double-fire the week).
2. **Run creation.** The job handler creates `agent_run` (status `queued` → `running`,
   trigger `schedule:weekly_review`), validates initial state
   `{ period: { start: '2026-07-13', end: '2026-07-19' } }` against the schema, and
   writes **checkpoint seq 0**.
3. **Node `gather_metrics`** (tool: `query_metrics` — task_throughput, score_deltas,
   focus_hours; then `list_events` for plan-vs-actual). Pure reads, ~40 ms. Patch sets
   `metrics`. **Checkpoint seq 1** (state + spent + `agent_step` row, one transaction).
4. **Node `delegate_domain_reports`** (subagent). Spawns two children with budget leases
   carved from the remaining $0.58: `learning-report` ($0.15) and `health-report`
   ($0.15), joinPolicy `{ required: [] }` — both optional. Parent suspends (status
   `running`, wake condition = both child terminal events; no worker held).
   *Suppose the engine process is killed here.* On restart, the recovery sweep finds the
   children `running` with dead leases and resumes them per section 1.4; the parent's
   wake condition is untouched. Nothing from steps 1–3 re-executes.
5. **Children complete.** Each writes its report as a draft doc and finishes
   (`agents.run.completed@1` events debit leases back: actual child spend $0.11 + $0.09).
   The join consumer sees the condition met and enqueues the parent's resume job.
   Parent resumes at the `subagent` node's assign step: patch sets `childReports` with
   the two draft-doc ids (fetched via `get_run_artifacts`). **Checkpoint seq 2.**
6. **Node `synthesize_narrative`** (llm, reasoning, promptId `weekly-review.narrative@5`).
   Input built from `metrics` + child report summaries (ids only; text pulled via
   retrieval — section 5.3). Output schema: `{ narrative, wins: string[], slippages:
   string[], leverPoints: string[] }`. First response drops a required field → 1 re-ask
   with the parse error; second response validates. Gateway debits 14,820 tokens /
   $0.19. **Checkpoint seq 3.**
7. **Node `draft_next_week`** (llm, reasoning): proposes next week's plan — 6 tasks with
   priorities and one deliberate drop ("no path to any active goal" — wasted-effort
   rule). Patch sets `proposedPlan`. **Checkpoint seq 4.**
8. **Node `compose_review`** (tool: `write_draft`): assembles the Weekly Review document
   — narrative, metric tables (rendered from `metrics`, not model output), links to
   child reports, the proposed plan. Draft doc `doc_01J...W29` created, idempotent on
   `runId:compose_review`. **Checkpoint seq 5.**
9. **Node `approve_plan`** (approval-gate, expires 72 h). Writes `approval_request`
   ("Adopt next week's plan: 6 tasks, 1 drop — view diff"), emits
   `agent.run.waiting_approval`, status → `waiting_approval`. The ApprovalTray badge
   increments. Sunday evening, the user opens it, removes one task
   (**edit-then-approve**), hits `y`. The decision handler stores the edited payload,
   emits `agent.approval.granted`, enqueues resume. `onApprove` patches
   `approval = { outcome: 'edited', payload }`. **Checkpoint seq 6.**
10. **Node `commit_plan`** (tool: `create_task` ×5 + `link_entities`, act tier,
    authorized by the granted approval). Each call: journal `intent` row → domain
    mutation + `committed` flip in one transaction. Five `task.created` events land in
    the outbox; enrichment jobs will score the new tasks tonight. **Checkpoint seq 7.**
11. **Node `publish`** (tool: `publish_document`): the draft flips to published,
    `insights.report.published@1 { reportType: 'weekly_review', docId }` emits; the notification
    row makes `web` push an SSE badge event. **Checkpoint seq 8.**
12. **Finalize.** No outgoing edge → status `succeeded`, `finished_at` set,
    `agents.run.completed@1` emitted. Totals: 9 checkpoints, 2 child runs, $0.31 spent of
    $0.60, one approval, zero modals.
13. **Aftermath.** Monday's 06:30 briefing job selects the published review and the
    committed plan as its top section. The user's Tuesday edit of one task priority is
    an event that — via provenance to run and prompt version — becomes calibration
    signal for `weekly-review.narrative@6`. The loop closes (vision §6).

---

## 9. Open questions

No ADR conflicts. Three genuine openings for later documents:

1. **Approval batching ergonomics.** If several agents gate within one cadence window
   (weekly review + curator sweep + automation proposal), the tray shows 3+ cards at
   once despite each agent being individually restrained. Candidate: a "Sunday decisions"
   digest view that batches pending approvals into one keyboard-driven pass. Owner: UI
   system doc (07); measure against Explanation Engagement Trust Ratio before building.
2. **Cross-run proposal conflict detection.** Section 5.4 detects conflicts within an
   orchestration and via the briefing selector for independent runs; structural detection
   (two proposals touching the same entity) is cheap, but *semantic* conflict between
   independent runs currently rides on briefing-selector LLM checks. Is a dedicated
   nightly conflict-sweep job (compute + fast-tier) worth its cost? Owner: doc 06 (API)
   for the proposal-index shape; decide after v1 telemetry shows real collision rates.
3. **Developer agent execution sandbox.** The Developer is honestly scoped to
   draft-only in v1 (4.4). A local sandboxed runner (child process, no network, fs
   jailed to a scratch dir) would upgrade it materially and stay within ADR-000 —
   but process-sandboxing is real security surface and deserves its own design pass.
   Owner: roadmap doc (08) as a post-v1 candidate; revisit only if imported-code
   workflows show up in actual usage.

# NEXUS — Phase 2: System Architecture

> Document 02 of the design series. Binding inputs: `BRIEF.md`, ADR-000..ADR-019 in
> `00-foundational-decisions.md`, and the product vision in `01-product-vision.md`.
> Everything here is implementable under the constraint charter: local-first, SQLite (WAL)
> as the only datastore, exactly two processes, one external socket (the LLM chat API via
> the ModelGateway). Docs 03–06 must follow the module boundaries in section 4 mechanically.

## Table of contents

1. [System context and two-process topology](#1-system-context-and-two-process-topology)
2. [Monorepo package graph and dependency rules](#2-monorepo-package-graph-and-dependency-rules)
3. [Platform kernel (cross-cutting tables and services)](#3-platform-kernel-cross-cutting-tables-and-services)
4. [Bounded contexts](#4-bounded-contexts)
5. [Command flow and query flow](#5-command-flow-and-query-flow)
6. [Worked example: "user completes a task"](#6-worked-example-user-completes-a-task)
7. [Event catalog v1](#7-event-catalog-v1)
8. [The NEXUS Job Engine](#8-the-nexus-job-engine)
9. [Internal plugin architecture](#9-internal-plugin-architecture)
10. [State machines](#10-state-machines)
11. [Realtime: SSE and notification tailing](#11-realtime-sse-and-notification-tailing)
12. [Caching and rate limiting](#12-caching-and-rate-limiting)
13. [Security and privacy](#13-security-and-privacy)
14. [Performance budgets and failure modes](#14-performance-budgets-and-failure-modes)
15. [Future extraction path](#15-future-extraction-path)
16. [Open questions](#16-open-questions)

---

## 1. System context and two-process topology

```mermaid
flowchart LR
    U[User] -->|browser, keyboard-first| W

    subgraph machine [User's machine — everything below is local]
        subgraph web [apps/web — Next.js process]
            W[tRPC routers + SSE hub + UI]
        end
        subgraph engine [apps/engine — Node process]
            E[Job Engine + Outbox Dispatcher + Scheduler + Cortex agents]
        end
        DB[(./data/nexus.db<br/>SQLite WAL)]
        FS[./data/ — logs, config,<br/>local ONNX model, backups, imports]
        W <-->|reads + command writes| DB
        E <-->|reads + job/enrichment writes| DB
        W --> FS
        E --> FS
    end

    W -->|ModelGateway only| LLM[LLM chat API]
    E -->|ModelGateway only| LLM
```

The **only** arrow leaving the machine is ModelGateway → LLM API (ADR-009). There is no
arrow between `web` and `engine`: they never speak HTTP, sockets, or IPC. The database is
the bus (ADR-002). Three coordination mechanisms, all rows:

| Mechanism | Written by | Read by | Purpose |
|---|---|---|---|
| `event_store` (outbox) | web (commands) and engine (job side effects) | engine `OutboxDispatcher` | Fan out domain events to consumers as jobs |
| `job` table | both (enqueue), engine (claim/execute) | engine worker pool | All background work |
| `notification` table | engine (and web for its own echoes) | web `NotificationTailer` → SSE | Push server-side changes to the UI |

**What `web` owns.** The HTTP surface (bound to `127.0.0.1`), session auth, all tRPC
command and query handlers, interactive LLM chat streaming (its own ModelGateway calls,
because token streaming must not hop through the DB), the SSE hub, the in-process read
caches, and the static UI. Web executes *synchronous* work only: a mutation validates,
transitions, persists, and returns in tens of milliseconds. Web never runs jobs.

**What `engine` owns.** The Job Engine (section 8), the `OutboxDispatcher`, the cron
`Scheduler`, all enrichment/scoring/memory/briefing jobs, all Cortex agent runs, the local
ONNX embedder, backups (`VACUUM INTO`), and DB maintenance (WAL checkpoint, notification
pruning). The engine has no HTTP server at all — its UI is the Inspector inside `web`,
reading the same tables.

**Why two processes and not one.** A briefing generation or agent run can hold the CPU for
seconds and the LLM for a minute; Next.js request latency must never depend on that. Two
processes also give crash isolation: a poisoned job can kill the engine and the user can
still read, search, and mutate — the outbox guarantees the engine catches up on restart
(section 14). The cost — cross-process coordination — is exactly what the outbox + jobs +
notifications design pays for once, in one place.

**SQLite discipline (both processes).** **Two connections per process, one file** —
corrected from "one connection" by the M0 spike
([docs/spikes/M0-prisma-better-sqlite3.md](spikes/M0-prisma-better-sqlite3.md)): Prisma's
driver adapter is a factory that creates and owns its own connection, and cannot be handed
an existing better-sqlite3 instance. Prisma owns schema/migrations/typed CRUD; our own
connection owns read-heavy raw SQL (FTS5, recursive CTEs, window functions, vector scans).

**The transaction rule this makes binding:** any write that must be atomic across both
layers — every domain write plus its outbox event (ADR-006) — is driven by
`prisma.$transaction`, with raw statements issued through `tx.$executeRaw` /
`tx.$queryRaw` so they run inside Prisma's transaction. `sqlite.transaction()` is
synchronous and cannot await a Prisma call; using it for mixed work would commit before
the promise settled and lose atomicity silently. It is therefore permitted only for
pure-raw work touching no Prisma model (index rebuilds, FTS re-population, cache warms).
`packages/db` exports a `withTransaction(fn)` helper as the only supported write path, so
the correct route is also the easy one.

Pragmas on open: `journal_mode=WAL` (persistent in the file header, so it applies to
Prisma's connection too), `busy_timeout=5000` (passed to Prisma's connection via the
adapter's `timeout` option), `foreign_keys=ON`, `synchronous=NORMAL` on our connection —
Prisma's stays at SQLite's default `FULL`, which is not configurable through the adapter
and is the right default anyway for the connection carrying domain writes. All write transactions use `BEGIN IMMEDIATE` (grabs the write lock up
front, so a read→write upgrade can never deadlock against the other process) and are kept
under ~50 ms — bulk engine work (imports, embedding sweeps) commits in chunks of ≤500 rows
so web mutations always get the writer within `busy_timeout`.

---

## 2. Monorepo package graph and dependency rules

The package list is fixed by ADR-001. The allowed-dependency matrix (a package may import
only packages listed in its row):

| Package | May import | Never imports |
|---|---|---|
| `packages/config` | — (leaf: tsconfig, eslint, tailwind preset, zod env schema) | anything |
| `packages/events` | `config` | `core`, `db` (the catalog is pure schemas + types) |
| `packages/core` | `events`, `config` | `db`, `ai`, `api`, `ui` — **core defines repository/store interfaces; it never touches Prisma** |
| `packages/db` | `core`, `events`, `config` | `ai`, `api`, `ui` (db implements core's interfaces) |
| `packages/ai` | `core`, `db`, `events`, `config` | `api`, `ui` |
| `packages/api` | `core`, `db`, `ai`, `events`, `config` | `ui` |
| `packages/ui` | `config` | everything else (pure presentation; data arrives as props) |
| `apps/web` | `api`, `ui`, `core`, `db`, `ai`, `events`, `config` | `apps/engine` |
| `apps/engine` | `core`, `db`, `ai`, `events`, `config` | `api`, `ui`, `apps/web` |

Two further rules inside `packages/core`:

1. **Context barrels.** Each bounded context lives at `packages/core/src/<context>/` and
   exports its public surface only through `<context>/index.ts`. Deep imports
   (`@nexus/core/src/execution/internal/*`) are a lint error.
2. **Context layering (acyclic).** A context may *synchronously call* only contexts in
   strictly lower layers (section 4 preamble). Everything upward or sideways flows through
   events. This is what makes future extraction (section 15) a mechanical exercise.

**Enforcement.** Three mechanisms, all in `pnpm verify` (ADR-017):

- **dependency-cruiser** with `packages/config/depcruise.config.cjs` encoding the matrix
  above plus the context-layer rules as `forbidden` entries, e.g.:

  ```js
  { name: "core-no-db", severity: "error",
    from: { path: "^packages/core" }, to: { path: "^packages/db" } },
  { name: "ctx-no-deep-imports", severity: "error",
    from: { path: "^packages/core/src/(?<ctx>[^/]+)/" },
    to:   { path: "^packages/core/src/(?!\\k<ctx>)[^/]+/(?!index\\.ts$)" } },
  { name: "ctx-layering", severity: "error",
    from: { path: "^packages/core/src/(execution|cognitive|business|learning|health|decision)/" },
    to:   { path: "^packages/core/src/(memory|agents|insights)/" } }
  ```

- **eslint** `no-restricted-imports` mirrors the deep-import ban with better in-editor
  feedback (dependency-cruiser is the authority; eslint is the fast local signal).
- **pnpm strict node linker**: a package can only import what its `package.json` declares,
  so phantom cross-package dependencies are impossible at install time.

Trade-off: two overlapping linters cost config duplication; we accept it because
dependency-cruiser sees the whole graph (cycles, orphans) while eslint gives per-file
feedback in the editor — boundary violations must be *annoying immediately*, not at verify.

---

## 3. Platform kernel (cross-cutting tables and services)

A small set of tables belongs to no business context. They live in the migrations under a
`kernel` namespace and are accessed only through kernel services (in `packages/events`,
`packages/db`, `packages/core/src/kernel/`):

| Table | Purpose | Service owner |
|---|---|---|
| `event_store` | Append-only outbox + timeline + audit log (ADR-006) | `OutboxWriter` (events), `OutboxDispatcher` (engine) |
| `event_consumer_offset` | `(consumer_name, last_seq)` — dispatcher progress | `OutboxDispatcher` |
| `job`, `job_run`, `schedule` | Job Engine (section 8) | `JobEngine` (engine), `JobEnqueuer` (both) |
| `notification` | Realtime push rows (section 11) | `Notifier` (both), `NotificationTailer` (web) |
| `model_call`, `model_cache`, `model_budget` | ModelGateway traces, response cache, budgets (ADR-009/016) | `ModelGateway` (ai) |
| `engine_heartbeat` | Single row: engine pid, boot time, `beat_at`, ephemeral public key (section 13) | engine main loop |
| `migration_history`, `app_meta` | Schema version, install id, data-dir layout version | `packages/db` |

Every domain table in every context carries `workspace_id` with repository-layer scoping
(ADR-008). Kernel tables carry it where rows are workspace-owned (`event_store`, `job`,
`notification`) and omit it where machine-global (`engine_heartbeat`, `model_budget`).

---

## 4. Bounded contexts

**Layering (binding).** Synchronous calls flow only downward; all upward/sideways flow is
events. Layers: **L0** Identity → **L1** Knowledge → **L2** Execution, Cognitive, Business,
Learning, Health, Decision (peers; may query L0–L1 only, never each other) → **L3** Memory
→ **L4** Agents → **L5** Insights/Autonomy. `api` and `web` may call any context's public
interface; `Insights` composes everything and is called by nobody but `api` and jobs.

The peer rule at L2 is the load-bearing decision: Cognitive does not query Execution for
"how many sessions today" — it consumes `execution.session.ended` events and maintains its
own `cognitive_snapshot`. This duplicates a little state and buys total module
independence, which is precisely how "one system, no silos" stays extensible: modules
integrate through the event stream, not through each other's schemas.

Format per context: **R** responsibilities · **I** public interface (exported from the
context barrel) · **T** owned tables · **E** emits · **C** consumes.

### 4.1 Identity (L0)
- **R:** local account, optional passphrase lock, sessions, workspaces, settings, secrets.
- **I:** commands `CreateWorkspace`, `SetPassphrase`, `Unlock`, `Lock`, `UpdateSettings`;
  queries `getSession`, `getSettings`; service `SecretsService.get/put(name)` (the only
  code that touches ciphertext — section 13).
- **T:** `user`, `workspace`, `session`, `settings`, `secret`.
- **E:** `identity.workspace.created`, `identity.settings.updated`, `identity.unlocked`.
- **C:** — (nothing; L0 consumes no domain events).

### 4.2 Knowledge (L1)
- **R:** the graph substrate: typed nodes and edges for every entity, text chunking,
  embeddings storage, FTS5 index maintenance, file import pipelines, QuickCapture landing.
- **I:** commands `CreateNode`, `UpdateNode`, `ArchiveNode`, `LinkNodes`, `ConfirmEdge`,
  `RejectEdge`, `ImportFile`; queries `getNode`, `neighborhood(nodeId, depth, edgeTypes)`
  (recursive CTE), `lexicalSearch(query)` (FTS5/BM25); stores `GraphStore`, `VectorStore`
  (interfaces in core, implementations in db — ADR-011; `packages/ai` composes them into
  the hybrid `RetrievalPipeline`).
- **T:** `node`, `edge`, `node_alias`, `chunk`, `chunk_embedding` (BLOB Float32), `chunk_fts` (FTS5 virtual),
  `import_batch`, `import_mapping` (remembered CSV column maps).
- **E:** `knowledge.node.created/updated/archived`, `knowledge.edge.proposed/confirmed`,
  `knowledge.import.completed`.
- **C:** every `*.created` domain event (mirrors domain entities as nodes via the
  `graph.mirror-entity` job — one consumer, driven by the EntityTypeRegistry §9).

### 4.3 Execution (L2)
- **R:** goal → project → milestone → task hierarchy, dependencies with cycle detection,
  focus sessions, daily plan, priority formula (the flagship algorithmic floor).
- **I:** commands `CreateGoal`, `ActivateGoal`, `DecomposeGoal` (enqueues Planner agent),
  `CreateTask`, `PlanTask`, `StartTask`, `CompleteTask`, `DropTask`, `BlockTask`,
  `AddDependency`, `StartFocusSession`, `EndFocusSession`, `PublishDailyPlan`; queries
  `taskBoard(filter)`, `goalTree(goalId)`, `criticalPath(goalId)`, `todayPlan()`.
- **T:** `goal`, `project`, `milestone`, `task`, `task_dependency`, `focus_session`,
  `daily_plan`, `daily_plan_item`.
- **E:** `execution.goal.*`, `execution.project.*`, `execution.task.*`,
  `execution.session.*`, `execution.plan.published` (full list §7).
- **C:** `insights.recommendation.accepted` (creates the accepted task),
  `agents.run.completed` for Planner runs (stages proposed trees behind approval).

### 4.4 Cognitive (L2)
- **R:** cognitive-state estimates: energy, focus capacity, decision fatigue, deep-work
  index, burnout risk — EWMA formulas over self-reports + session telemetry (vision §5.1).
- **I:** commands `LogSelfReport(energy, mood, stress)`; queries `currentCapacity()`,
  `capacityForecast(day)`, `indexHistory(name, range)`.
- **T:** `self_report`, `cognitive_snapshot` (daily computed indices + inputs snapshot),
  `burnout_flag`.
- **E:** `cognitive.report.logged`, `cognitive.indices.updated`, `cognitive.burnout.flagged`.
- **C:** `execution.session.*`, `execution.task.completed`, `health.log.recorded`,
  `learning.review.answered` (all as telemetry inputs to its jobs).

### 4.5 Business (L2)
- **R:** durable business model: companies, clients, deals (stage FSM), offers, invoices,
  transactions; computed cash position, burn, runway, revenue trends, KPI snapshots.
- **I:** commands `CreateClient`, `CreateDeal`, `AdvanceDealStage`, `RecordTransaction`,
  `CreateInvoice`, `MarkInvoicePaid`; queries `financeSummary()`, `pipeline()`,
  `clientHealth(clientId)`, `kpiHistory(name)`.
- **T:** `company`, `client`, `deal`, `offer`, `invoice`, `bank_transaction`,
  `kpi_snapshot`.
- **E:** `business.client.created`, `business.deal.stage_changed`,
  `business.transaction.recorded`, `business.invoice.paid`, `business.runway.updated`,
  `business.kpi.snapshotted`.
- **C:** `knowledge.import.completed` (finance CSV batches → transactions),
  `execution.task.completed` (delivery status on client-linked work).

### 4.6 Learning (L2)
- **R:** concepts' retention state, flashcards, SM-2-family spaced repetition, review
  queue, learning paths. Concepts themselves are Knowledge nodes; Learning owns retention.
- **I:** commands `ApproveCards`, `AnswerReview(cardId, grade)`, `CreateLearningPath`;
  queries `dueQueue()`, `retention(conceptNodeId)`, `learningVelocity(range)`.
- **T:** `flashcard`, `review_answer`, `retention_state` (per concept: stability S, ease,
  next_due), `learning_path`, `learning_path_step`.
- **E:** `learning.cards.generated`, `learning.review.answered`,
  `learning.concept.weakened`, `learning.path.advanced`.
- **C:** `knowledge.import.completed` (note imports → `learning.generate-cards` job),
  `knowledge.node.created` where kind=`concept`.

### 4.7 Health (L2)
- **R:** manual health logging, habits with streaks, minimum-sample-gated correlation
  surfacing (vision §5.6).
- **I:** commands `LogHealth(sleep, exercise, nutrition, energy, mood)`, `CreateHabit`,
  `CheckHabit`, `PauseHabit`; queries `healthTrends(range)`, `habitBoard()`,
  `correlations()`.
- **T:** `health_log`, `habit`, `habit_log`, `correlation_finding` (with sample size and
  confidence — honesty is schema-enforced).
- **E:** `health.log.recorded`, `health.habit.completed`, `health.habit.streak_broken`,
  `health.correlation.found`.
- **C:** `cognitive.indices.updated` (productivity side of correlation pairs),
  `insights.review_cycle.completed` (evening review embeds health logging).

### 4.8 Decision (L2)
- **R:** decisions as first-class entities: options, EV math, opportunity cost, red-team
  pass, outcome follow-ups, calibration data.
- **I:** commands `CreateDecision`, `AddOption`, `Decide`, `RecordOutcome`; queries
  `openDecisions()`, `decisionJournal(range)`, `calibrationCurve()`.
- **T:** `decision`, `decision_option`, `decision_outcome`.
- **E:** `decision.created`, `decision.decided`, `decision.outcome.recorded`.
- **C:** `insights.flag.raised` where kind=`decision_review_due` (outcome follow-up nudges
  are Insights' job; Decision owns the data).

### 4.9 Memory (L3)
- **R:** the four ADR-012 layers: episodic (event store + LLM day summaries), semantic
  (facts with confidence + provenance), procedural (inferred patterns). Working memory is
  in-process per conversation and owns no tables.
- **I:** commands `CorrectMemory`, `DeleteMemory` (provenance-cascading); queries
  `recall(query, k)` (delegates to ai RetrievalPipeline scoped to memory),
  `memoriesAbout(nodeId)`, `patterns(kind)`.
- **T:** `memory` (kind: semantic|procedural, confidence, decay params), `memory_source`
  (memory_id ↔ event seq — the provenance edge), `episode_summary`.
- **E:** `memory.written`, `memory.corrected`, `memory.consolidated`,
  `memory.pattern.inferred`.
- **C:** everything (its extraction/consolidation jobs read the event stream wholesale;
  that is its nature — memory is a fold over the event store).

### 4.10 Agents (L4)
- **R:** Cortex runtime (ADR-010): typed state-graph execution, per-node SQLite
  checkpoints, budgets, approval gates, the ToolRegistry, agent trace persistence.
- **I:** commands `StartAgentRun(agentId, input)`, `CancelRun`, `ResolveApproval`;
  queries `runStatus(runId)`, `runTrace(runId)`, `pendingApprovals()`; registry
  `ToolRegistry.register(toolSpec)` (tools are contributed by other contexts' manifests §9
  but *executed* under Agents' budget/approval regime).
- **T:** `agent_run`, `agent_checkpoint` (Zod-schema'd state blob per node), `agent_step`
  (trace), `approval_request`.
- **E:** `agents.run.started/completed/failed/cancelled`, `agents.approval.requested`,
  `agents.approval.resolved`.
- **C:** `insights.briefing.requested` (briefing narration runs as constrained agent),
  schedule-driven standing mandates (Curator sweeps) arrive as jobs, not events.

### 4.11 Insights/Autonomy (L5)
- **R:** the Insight contract store (ADR-019) for every entity; scorer orchestration;
  briefings; evening/weekly review cycles; risk flags; recommendations and their
  engagement telemetry (AGR); the Inspector's provenance queries.
- **I:** commands `RequestBriefing(kind)`, `StartReviewCycle(kind)`, `SubmitReviewAnswer`,
  `ActOnRecommendation`, `DismissRecommendation`, `SetFlagThreshold`; queries
  `insightFor(entityRef)`, `briefing(date)`, `openFlags()`, `recommendations(surface)`,
  `provenance(scoreId | recommendationId)` (the "why?" chain), `agrMetrics()`.
- **T:** `insight` (entity_ref, summary, importance, priority, confidence, risk,
  suggested_actions, forecast, algo_version, model_call_id, input_snapshot, computed_at),
  `briefing`, `briefing_item`, `review_cycle`, `review_answer`, `flag`, `recommendation`,
  `recommendation_engagement`.
- **E:** `insights.score.updated`, `insights.briefing.ready`, `insights.flag.raised`,
  `insights.recommendation.created/accepted/dismissed`,
  `insights.review_cycle.completed`.
- **C:** effectively all L1–L4 events — each registered scorer (§9) declares which events
  dirty which entities; the `insights.recompute` job is the fan-in point.

---

## 5. Command flow and query flow

### Command flow (every mutation, no exceptions)

```
keystroke → tRPC procedure (packages/api router, Zod input schema)
  → session guard (Identity: valid session, workspace scope injected into ctx)
  → command handler (packages/core/src/<ctx>/commands/<verb>-<noun>.ts)
      1. VALIDATE     domain invariants beyond the wire schema (cycle check, state guards)
      2. AUTHORIZE    workspace scoping via repository (ADR-008); single-user ≠ no scoping
      3. LOAD         aggregate via repository interface (impl in packages/db)
      4. TRANSITION   pure FSM function: (state, command) → { state', events[] } (§10)
      5. PERSIST      one BEGIN IMMEDIATE transaction:
                        - aggregate row UPDATE/INSERT
                        - OutboxWriter.append(events) → event_store (same tx, ADR-006)
                        - optional JobEnqueuer.enqueue(...) when a job must be
                          transactional with the write (e.g. import batches)
      6. RESPOND      typed result to the client; correlation id from ctx flows into
                      every event, job, log line, and model call it caused (ADR-016)
```

Handlers are synchronous and fast; anything slow (LLM, embedding, scoring) is a job. The
transaction in step 5 is *the* atomicity guarantee of the whole system: state change and
its announcement commit or roll back together — this is why we can afford at-least-once
delivery everywhere downstream (idempotent consumers, §8).

### Query flow

Queries never touch aggregates or FSMs. Each context exposes query services
(`packages/core/src/<ctx>/queries/`) whose implementations in `packages/db` are tailored
SQL: views (`view_task_board`, `view_pipeline`), window functions for trends, recursive
CTEs for graph/goal-tree shapes (ADR-007, CQRS-lite). tRPC query procedures call them
directly; TanStack Query caches client-side keyed by procedure+input, invalidated by SSE
channels (§11). Reads are microsecond-cheap in-process SQLite — we deliberately do *not*
materialize read models in v1; the query-service seam is where materialization lands later
without API changes.

---

## 6. Worked example: "user completes a task"

Maya finishes the Meridian proposal. Every layer, event, and job named.

**Synchronous path (web process, one round trip, target < 25 ms):**

1. Task focus view, `Cmd+Enter` → `CommandPalette`'s active-entity action invokes
   `trpc.execution.task.complete.mutate({ taskId: "tsk_01J..." })` (optimistic UI marks it
   done immediately).
2. `packages/api/src/routers/execution.ts` → Zod-parses input → session guard resolves
   `workspaceId`, mints `correlationId`.
3. `CompleteTask` handler (`packages/core/src/execution/commands/complete-task.ts`):
   `TaskRepository.load` → guard: current state must allow `COMPLETE` → `taskMachine`
   transition `active --COMPLETE--> done`, returning
   `execution.task.completed@1 { taskId, projectId, goalIds, completedAt, activeSessionId }`.
4. `UnitOfWork` (packages/db) commits in one `BEGIN IMMEDIATE` tx: `task.status='done'`,
   `event_store` append (seq assigned), done.
5. Response returns; TanStack Query reconciles the optimistic update.

**Asynchronous path (engine process, seconds):**

6. `OutboxDispatcher` (polling `event_store` every 200 ms past its
   `event_consumer_offset`) reads the new event and enqueues one job per subscribed
   consumer from the EventConsumerRegistry, each with idempotency key
   `<consumer>:<event.seq>`:
   - `execution.cascade-unblock` — reads `task_dependency`; dependents blocked solely by
     this task transition `blocked --UNBLOCK--> planned`, each appending
     `execution.task.unblocked@1` (new events → new dispatch cycle).
   - `insights.recompute` — the ScorerRegistry maps this event to dirty entities: the
     task, its project, its goals, and all former dependents. Each scorer recomputes its
     floor — the priority formula re-evaluates deadline urgency, goal-path impact, and
     dependency criticality for the dirtied set — and writes `insight` rows with
     `algo_version` and `input_snapshot`. Appends `insights.score.updated@1`; writes
     `notification(channel='scores', …)`.
   - `cognitive.refresh-indices` — completion + the session telemetry updates the
     deep-work EWMA in `cognitive_snapshot`; appends `cognitive.indices.updated@1`.
   - `business.refresh-delivery` — the task's graph edges reach `client:Meridian`, so
     client delivery status refreshes; no threshold crossed, no event.
7. Dispatcher cycle for `insights.score.updated` enqueues `insights.evaluate-flags`: rule
   pass over fresh scores. Rule `next_action` fires — the goal's new top-priority
   unblocked task (the Northgate check-in, priority now 81) crosses the recommendation
   threshold → INSERT `recommendation(kind='next_action', evidence=[score ids, event
   seqs])`, append `insights.recommendation.created@1`, write
   `notification(channel='reco')`.
8. If online and within budget, `insights.narrate-recommendation` (enqueued by the same
   rule, `standard` tier) asks the ModelGateway for the one-line phrasing; the floor text
   ("Next: Northgate check-in — unblocked, deadline proximity") already renders meanwhile
   (ADR-019). The narration UPDATE writes another `notification('reco')`.

**Push path (web process, < 500 ms after each engine write):**

9. `NotificationTailer` polls `notification` (`id > cursor`, 300 ms cadence, cheap
   `PRAGMA data_version` pre-check), publishes to the in-process `RealtimeHub`; the SSE
   route streams `id: <notificationId>` events per channel.
10. The client `RealtimeClient` maps `scores` → invalidate task-board queries (list
    re-ranks live) and `reco` → dock badge + palette "Next up" row. Maya sees her list
    re-rank and a suggestion appear roughly two seconds after the keystroke — and the
    "why?" affordance on it opens the Inspector provenance chain: recommendation →
    evidence score ids → input snapshots → event seqs → the completion she just made.

---

## 7. Event catalog v1

**Naming.** `context.entity.verb_past` — lowercase, dot-separated, verb in past tense
(events are facts). **Versioning rules:** every event carries integer `version` (start 1).
Additive optional payload fields do not bump the version. Renames, removals, type or
semantic changes bump it. Producers emit only the latest version; `packages/events` keeps
a Zod schema per `(name, version)` plus pure upcaster functions `v(n) → v(n+1)`;
consumers always receive the latest shape (the dispatcher upcasts on read). Events are
immutable — the store is never rewritten. Envelope (all events):
`{ seq, id: cuid2, name, version, workspaceId, actor: 'user'|'agent:<id>'|'system',
entityRef: { type, id }, occurredAt, correlationId, causationId, payload }`.

| # | Event | Payload sketch (beyond envelope) |
|---|---|---|
| **Identity** | | |
| 1 | `identity.workspace.created@1` | `{ name, kind: 'personal'\|'business' }` |
| 2 | `identity.settings.updated@1` | `{ keys: string[] }` |
| **Knowledge** | | |
| 3 | `knowledge.node.created@1` | `{ nodeId, kind, title, origin: 'capture'\|'import'\|'mirror'\|'agent' }` |
| 4 | `knowledge.node.updated@1` | `{ nodeId, changed: string[] }` |
| 5 | `knowledge.node.archived@1` | `{ nodeId }` |
| 6 | `knowledge.edge.proposed@1` | `{ edgeId, srcId, dstId, kind, method: 'mention'\|'similarity'\|'agent', score }` |
| 7 | `knowledge.edge.confirmed@1` | `{ edgeId, confirmedBy: 'user'\|'auto' }` |
| 8 | `knowledge.import.completed@1` | `{ batchId, fileKind: 'csv'\|'markdown'\|'text', rows, nodeIds }` |
| **Execution** | | |
| 9 | `execution.goal.activated@1` | `{ goalId, horizon: 'quarter'\|'year' }` |
| 10 | `execution.goal.achieved@1` | `{ goalId, daysActive }` |
| 11 | `execution.project.created@1` | `{ projectId, goalId }` |
| 12 | `execution.task.created@1` | `{ taskId, projectId?, source: 'user'\|'planner'\|'recommendation' }` |
| 13 | `execution.task.planned@1` | `{ taskId, plannedFor }` |
| 14 | `execution.task.started@1` | `{ taskId, sessionId? }` |
| 15 | `execution.task.completed@1` | `{ taskId, projectId?, goalIds, completedAt, activeSessionId? }` |
| 16 | `execution.task.blocked@1` | `{ taskId, byTaskIds }` |
| 17 | `execution.task.unblocked@1` | `{ taskId, byCompletionOf }` |
| 18 | `execution.task.dropped@1` | `{ taskId, reason? }` |
| 19 | `execution.session.started@1` | `{ sessionId, taskId?, plannedMinutes? }` |
| 20 | `execution.session.ended@1` | `{ sessionId, minutes, switches, completedTask: bool }` |
| 21 | `execution.plan.published@1` | `{ planId, date, itemCount }` |
| **Cognitive** | | |
| 22 | `cognitive.report.logged@1` | `{ energy: 1-5, mood: 1-5, stress: 1-5 }` |
| 23 | `cognitive.indices.updated@1` | `{ indices: { deepWork?, fatigue?, burnoutRisk? }, inputsHash }` |
| 24 | `cognitive.burnout.flagged@1` | `{ severity: 'watch'\|'warning', evidence: seq[] }` |
| **Business** | | |
| 25 | `business.client.created@1` | `{ clientId, companyId? }` |
| 26 | `business.deal.stage_changed@1` | `{ dealId, from, to, valueMinor, currency }` |
| 27 | `business.transaction.recorded@1` | `{ entryId, amountMinor, currency, kind: 'revenue'\|'expense', category?, source: 'manual'\|'import' }` |
| 28 | `business.invoice.paid@1` | `{ invoiceId, clientId, amountMinor, currency, daysOutstanding }` |
| 29 | `business.runway.updated@1` | `{ months, deltaMonths, burnMinor, currency }` |
| **Learning** | | |
| 30 | `learning.cards.generated@1` | `{ conceptNodeId, cardIds, awaitingApproval: bool }` |
| 31 | `learning.review.answered@1` | `{ cardId, conceptNodeId, grade: 0-5, newIntervalDays }` |
| 32 | `learning.concept.weakened@1` | `{ conceptNodeId, retention, threshold }` |
| **Health** | | |
| 33 | `health.log.recorded@1` | `{ logId, sleepHours?, sleepQuality?, exerciseMinutes?, energy?, mood? }` |
| 34 | `health.habit.completed@1` | `{ habitId, streak }` |
| 35 | `health.habit.streak_broken@1` | `{ habitId, previousStreak }` |
| **Decision** | | |
| 36 | `decision.decided@1` | `{ decisionId, chosenOptionId, ev, confidence, reviewBy }` |
| 37 | `decision.outcome.recorded@1` | `{ decisionId, outcome: 'better'\|'as_expected'\|'worse', notes? }` |
| **Memory** | | |
| 38 | `memory.written@1` | `{ memoryId, kind: 'semantic'\|'procedural', confidence, sourceSeqs }` |
| 39 | `memory.corrected@1` | `{ memoryId, by: 'user'\|'consolidation' }` |
| **Agents** | | |
| 40 | `agents.run.completed@1` | `{ runId, agentId, steps, tokens, costMicrocents, outputRef? }` |
| 41 | `agents.approval.requested@1` | `{ approvalId, runId, action, payloadPreview }` |
| 42 | `agents.approval.resolved@1` | `{ approvalId, resolution: 'approved'\|'rejected'\|'edited' }` |
| **Insights** | | |
| 43 | `insights.score.updated@1` | `{ entityRefs: {type,id}[], algoVersion, trigger: seq }` |
| 44 | `insights.briefing.ready@1` | `{ briefingId, kind: 'morning'\|'weekly', narrated: bool, itemCount }` |
| 45 | `insights.flag.raised@1` | `{ flagId, kind, severity, entityRef, evidence: seq[] }` |
| 46 | `insights.recommendation.created@1` | `{ recommendationId, kind, entityRef?, evidence }` |
| 47 | `insights.recommendation.accepted@1` | `{ recommendationId, latencyHours }` — the AGR numerator |
| 48 | `insights.review_cycle.completed@1` | `{ cycleId, kind: 'evening'\|'weekly'\|'monthly', minutesSpent, answers }` |

---

## 8. The NEXUS Job Engine

First-party, per ADR-005. Lives in `packages/core/src/kernel/jobs/` (types, enqueue,
backoff math — pure) and `apps/engine/src/job-engine/` (workers, claim loop, scheduler).

### Tables

```sql
CREATE TABLE job (
  id              TEXT PRIMARY KEY,              -- ULID
  workspace_id    TEXT NOT NULL,
  type            TEXT NOT NULL,                 -- key into JobHandlerRegistry
  payload         TEXT NOT NULL,                 -- JSON; Zod-validated against handler schema
  status          TEXT NOT NULL DEFAULT 'pending',
      -- pending | running | succeeded | failed | quarantined | cancelled
  priority        INTEGER NOT NULL DEFAULT 50,   -- 0..100, higher first
  run_at          TEXT NOT NULL,                 -- ISO-8601; delay & backoff target
  attempts        INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 5,
  timeout_ms      INTEGER NOT NULL DEFAULT 120000,
  idempotency_key TEXT,
  correlation_id  TEXT,
  claimed_by      TEXT, claimed_at TEXT, heartbeat_at TEXT,
  last_error      TEXT, result TEXT,
  created_at      TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX job_idem  ON job(type, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX        job_claim ON job(status, run_at, priority);

CREATE TABLE job_run (                            -- every attempt, for the Inspector
  id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES job(id),
  attempt INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  outcome TEXT,                                   -- succeeded | failed | timed_out | crashed
  error TEXT, duration_ms INTEGER
);

CREATE TABLE schedule (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, -- 'briefing.morning', 'backup.nightly'
  cron TEXT NOT NULL,                             -- five-field subset, first-party parser
  job_type TEXT NOT NULL, payload TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT NOT NULL, last_enqueued_at TEXT,
  catch_up TEXT NOT NULL DEFAULT 'latest'         -- 'latest' | 'all' | 'skip'
);
```

### Claim algorithm (atomic, single statement)

```sql
UPDATE job
SET status='running', claimed_by=:workerId, claimed_at=:now,
    heartbeat_at=:now, attempts=attempts+1, updated_at=:now
WHERE id = (
  SELECT id FROM job
  WHERE status='pending' AND run_at <= :now
    AND type NOT IN (SELECT value FROM json_each(:saturatedTypes))
  ORDER BY priority DESC, run_at ASC, id ASC
  LIMIT 1
)
RETURNING *;
```

A single `UPDATE…RETURNING` is atomic under SQLite's writer lock, so the claim is correct
even if a second engine is accidentally started (double-claim is impossible by
construction, not by convention). `:saturatedTypes` is the JSON array of types whose
per-type concurrency limit is currently full, computed from in-process counters.

### Worker pool and execution

- **Pool:** default 4 workers (config `engine.workers`). Each worker loops: claim → if a
  row returned, execute and immediately claim again; if empty, sleep 250 ms.
- **Per-type concurrency:** each `JobHandlerSpec` declares `concurrency` (default 2;
  `model.*`-calling types default 1) — enforced via the saturated-types exclusion above.
- **Timeouts:** handlers receive an `AbortSignal`; the runner races the handler promise
  against `timeout_ms`. Timeouts are cooperative (Node cannot preempt sync code), so the
  handler contract requires async implementation and signal checks in loops; the lint rule
  `nexus/job-handler-shape` verifies the signature.
- **Retries:** on failure, if `attempts < max_attempts`: `status='pending'`,
  `run_at = now + min(3_600_000, 5_000 × 2^(attempts-1)) × uniform(0.5, 1.5)` —
  exponential backoff, 1-hour cap, full jitter. Every attempt writes a `job_run` row.
- **Poison quarantine:** `attempts ≥ max_attempts` → `status='quarantined'` (dead-letter):
  surfaced in the Inspector with full error history, manually retryable (resets attempts).
  A payload that fails Zod parsing quarantines **immediately** — deterministic failures
  must not burn retries.
- **Cancellation:** pending jobs → `cancelled` directly; running jobs get their
  `AbortSignal` fired via the in-process registry.

### Crash recovery

1. **On engine boot:** `UPDATE job SET status='pending', claimed_by=NULL, run_at=:now
   WHERE status='running'` — with a single engine process, any `running` row at boot is an
   orphan of a crash; `attempts` was already incremented at claim, so crash loops converge
   to quarantine rather than spinning forever.
2. **Stale-heartbeat sweep (belt and braces):** workers touch `heartbeat_at` every 15 s; a
   janitor loop (60 s) re-queues `running` jobs with `heartbeat_at < now − 90 s` — guards
   a wedged worker inside a live engine and the accidental-second-engine case.

### Cron recurrence

The `Scheduler` loop (every 15 s) enqueues due schedules with idempotency key
`${schedule.name}@${next_run_at}` — the unique index makes double-enqueue structurally
impossible — then advances `next_run_at` via the first-party cron evaluator (five-field:
minute, hour, day-of-month, month, day-of-week; no seconds, no macros — deliberately
small). After engine downtime, `catch_up='latest'` (default) enqueues only the most recent
missed occurrence (a 9 a.m. briefing generated at 2 p.m. once, not five times); `'all'`
exists for jobs like nightly memory consolidation where each window matters;
`'skip'` waits for the next natural occurrence.

### Idempotency

Consumers of the outbox are enqueued with key `<consumer>:<event.seq>`; scheduler jobs
with `<name>@<next_run_at>`; command-enqueued jobs choose domain keys
(`import:<batchId>`). Handlers must additionally be *effect-idempotent* (at-least-once
delivery): UPSERT-style writes, existence checks before inserts — the handler contract
documents this and contract tests (ADR-017) replay every registered consumer twice against
a fixture event to prove second-run no-ops.

---

## 9. Internal plugin architecture

New modules plug into the core loop without touching kernel code. Each bounded context
exports one `ModuleManifest` from its barrel; both processes assemble the same list at
boot (`apps/web/src/boot/modules.ts`, `apps/engine/src/boot/modules.ts`) and feed the
typed registries:

```ts
interface ModuleManifest {
  id: ContextId;                                   // 'execution', 'health', ...
  entityTypes?: EntityTypeSpec[];    // node kind, icon, palette verbs, graph mirroring rule
  scorers?: ScorerSpec[];            // { id, algoVersion, dirtyOn: EventMatch[],
                                     //   computeFloor(ref, snapshot): Partial<Insight>,
                                     //   refineWithModel?: PromptSpec }
  eventConsumers?: EventConsumerSpec[]; // { name, on: EventMatch[], jobType }
  jobHandlers?: JobHandlerSpec[];    // { type, payloadSchema, concurrency, timeoutMs, run }
  schedules?: ScheduleSpec[];        // declarative cron rows, synced to `schedule` table
  agents?: AgentSpec[];              // Cortex graph definitions
  tools?: ToolSpec[];                // { name, inputSchema, sideEffect: bool, run } → ToolRegistry
  briefingSections?: BriefingSectionSpec[]; // { id, defaultRank, assemble(ctx): Section }
  paletteCommands?: PaletteCommandSpec[];   // { id, title, keywords, scope, run }
  importers?: ImporterSpec[];        // { fileKind, sniff(file): score, parse(file): rows }
}
```

Registries are typed maps with collision detection at boot (duplicate scorer id or job
type = startup error, not runtime surprise). The kernel iterates registries and never
imports contexts: the `OutboxDispatcher` consults the EventConsumerRegistry, the Job
Engine the JobHandlerRegistry, briefing assembly the BriefingSectionRegistry, the palette
the PaletteCommandRegistry, Cortex the ToolRegistry (side-effect tools are wrapped in
approval gates automatically because the spec says `sideEffect: true` — safety is
structural). Adding the Health module's mature features touches exactly one manifest.

This is the BRIEF's "plugin architecture" mandate implemented internally — it is **not** a
public extension API (vision §8 non-goal); the mechanism exists so *our* eleventh module
costs a manifest, not a kernel change.

---

## 10. State machines

All FSMs are flat typed transition maps in `packages/core/src/<ctx>/machines/` (ADR-013):
`(state, command) → { state', events[] }`, exhaustively switch-checked, persisted as a
`status` column, mutated only via commands. Guards live in the map (pure predicates over
the aggregate). List of machines and transitions (`*` = any non-terminal state):

| Entity | States | Transitions |
|---|---|---|
| **Goal** | `draft, active, paused, achieved, abandoned` | draft→active (ACTIVATE) · active⇄paused (PAUSE/RESUME) · active→achieved (ACHIEVE, guard: all projects terminal) · *→abandoned (ABANDON) |
| **Project** | `proposed, active, paused, done, cancelled` | proposed→active (ACCEPT — e.g. from Planner proposal) · active⇄paused · active→done (COMPLETE, guard: no open tasks) · *→cancelled |
| **Task** | `backlog, planned, active, blocked, review, done, dropped` | backlog→planned (PLAN) · planned→active (START) · planned/active→blocked (BLOCK, auto on dependency) · blocked→planned (UNBLOCK, auto on dependency completion) · active→review (SUBMIT) · active/review→done (COMPLETE) · *→dropped (DROP) |
| **Habit** | `draft, active, paused, retired` | draft→active (ACTIVATE) · active⇄paused · *→retired (RETIRE) — streak state is data, not FSM state |
| **AgentRun** | `pending, running, waiting_approval, completed, failed, cancelled` | pending→running (CLAIM by Cortex) · running→waiting_approval (GATE) · waiting_approval→running (APPROVE/REJECT-and-continue) · running→completed (FINISH) · running→failed (ERROR/BUDGET_EXCEEDED/TIMEOUT) · pending/running/waiting_approval→cancelled (CANCEL) |
| **Briefing** | `scheduled, assembling, narrating, ready, viewed, archived` | scheduled→assembling (job start) · assembling→narrating (floor complete, online+budget) · assembling→ready (floor complete, offline — narration skipped) · narrating→ready (narration done **or** failed — narration failure is not briefing failure) · ready→viewed (OPEN) · viewed→archived (nightly job) |
| **Decision** | `draft, open, decided, outcome_pending, closed, abandoned` | draft→open (COMMIT_OPTIONS) · open→decided (DECIDE) · decided→outcome_pending (auto at review_by date) · outcome_pending→closed (RECORD_OUTCOME) · *→abandoned |
| **ReviewCycle** | `scheduled, in_progress, completed, skipped` | scheduled→in_progress (BEGIN) · in_progress→completed (FINISH) · scheduled→skipped (nightly expiry — a missed evening review is skipped, never nagged; principle 7) |
| **Job** | `pending, running, succeeded, failed, quarantined, cancelled` | §8 — owned by the kernel, listed here for completeness |

FSM unit tests enumerate the full `state × command` matrix per machine; illegal pairs must
return a typed `InvalidTransition` error (never throw strings, never silently no-op).

---

## 11. Realtime: SSE and notification tailing

**Producer side.** Any engine job (or web command wanting an echo) calls
`Notifier.publish(channel, payload)` → INSERT into `notification` (monotonic
`id INTEGER PRIMARY KEY AUTOINCREMENT`). Channels: `scores`, `reco`, `briefing`, `flags`,
`jobs`, `budget`, `agent:<runId>`, `entity:<type>:<id>`.

**Web tailing.** `NotificationTailer` polls every 300 ms: first `PRAGMA data_version` (a
no-I/O check that the DB changed at all — polls on an idle system cost nothing), then
`SELECT * FROM notification WHERE id > :cursor ORDER BY id LIMIT 200`. Rows publish to the
in-process `RealtimeHub`. Trade-off: polling vs. SQLite's `update_hook` — the hook only
fires for the *local* connection's writes, useless cross-process, so a short poll is the
correct mechanism, and 300 ms is well inside the 500 ms push budget.

**SSE endpoint.** `GET /api/stream` (route handler in `apps/web`), one connection per
client, subscribed channels via query param. Emits `id: <notificationId>` on every event
and a `: heartbeat` comment every 15 s (keeps proxies and browser timers honest). Chat
token streaming does **not** ride this bus — interactive LLM calls stream over their own
request's response stream in web; the SSE bus is for server push originating in the
engine.

**Reconnection and catch-up.** The browser's `EventSource` auto-reconnects sending
`Last-Event-ID`. The server replays `notification WHERE id > lastEventId` — the table *is*
the replay buffer (retained 24 h / 50k rows, pruned by the nightly maintenance job). If
`lastEventId` has been pruned (laptop asleep for a weekend), the server sends
`event: resync`; the client's `RealtimeClient` responds by invalidating **all** TanStack
Query caches — a full refetch of visible surfaces, which local SQLite makes affordable
(tens of milliseconds), so the degenerate case is a blink, not a spinner.

---

## 12. Caching and rate limiting

### Caching layers (all in-process or in SQLite — nothing external)

| Layer | Where | Keyed by | Invalidated by |
|---|---|---|---|
| Query-result LRU (hot read models: palette index, sidebar counts, insight lookups) | web memory (first-party ~200-line LRU, cap 2k entries + TTL) | `(procedure, inputHash, workspaceId)` | Channel patterns registered per procedure; the `NotificationTailer` drops matching keys before the SSE fan-out (server cache is never staler than the client) |
| Client cache | TanStack Query | procedure + input | SSE channel → invalidation map |
| Embedding cache | `embedding` table (permanent) | `content_sha256` | Never — unchanged text is never re-embedded; edits change the hash |
| Retrieval scratch (query-string embeddings, fused result lists) | engine memory LRU, TTL 5 min | `(pipelineVersion, queryHash)` | TTL only (retrieval tolerates 5-min staleness) |
| ModelGateway response cache | `model_cache` table | `(promptVersion, inputHash)` | Prompt version bump (deploy-time), manual purge in Inspector |

The rule that keeps this sane: **caches are invalidated by events, filled lazily, and
never written through** — a cache is always reconstructible from SQLite, so cache bugs are
performance bugs, never correctness bugs.

### Rate limiting = LLM budget enforcement (ADR-009)

All enforcement lives in the ModelGateway; both processes share it via the database:

- `model_budget` rows: `(scope, tier, period, limit_microcents)` — defaults per day
  overall and per tier; user-editable in settings.
- Before each call the gateway sums today's `model_call.cost_microcents` + open
  *reservations* (a `model_call` row is inserted `status='reserved'` with the cost
  estimate *before* the network call, finalized after — so the two processes cannot race
  past the cap between check and spend).
- Over budget → typed `BudgetExceededError`; every caller's contract (ADR-019) is to fall
  back to its algorithmic floor and, where it matters, enqueue a retry job for after
  midnight. Interactive chat shows the budget chip with a per-call user override.
- Concurrency caps per tier (`reasoning`: 2, `standard`: 4, `fast`: 8) via in-process
  semaphores per process; interactive calls (web) outrank background (engine) simply
  because engine `model.*` job types run at per-type concurrency 1 (§8) — priority by
  construction, no cross-process scheduler needed.

---

## 13. Security and privacy

**Threat model (local, single-user).** In scope: other OS users on a shared machine,
stolen disk/backup media, malicious *content* in imported files (prompt injection into
agents), a compromised or over-curious LLM provider. Out of scope: an attacker with root
on a running unlocked machine (no local app can defend that), supply-chain attacks beyond
lockfile pinning + `pnpm audit` in verify.

- **Network surface:** `web` binds `127.0.0.1` only; the engine listens on nothing. The
  ModelGateway is the single egress (ADR-009) and logs every request payload verbatim to
  `model_call` — the user can read exactly what left the machine, byte for byte.
- **Passphrase lock (optional, ADR-008):** argon2id hash in `user`; session cookie
  (HttpOnly, SameSite=Strict) for the browser. Locking clears server-side session state
  and the in-memory key (below).
- **Secrets (the LLM API key):** stored in `secret` as libsodium `secretbox` ciphertext
  under a KEK derived `argon2id(passphrase, kdf_salt)`. The engine also needs the key but
  must not receive it over HTTP (none exists) or plaintext-at-rest. Handoff is
  DB-mediated and ephemeral: on boot the engine generates an X25519 keypair in memory and
  publishes the public key in `engine_heartbeat`; on unlock, web seals the KEK to that
  public key (libsodium sealed box) into a `secret_grant` row; the engine decrypts in
  memory and deletes the row. A stolen disk sees only ciphertext sealed to a key that
  lived exclusively in a dead process's memory. Without a passphrase set, the key sits in
  `./data/config.json` chmod 600 — stated honestly in settings as "protected by OS user
  permissions only," with a one-click path to enable the passphrase.
- **Database at rest:** v1 encrypts secrets, not pages — the SQLite file is plaintext, and
  we say so; first-run setup recommends OS full-disk encryption (BitLocker/FileVault).
  Full-DB encryption is an open question (§16), not a silent gap.
- **Prompt injection:** all imported/retrieved text enters prompts inside delimited
  untrusted-content blocks; agent tools flagged `sideEffect: true` always pass the
  approval gate regardless of what the model asks (ADR-010) — injection can waste one
  run's budget, never mutate state unapproved.
- **What never leaves the machine:** everything except ModelGateway request payloads. No
  telemetry, no crash reporting, no update pings, no CDN fonts (ADR-015). Deleting an
  entity cascades to derived memories via `memory_source` provenance (vision principle 8).

---

## 14. Performance budgets and failure modes

### Budgets (measured by the local perf harness in `pnpm verify:perf`; p95 unless noted)

| Surface | Budget |
|---|---|
| Cold start: `pnpm nexus` → web interactive / engine claiming | < 5 s / < 3 s |
| Command palette open → painted | < 50 ms |
| Palette keystroke → filtered results | < 30 ms (in-memory index in web, rebuilt from notifications) |
| Lexical search (FTS5) | < 50 ms |
| Hybrid retrieval (FTS + cosine + fusion + 2-hop expansion) | < 300 ms |
| Graph neighborhood (depth 2) | < 100 ms |
| Mutation round trip (tRPC command) | < 25 ms |
| Engine push → UI paint (notification → SSE → invalidate) | < 500 ms |
| Outbox dispatch lag (event append → consumer job enqueued) | < 1 s |
| Morning briefing: algorithmic floor assembled / fully narrated | < 2 s / < 60 s (background; ready before the user wakes by schedule) |

Budgets are enforced culturally *and* mechanically: the perf harness runs the golden
corpus (50k nodes, 200k edges, 500k events) and fails verify on regression > 20%.

### Failure modes (designed states, never error states — vision principle 9)

| Failure | Detection | User experience | Recovery |
|---|---|---|---|
| **LLM API down/unreachable** | Gateway circuit breaker: 3 consecutive failures opens for 60 s | Status chip "AI offline — showing algorithmic results"; every surface renders its floor (ADR-019); chat shows reconnect state | Breaker half-opens; queued `model.*` jobs drain; narrations backfill quietly |
| **LLM budget exhausted** | Gateway reservation check (§12) | Same floor UX + "Budget reached — resumes at midnight" chip with per-call override | Midnight rollover job re-enqueues deferred refinements |
| **Engine crashed / not running** | `engine_heartbeat.beat_at` stale > 30 s (engine beats every 10 s); web checks on tail poll | Chip "Background intelligence paused"; reads, search, and mutations all still work (they live in web); briefings/enrichment pause | On restart: §8 crash recovery re-queues orphans; `OutboxDispatcher` resumes from `event_consumer_offset` — nothing is lost, everything is late |
| **DB busy/locked contention** | `SQLITE_BUSY` after 5 s `busy_timeout` | None in the common case (BEGIN IMMEDIATE + small transactions make it rare); a failed mutation retries once automatically, then a toast "Saved nothing — try again" | Engine chunking rules (§1) are the structural fix; Inspector surfaces busy-retry counts so regressions are visible |
| **Web crashed** | Process supervisor (`pnpm nexus` runs both under one supervisor with restart-on-exit) | Browser reconnects; SSE `Last-Event-ID` catch-up or `resync` (§11) | Engine unaffected; sessions persist in SQLite |
| **Poisoned job** | Quarantine after max attempts or instant on schema mismatch (§8) | Inspector badge; the *feature* the job served falls back to floor or stale data with a staleness timestamp | Manual retry after fix; quarantine preserves full error history |
| **Corrupt DB file** (worst case) | SQLite integrity check in nightly maintenance | Startup offers restore-from-snapshot flow | Nightly `VACUUM INTO` rotation (ADR-018); event store makes post-restore drift auditable |

---

## 15. Future extraction path

If a hosted multi-user edition ever happens (explicitly not v1 — vision §8), the seams
are already paid for; the work is substitution, not rewrite:

1. **Datastore:** Prisma schema is Postgres-portable by rule (ADR-004); FTS5 → tsvector,
   embedding BLOBs → pgvector, both behind `VectorStore`/`GraphStore`/repository
   interfaces. The Job Engine's claim query becomes `FOR UPDATE SKIP LOCKED` behind the
   same `JobStore` interface.
2. **Transport:** the `OutboxDispatcher` is the only component that knows events travel
   by table-tail (ADR-006); it becomes a broker publisher without touching producers or
   consumers. `Notifier`/SSE hub swaps table-tailing for a pub/sub subscription behind
   `RealtimeClient` (ADR-014).
3. **Tenancy:** `workspace_id` already on every row with repository scoping (ADR-008)
   maps to Postgres RLS; Identity swaps the local account for a real IdP behind the
   existing session interface.
4. **Process topology:** contexts communicate only via events and public barrels (§2, §4)
   — any context can be extracted to its own service by moving its manifest, its tables,
   and pointing its consumers at the broker. The L0–L5 layering is the extraction order.
5. **ModelGateway** moves server-side unchanged — it was already the only network-aware
   component.

What would genuinely be new work: sync/conflict resolution for multi-device, quota and
billing, and operational infrastructure — none of which the local architecture forecloses.

---

## 16. Open questions

No ADR conflicts arose. Three genuine questions for later documents:

1. ~~**Full-database encryption at rest.**~~ **RESOLVED** (CONTRACTS C11, doc 03 §3.1):
   v1 encrypts secrets at the column level (AES-256-GCM, key in the OS keychain) and
   relies on OS full-disk encryption for the rest. SQLCipher is rejected for v1 because it
   demands a passphrase before *any* background work — which would stop the engine
   generating a morning briefing on a freshly booted machine, breaking the core proactive
   promise — and forfeits plaintext-file inspectability. Revisit only for shared or
   managed devices.
2. ~~**Prisma driver-adapter maturity over better-sqlite3.**~~ **RESOLVED** by the M0
   spike — [docs/spikes/M0-prisma-better-sqlite3.md](spikes/M0-prisma-better-sqlite3.md),
   13 passing tests retained as regression coverage. The shared-connection assumption was
   **false**: Prisma's adapter is a factory that owns its connection. But the atomicity it
   was protecting survives — `prisma.$transaction` + `tx.$executeRaw` commits and rolls
   back domain and outbox writes together, so ADR-006 is intact and the fallback (Prisma
   for migrations only) is **not** needed. §2 above is corrected to "two connections, one
   file", with the Prisma-driven transaction rule now binding.
3. **Palette index placement.** The < 30 ms palette budget assumes a server-side
   in-memory index in web (§14). A client-side index (IndexedDB mirror) would survive web
   restarts and cut a hop, at the cost of a sync protocol with staleness edge cases.
   Owner: docs 06/07 (API and UI system), informed by the perf harness.

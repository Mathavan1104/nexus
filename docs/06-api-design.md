# NEXUS — Phase 6: API Design

> Document 06 of the design series. Consistent with `BRIEF.md`, ADR-000..ADR-019, and the
> product vision (doc 01). This document defines the complete v1 API surface: the tRPC
> router map, the streaming protocol, the error model, cross-cutting middleware, the import
> pipeline, and the internal typed contracts (jobs, events) that cross the web ↔ engine
> process boundary. Everything here runs locally; the only socket out remains the
> ModelGateway (ADR-009).

## Table of contents

1. [API philosophy](#1-api-philosophy)
2. [Conventions and shared schema vocabulary](#2-conventions-and-shared-schema-vocabulary)
3. [Cross-cutting middleware pipeline](#3-cross-cutting-middleware-pipeline)
4. [Error model and retry contract](#4-error-model-and-retry-contract)
5. [Router map](#5-router-map)
6. [Streaming design](#6-streaming-design)
7. [The import pipeline API](#7-the-import-pipeline-api)
8. [Internal contracts: jobs and events across the process boundary](#8-internal-contracts-jobs-and-events-across-the-process-boundary)
9. [Versioning and evolution policy](#9-versioning-and-evolution-policy)
10. [Open questions](#10-open-questions)

---

## 1. API philosophy

**tRPC v11, one router per bounded context, CQRS-lite, Zod at every edge.** Per ADR-007
there is no REST or GraphQL surface — NEXUS has exactly one consumer (its own UI) and both
ends are TypeScript, so tRPC's end-to-end inference is pure benefit with zero codegen. The
API lives in `packages/api` and is mounted at `/api/trpc` in `apps/web`. Two deliberate
exceptions to "everything is tRPC": the multipart upload endpoint `POST /api/import/upload`
(section 7) and the SSE transport that tRPC subscriptions ride on (section 6).

**CQRS-lite as namespaces.** Every context router has exactly two sub-routers:

- `command.*` — every procedure is a tRPC **mutation**. It delegates to a command handler
  in the service layer (`packages/core/src/<ctx>/commands/`): validate → load aggregate →
  domain transition (typed FSM, ADR-013) → persist + append events to `event_store` in one
  SQLite transaction (ADR-006). Commands return small acknowledgement shapes (ids, new
  versions), never rich read models — the client refetches or receives a realtime event.
- `query.*` — every procedure is a tRPC **query**. It delegates to a read service
  (`packages/db/src/read/<ctx>.ts`) that speaks tailored SQL — views, window functions,
  recursive CTEs — bypassing domain objects freely.

Subscriptions exist only in the `realtime` and `chat` routers (section 6). The
command/query split is enforced by convention *and* by a lint rule: files under
`read/` may not import from `commands/` and vice versa. We do not materialize read models
in v1; the namespace split means they can materialize later with zero API change.

```ts
// packages/api/src/root.ts
export const appRouter = router({
  identity, capture, knowledge, execution, learning, health, business,
  decisions, memory, agents, chat, briefings, insights, inspector, realtime,
});
export type AppRouter = typeof appRouter;
```

`chat` is the one router not in the brief's context list: conversations are a real
aggregate (messages, streaming state) and burying them inside `agents` would conflate "talk
to NEXUS" with "run a Cortex graph". Chat is the escape hatch (vision principle 1); it gets
a small, honest router of its own.

**Trade-off accepted:** procedure-per-use-case (`taskBoard`, `dueReviews`) instead of
generic CRUD keeps every input/output exactly typed and lets each query own its SQL. The
cost is more procedures (~120 in v1). That is the right cost: a generic `entity.query`
endpoint with a filter DSL would be an untypeable parser we would maintain forever.

---

## 2. Conventions and shared schema vocabulary

All schemas live in `packages/api/src/contracts/` and are plain Zod — importable by web,
engine, and tests. The router-map tables in section 5 use this shorthand; each token
expands to the Zod on the right:

| Shorthand | Zod expansion |
|---|---|
| `id` | `id()` from `packages/core` — a **cuid2** validator (CONTRACTS C1). Not `.ulid()`: ids appear in provenance chains and exports, and a sortable id leaks creation time. `z.string().ulid()` would reject every live id at the boundary |
| `str(n)` / `str(a,b)` | `z.string().min(1).max(n)` / `.min(a).max(b)` |
| `txt` | `z.string().max(20_000)` |
| `int`, `pos` | `z.number().int()`, `z.number().int().positive()` |
| `pct` | `z.number().min(0).max(1)` |
| `money` | `z.number().int()` — integer minor units (cents), never floats |
| `date`, `ts` | `z.string().date()` (ISO day), `z.string().datetime()` |
| `E(a,b,c)` | `z.enum(['a','b','c'])` |
| `X?` | `.optional()` |
| `X[]` | `z.array(X)` (bulk arrays capped `.max(100)`) |
| `Cur` | `{ cursor: str(200)?, limit: int.min(1).max(100).default(25) }` |
| `Idem` | `{ idempotencyKey: str(8,64) }` — required where marked |
| `Ver` | `{ version: int.nonnegative() }` — optimistic concurrency (section 3) |

**Pagination.** Cursor-based keyset pagination only — never OFFSET (unstable under
concurrent writes, and the enrichment engine writes constantly). Every list query has a
deterministic sort with `id` as final tie-break. The cursor is an opaque token
`"c1:" + base64url(JSON([sortValue, lastId]))` — versioned (`c1`) so cursor format can
evolve; clients must treat it as opaque. Output shape everywhere:

```ts
type Page<T> = { items: T[]; nextCursor: string | null };
```

Totals are not returned by default; list procedures that drive count badges accept
`withTotal: z.boolean().default(false)` and return `total?: number` (COUNT is cheap at
personal-corpus scale, but we keep it opt-in so the habit survives a hosted edition).

**Filtering.** Flat typed filter objects per procedure (`{ states?, projectId?, dueBefore?,
updatedSince? }`) — no generic filter language. `updatedSince: ts?` appears on every major
list query to support incremental TanStack Query cache refresh after a `sync.gap` (section 6).

**Bulk operations.** Bulk commands take `ids: id[].max(100)` plus the operation payload.
Semantics: validate every item first; if any item fails, the whole command is rejected with
per-item detail in the error payload (`data.items: { id, error }[]`); if all pass, all
commit in **one** SQLite transaction. All-or-nothing, because partially applied bulk edits
are the kind of surprise that erodes trust (vision principle 10). v1 bulk commands:
`execution.command.transitionTasks`, `knowledge.command.tagNodes`,
`knowledge.command.confirmEdges`, `capture.command.resolveCaptures`.

**The Insight envelope.** Read models for scoreable entities embed the ADR-019 contract:

```ts
type Insight = {
  summary: string | null;
  importance: number; priority: number; risk: number;   // 0–100
  confidence: number;                                    // 0–1
  suggestedActions: { id: string; label: string; commandRef: string }[];
  forecast: { at: string; value: number; kind: string }[] | null;
  computed: { algoVersion: string; modelVersion: string | null;
              at: string; degraded: 'offline' | 'over_budget' | null };
};
```

`computed.degraded` is how graceful degradation surfaces in reads: queries **never fail**
because the LLM is unreachable — they return the algorithmic floor and say so.

---

## 3. Cross-cutting middleware pipeline

Procedure builders compose the pipeline in this exact order; the order is load-bearing:

```ts
const t = initTRPC.context<ApiContext>().meta<ProcMeta>().create({ errorFormatter });

export const publicProcedure    = t.procedure;            // systemInfo, unlock — nothing else
export const workspaceProcedure = t.procedure
  .use(sessionAuth)      // 1. session cookie → user (argon2id-backed session table, ADR-008)
  .use(workspaceScope)   // 2. resolve active workspace → ctx.ws; repos refuse queries without it
  .use(rateLimit);       // 3. in-process token bucket per procedure class
                         // 4. .input(zodSchema) — parsing runs next in chain order
                         // 5. resolver → command handler / read service
```

1. **`sessionAuth`** — loads the session row for the cookie; missing/expired →
   `UNAUTHENTICATED`. A correlation id is minted during context creation (before any
   middleware) and threads through logs → jobs → agent runs → model traces (ADR-016).
2. **`workspaceScope`** — the session's active workspace, overridable per-request via the
   `x-nexus-workspace` header (validated against membership). It pins `ctx.ws` and
   constructs workspace-scoped repository instances — no handler can forget the
   `workspaceId` predicate because repositories require it at construction (ADR-008).
3. **`rateLimit`** — yes, even locally: it is runaway-loop insurance, not abuse defense. A
   render bug that fires a mutation per frame, or an agent-triggered cascade, gets a
   `RATE_LIMITED` instead of a wedged SQLite writer. In-process token buckets by class:
   queries 200/10s, mutations 60/10s, heavy commands (`agents.invoke`,
   `briefings.generateNow`, `capture.confirmImport`, `learning.requestCardGeneration`)
   6/min with burst 3. Class is declared in procedure `meta`.
4. **Input validation** — the Zod parse attached via `.input()`; failures short-circuit to
   `VALIDATION_FAILED` with per-field errors before any handler code runs.

**Idempotency (dispatcher concern, deliberately not middleware).** Commands that enqueue
work or create entities from possibly-retried UI actions require `Idem` in their input. The
command dispatcher — not a middleware — checks and records the key, because dedupe must be
atomic with the command's own writes: inside the command's SQLite transaction it inserts
into `idempotency_keys (key PK, procedure, input_hash, response_json, created_at)`. Replay
with the same key + same input hash returns the stored response (true exactly-once for the
caller); same key + different hash → `IDEMPOTENCY_REUSE`. Keys expire after 48h via the
nightly maintenance job. A middleware cannot give this guarantee — it would commit the
dedupe record in a separate transaction from the work.

**Optimistic concurrency.** Hot aggregates that both the user and the engine mutate —
`Task`, `Project`, `Goal`, `Decision`, `Node`, `Habit`, workspace `Settings` — carry a
`version` column. Update commands require `Ver`; repositories issue
`UPDATE ... SET version = version + 1 WHERE id = ? AND version = ?` and zero affected rows
raises `CONFLICT_VERSION` carrying the server's current version and snapshot so the client
can rebase (section 4). Append-only rows (events, logs, reviews, traces) have no version —
there is nothing to conflict with.

---

## 4. Error model and retry contract

One typed taxonomy, defined once in `packages/api/src/contracts/errors.ts` as a
discriminated union, thrown as `NexusError` from handlers, and embedded verbatim into the
tRPC error shape by the `errorFormatter` (`shape.data.nexus`). The client helper
`isNexusError(err, code)` narrows the type.

| Code | tRPC code | `data` payload | Client surface | Retry contract |
|---|---|---|---|---|
| `VALIDATION_FAILED` | `BAD_REQUEST` | `fieldErrors: Record<path, string[]>` | inline form errors | never — fix input |
| `UNAUTHENTICATED` | `UNAUTHORIZED` | — | lock screen | after unlock |
| `NOT_FOUND` | `NOT_FOUND` | `entityType, id` | toast + navigate back | never |
| `CONFLICT_VERSION` | `CONFLICT` | `currentVersion, serverSnapshot` | auto-rebase if patches don't overlap; else diff dialog | client rebases, retries **once** |
| `CONFLICT_STATE` | `CONFLICT` | `state, event, allowedEvents[]` (or `cyclePath[]` for dependency cycles) | action disabled + entity refetch | after refetch, user decides |
| `IDEMPOTENCY_REUSE` | `CONFLICT` | `originalCreatedAt` | none — client bug; logged | never |
| `RATE_LIMITED` | `TOO_MANY_REQUESTS` | `retryAfterMs` | invisible | auto-retry after `retryAfterMs` + jitter, max 3 |
| `BUDGET_EXCEEDED` | `PRECONDITION_FAILED` | `scope: 'day'∕'task', spent, cap, resetsAt` | spend chip turns amber; floor result offered where one exists | after `resetsAt`, or user raises cap in settings |
| `OFFLINE_DEGRADED` | `PRECONDITION_FAILED` | `since, lastProbeAt` | status chip "offline — floor mode" | background probe re-enables; never hot-retried |
| `APPROVAL_REQUIRED` | `PRECONDITION_FAILED` | `runId, gateId, proposal` | approval card opens | not a retry — call `agents.command.approveGate`, run resumes |
| `ENGINE_UNAVAILABLE` | `SERVICE_UNAVAILABLE` | `lastHeartbeatAt` | banner "engine process not running" | auto-probe every 5s |
| `INTERNAL` | `INTERNAL_SERVER_ERROR` | `correlationId` | toast with correlation id + "open in Inspector" link | once, only if the command carried an idempotency key |

Three rules complete the contract:

1. **Degradation is data, not error.** `BUDGET_EXCEEDED` / `OFFLINE_DEGRADED` are thrown
   only by procedures whose *entire purpose* is a fresh model call (`chat.command.send`,
   `agents.command.invoke`, `decisions.command.requestRedTeam`,
   `learning.requestCardGeneration`). Every query returns floor results with
   `computed.degraded` set instead (ADR-019, vision principle 9).
2. **Queries** auto-retry twice with jittered backoff on `INTERNAL`; **mutations without
   an idempotency key are never auto-retried** — at-most-once is the safe default.
3. Budget enforcement is transactional in SQLite (a `spend_ledger` row per model call,
   checked under the write lock), so web-process chat calls and engine-process agent calls
   cannot jointly overrun a daily cap by racing (relevant because both processes own a
   ModelGateway instance — see section 6 and open question 1).

---

## 5. Router map

Conventions for the tables: `command.*` = mutation, `query.*` = query (section 1); inputs
use section 2 shorthand; **Idem** / **Ver** flag idempotency-key and version requirements;
"Delegates to" names the command handler class or read-service method. All procedures are
`workspaceProcedure` unless marked *public*.

### 5.1 `identity` — identity and settings

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.systemInfo` *(public)* | `{}` | `{ appVersion, contractHash, dbSchemaVersion, engine: { status: E(running,stale,stopped), lastHeartbeatAt }, llm: { online: bool, provider, tiers } }` | `SystemInfoService.snapshot` |
| `query.session` | `{}` | `{ user: { id, name }, workspaces: { id, name, kind }[], activeWorkspaceId }` | `IdentityQueries.session` |
| `query.settings` | `{}` | `Settings` (briefing times, interruption thresholds, model tiers, daily budget caps, review hour) + `version` | `IdentityQueries.settings` |
| `command.unlock` *(public)* | `{ passphrase: str(1,256) }` | `{ sessionExpiresAt: ts }` (sets cookie) | `UnlockHandler` (argon2id verify) |
| `command.lock` | `{}` | `{ ok: true }` | `LockHandler` |
| `command.setPassphrase` | `{ current: str(0,256), next: str(8,256) }` | `{ ok: true }` | `SetPassphraseHandler` |
| `command.updateSettings` **Ver** | `Partial<Settings> & Ver` | `{ version }` | `UpdateSettingsHandler` |
| `command.createWorkspace` **Idem** | `{ name: str(80), kind: E(personal,business) } & Idem` | `{ workspaceId }` | `CreateWorkspaceHandler` |
| `command.switchWorkspace` | `{ workspaceId: id }` | `{ ok: true }` | `SwitchWorkspaceHandler` |

### 5.2 `capture` — quick capture and inbox (file import: section 7)

The flagship command, shown in full Zod as the pattern all commands follow:

```ts
// packages/api/src/contracts/capture.ts
export const QuickCaptureInput = z.object({
  text: z.string().min(1).max(2000),
  kindHint: z.enum(['note', 'idea', 'task', 'question']).nullable().default(null),
  contextNodeId: id().optional(),                // what the user was looking at
  idempotencyKey: z.string().min(8).max(64),
});
export type QuickCaptureOutput = { nodeId: string; capturedAt: string };
// Handler: insert node(kind='capture') + append 'capture.created' to event_store in one
// transaction; the engine's outbox dispatcher turns the event into an
// 'enrichment.capture.classify' job. Nothing else happens inline — capture stays <5s dumb.
```

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `command.quickCapture` **Idem** | `QuickCaptureInput` | `{ nodeId, capturedAt }` | `QuickCaptureHandler` |
| `command.resolveCapture` | `{ nodeId: id, resolution: E(accept,reclassify,discard), targetKind: E(note,idea,task,concept,person)? }` | `{ nodeId, kind }` | `ResolveCaptureHandler` |
| `command.resolveCaptures` | `{ items: { nodeId: id, resolution, targetKind? }[] }` | `{ resolved: int }` | `ResolveCapturesHandler` (bulk, atomic) |
| `query.inbox` | `Cur & { unresolvedOnly: bool = true }` | `Page<{ nodeId, text, proposedKind, proposedEdges: int, confidence: pct, capturedAt }>` | `CaptureQueries.inbox` |

### 5.3 `knowledge` — nodes, edges, search, graph neighborhood

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.node` | `{ nodeId: id }` | `NodeDetail` = `{ id, kind, title, content, tags, insight: Insight, version, edgeCounts, createdAt, updatedAt }` | `KnowledgeQueries.node` |
| `query.list` | `Cur & { kinds: E(note,idea,concept,person,source,document)[]?, tags: str(40)[]?, updatedSince: ts?, sort: E(updated,importance,created) = updated }` | `Page<NodeSummary>` | `KnowledgeQueries.list` |
| `query.search` | `{ query: str(1,500), limit: int(1..50) = 20, kinds?: NodeKind[], mode: E(hybrid,lexical) = hybrid }` | `{ results: { nodeId, kind, title, snippet, score, matchSources: E(bm25,vector,graph)[] }[], degraded: E(offline,no_embeddings)? }` | `SearchService.hybrid` (ADR-011 pipeline; `lexical` forces floor) |
| `query.neighborhood` | `{ focusId: id, depth: int(1..3) = 1, edgeKinds?: EdgeKind[], maxNodes: int(10..200) = 60 }` | `{ nodes: GraphNode[], edges: { id, from, to, kind, weight, provenance: E(user,machine_confirmed,machine_proposed) }[], truncated: bool }` | `GraphQueries.neighborhood` (recursive CTE + spreading-activation weights) |
| `query.suggestedEdges` | `Cur` | `Page<{ edgeId, from: NodeRef, to: NodeRef, kind, confidence: pct, evidence: str }>` | `GraphQueries.suggestedEdges` |
| `command.createNode` **Idem** | `{ kind: NodeKind, title: str(200), content: txt?, tags: str(40)[].max(20)? } & Idem` | `{ nodeId, version }` | `CreateNodeHandler` |
| `command.updateNode` **Ver** | `{ nodeId: id, title?, content?, tags? } & Ver` | `{ version }` | `UpdateNodeHandler` |
| `command.archiveNode` | `{ nodeId: id }` | `{ ok: true }` | `ArchiveNodeHandler` (cascades to derived memories via provenance) |
| `command.createEdge` | `{ from: id, to: id, kind: E(references,blocks,supports,contradicts,derived_from,about) }` | `{ edgeId }` | `CreateEdgeHandler` |
| `command.confirmEdges` | `{ edgeIds: id[].max(100) }` | `{ confirmed: int }` | `ConfirmEdgesHandler` (bulk) |
| `command.rejectEdge` | `{ edgeId: id, reason: E(wrong,duplicate,noise)? }` | `{ ok: true }` | `RejectEdgeHandler` (rejection is training signal) |
| `command.deleteEdge` | `{ edgeId: id }` | `{ ok: true }` | `DeleteEdgeHandler` |
| `command.tagNodes` | `{ nodeIds: id[].max(100), add: str(40)[]?, remove: str(40)[]? }` | `{ updated: int }` | `TagNodesHandler` (bulk, atomic) |

### 5.4 `execution` — goals, projects, tasks, dependencies, timeblocks

FSM transitions go through one `transition*` command per aggregate taking the FSM **event**
(not the target state) — the transition map in `packages/core` decides legality (ADR-013).

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.goals` | `{ states?: GoalState[] }` | `{ goals: { id, title, state, progress: pct, projectCount, insight: Insight }[] }` | `ExecutionQueries.goals` |
| `query.goal` | `{ goalId: id }` | `GoalDetail` (tree: projects → milestones → task counts, progress rollup) | `ExecutionQueries.goal` |
| `query.taskBoard` | `Cur & { states?: TaskState[], projectId?: id, dueBefore?: date, sort: E(priority,due,updated) = priority }` | `Page<TaskCard>` = `{ id, title, state, due, estimateMin, priority: int, priorityTrend: E(up,flat,down), blockedBy: int, version }` | `ExecutionQueries.taskBoard` |
| `query.task` | `{ taskId: id }` | `TaskDetail` = card + `insight: Insight` + `priorityTerms: { term, value, weight, contribution }[]` (the floor formula, inspectable) | `ExecutionQueries.task` |
| `query.dependencies` | `{ taskId: id, direction: E(upstream,downstream,both) = both }` | `{ nodes: TaskRef[], edges: { from, to }[] }` | `ExecutionQueries.dependencies` |
| `query.plan` | `{ date: date }` | `{ timeblocks: Timeblock[], suggestedFocus: TaskRef?, capacityNote: str? }` | `ExecutionQueries.plan` |
| `command.createGoal` **Idem** | `{ title: str(200), why: txt?, targetDate: date? } & Idem` | `{ goalId, version }` | `CreateGoalHandler` |
| `command.updateGoal` **Ver** | `{ goalId, title?, why?, targetDate? } & Ver` | `{ version }` | `UpdateGoalHandler` |
| `command.transitionGoal` **Ver** | `{ goalId, event: E(activate,pause,complete,drop) } & Ver` | `{ state, version }` | `TransitionGoalHandler` |
| `command.createProject` **Idem** | `{ goalId: id?, title: str(200), description: txt? } & Idem` | `{ projectId, version }` | `CreateProjectHandler` |
| `command.transitionProject` **Ver** | `{ projectId, event: ProjectEvent } & Ver` | `{ state, version }` | `TransitionProjectHandler` |
| `command.createTask` **Idem** | `{ projectId: id?, title: str(200), notes: txt?, due: date?, estimateMin: pos? } & Idem` | `{ taskId, version }` | `CreateTaskHandler` |
| `command.updateTask` **Ver** | `{ taskId, title?, notes?, due?, estimateMin? } & Ver` | `{ version }` | `UpdateTaskHandler` |
| `command.transitionTask` **Ver** | `{ taskId, event: E(plan,start,submit_review,complete,drop,reopen) } & Ver` | `{ state, version }` | `TransitionTaskHandler` |
| `command.transitionTasks` | `{ taskIds: id[].max(100), event: TaskEvent }` | `{ transitioned: int }` | `TransitionTasksHandler` (bulk, atomic) |
| `command.addDependency` | `{ blockerId: id, blockedId: id }` | `{ edgeId }` — cycle → `CONFLICT_STATE` with `cyclePath` | `AddDependencyHandler` |
| `command.removeDependency` | `{ edgeId: id }` | `{ ok: true }` | `RemoveDependencyHandler` |
| `command.upsertTimeblock` | `{ id: id?, date: date, startMin: int(0..1439), durationMin: pos, taskId: id?, label: str(80)? }` | `{ id }` | `UpsertTimeblockHandler` |
| `command.deleteTimeblock` | `{ id: id }` | `{ ok: true }` | `DeleteTimeblockHandler` |
| `command.startFocusSession` | `{ taskId: id? }` | `{ sessionId, startedAt }` | `StartFocusSessionHandler` |
| `command.endFocusSession` | `{ sessionId: id, outcome: E(completed,interrupted,switched)? }` | `{ durationMin }` | `EndFocusSessionHandler` |
| `command.requestDecomposition` **Idem** | `{ goalId: id, guidance: txt? } & Idem` | `{ runId }` — enqueues Planner agent; proposals arrive behind an approval gate | `RequestDecompositionHandler` |

### 5.5 `learning` — concepts, cards, reviews with SRS grading

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.concepts` | `Cur & { filter: E(all,weak,due,strong) = all, sourceNodeId?: id }` | `Page<{ conceptId, name, retention: pct, stability: number, dueCards: int, lastReviewedAt: ts? }>` | `LearningQueries.concepts` |
| `query.concept` | `{ conceptId: id }` | `ConceptDetail` = summary, retention curve points, linked nodes, cards | `LearningQueries.concept` |
| `query.dueReviews` | `{}` | `{ dueCount: int, estimatedMin: int, decks: { conceptId, name, due: int }[] }` | `LearningQueries.due` |
| `query.pendingCards` | `Cur` | `Page<{ cardId, front, back, conceptId, generatedFrom: NodeRef }>` (awaiting approval) | `LearningQueries.pendingCards` |
| `command.createConcept` **Idem** | `{ name: str(120), sourceNodeId: id? } & Idem` | `{ conceptId }` | `CreateConceptHandler` |
| `command.createCard` | `{ conceptId: id, front: str(500), back: txt }` | `{ cardId }` | `CreateCardHandler` |
| `command.updateCard` | `{ cardId: id, front?, back? }` | `{ ok: true }` | `UpdateCardHandler` |
| `command.approveCards` | `{ cardIds: id[].max(100) }` | `{ approved: int }` — generated cards enter rotation only here | `ApproveCardsHandler` |
| `command.archiveCard` | `{ cardId: id }` | `{ ok: true }` | `ArchiveCardHandler` |
| `command.startReviewSession` **Idem** | `{ limit: int(1..50) = 20 } & Idem` | `{ sessionId, cards: { cardId, front }[] }` | `StartReviewSessionHandler` |
| `command.gradeReview` | `{ sessionId: id, cardId: id, grade: int(0..3), elapsedMs: pos }` | `{ nextDue: date, newIntervalDays: number, retention: pct }` | `GradeReviewHandler` — **FSRS-lite over four grades** (CONTRACTS C9): `again(0) stability ×0.5, difficulty +0.15, due +10min` · `hard(1) ×1.2, +0.05` · `good(2) ×2.5, ±0` · `easy(3) ×4.0, −0.10`; difficulty clamped [0,1]; interval jittered ±5% so a bulk import does not collapse into synchronized review avalanches months later. **Not SM-2 on a 0–5 scale** — under 0–3 grading, classic SM-2's `grade ≥ 3` pass test would score every "good" answer (grade 2) as a lapse and silently reset the user's entire schedule. Emits `learning.review.answered@1` |
| `command.finishReviewSession` | `{ sessionId: id }` | `{ reviewed: int, correctPct: pct }` | `FinishReviewSessionHandler` |
| `command.requestCardGeneration` **Idem** | `{ sourceNodeId: id } & Idem` | `{ jobId }` — may raise `BUDGET_EXCEEDED` / `OFFLINE_DEGRADED` | `RequestCardGenerationHandler` |

### 5.6 `health` — habits, logs, metrics

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.dailyLog` | `{ date: date }` | `DailyLog` = `{ sleepHours?, sleepQuality?: int(1..5), energy?: int(1..5), mood?: int(1..5), stress?: int(1..5), exercise: { kind: str(40), minutes: pos }[] }` or null | `HealthQueries.dailyLog` |
| `query.logs` | `{ from: date, to: date }` | `{ days: (DailyLog & { date })[] }` (range ≤ 366 days) | `HealthQueries.logs` |
| `query.habits` | `{}` | `{ habits: { id, name, cadence, streak: int, completion28d: pct, version }[] }` | `HealthQueries.habits` |
| `query.metrics` | `{ keys: E(deep_work_capacity,burnout_risk,energy_ewma,recovery)[], from: date, to: date }` | `{ series: { key, points: { date, value, confidence: pct }[] }[] }` | `HealthQueries.metrics` (EWMA indices per vision 5.1) |
| `query.correlations` | `{}` | `{ findings: { a, b, lagDays: int, r: number, n: int, caveat: str }[] }` — empty below minimum sample gate | `HealthQueries.correlations` |
| `command.upsertDailyLog` | `{ date: date } & Partial<DailyLog>` | `{ ok: true }` — naturally idempotent by `(workspaceId, date)` | `UpsertDailyLogHandler` |
| `command.createHabit` **Idem** | `{ name: str(80), cadence: E(daily,weekdays,weekly), target: pos? } & Idem` | `{ habitId, version }` | `CreateHabitHandler` |
| `command.updateHabit` **Ver** | `{ habitId, name?, cadence?, target? } & Ver` | `{ version }` | `UpdateHabitHandler` |
| `command.archiveHabit` | `{ habitId: id }` | `{ ok: true }` | `ArchiveHabitHandler` |
| `command.logHabit` | `{ habitId: id, date: date, done: bool, value: number? }` | `{ streak: int }` — idempotent by `(habitId, date)` | `LogHabitHandler` |

### 5.7 `business` — metrics, clients, pipeline, entries

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.dashboard` | `{ period: E(30d,90d,12m) = 90d }` | `{ cashPosition: money, monthlyBurn: money, runwayMonths: number, revenueTrend: { month, revenue: money, expenses: money }[], topAction: Recommendation?, insight: Insight }` | `BusinessQueries.dashboard` |
| `query.clients` | `Cur & { states?: E(lead,active,dormant,churned)[] }` | `Page<{ clientId, name, state, lastTouchAt: ts?, cadenceDays: number?, riskFlag: bool, ltv: money, version }>` | `BusinessQueries.clients` |
| `query.client` | `{ clientId: id }` | `ClientDetail` = profile + interactions timeline + linked deals/invoices + `insight: Insight` | `BusinessQueries.client` |
| `query.pipeline` | `{}` | `{ stages: { stage: DealStage, deals: { dealId, clientId, title, value: money, ageDays: int, version }[] }[], weightedValue: money }` | `BusinessQueries.pipeline` |
| `query.entries` | `Cur & { kinds?: E(transaction,invoice)[], from?: date, to?: date, clientId?: id }` | `Page<Entry>` = `{ id, kind, date, amount: money, currency: str(3), category: str(40)?, clientId?, memo?, importId? }` | `BusinessQueries.entries` |
| `query.metrics` | `{ keys: str(60)[].max(10), from: date, to: date, granularity: E(day,week,month) = month }` | `{ series: { key, points: { at, value }[] }[] }` | `BusinessQueries.metrics` |
| `command.createClient` **Idem** | `{ name: str(120), companyNodeId: id?, notes: txt? } & Idem` | `{ clientId, version }` | `CreateClientHandler` |
| `command.updateClient` **Ver** | `{ clientId, name?, notes? } & Ver` | `{ version }` | `UpdateClientHandler` |
| `command.transitionClient` **Ver** | `{ clientId, event: E(qualify,activate,mark_dormant,mark_churned,reactivate) } & Ver` | `{ state, version }` | `TransitionClientHandler` |
| `command.logInteraction` | `{ clientId: id, kind: E(call,meeting,message,delivery), at: ts, notes: txt? }` | `{ interactionId }` — resets touch-cadence risk clock | `LogInteractionHandler` |
| `command.createDeal` **Idem** | `{ clientId: id, title: str(200), value: money, currency: str(3) = 'USD' } & Idem` | `{ dealId, version }` | `CreateDealHandler` |
| `command.transitionDeal` **Ver** | `{ dealId, event: E(qualify,propose,negotiate,win,lose), lostReason: str(200)? } & Ver` | `{ stage, version }` | `TransitionDealHandler` |
| `command.createEntry` **Idem** | `{ kind: E(transaction,invoice), date: date, amount: money, currency: str(3), category: str(40)?, clientId: id?, memo: str(500)? } & Idem` | `{ entryId }` | `CreateEntryHandler` |
| `command.voidEntry` | `{ entryId: id, reason: str(200) }` | `{ ok: true }` — void, never delete: the ledger is append-only | `VoidEntryHandler` |
| `command.defineKpi` **Idem** | `{ key: str(60), label: str(80), formula: E(sum,avg,count,ratio), sourceCategory: str(40)? } & Idem` | `{ kpiId }` | `DefineKpiHandler` |

### 5.8 `decisions` — decision intelligence

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.list` | `Cur & { states?: E(open,committed,reviewed)[] }` | `Page<{ decisionId, title, state, leadingOption: str?, commitBy: date?, reviewBy: date?, version }>` | `DecisionQueries.list` |
| `query.decision` | `{ decisionId: id }` | `DecisionDetail` = options with `{ ev: money, probability: pct, timeCostH: number, opportunityCost: money }`, red-team notes, linked evidence nodes, `insight: Insight` | `DecisionQueries.detail` |
| `query.dueFollowUps` | `{}` | `{ due: { decisionId, title, committedAt, reviewBy }[] }` | `DecisionQueries.dueFollowUps` |
| `query.calibration` | `{}` | `{ brierScore: number?, curve: { statedP: pct, realizedP: pct, n: int }[], note: str }` — null-safe below sample gate | `DecisionQueries.calibration` |
| `command.createDecision` **Idem** | `{ title: str(200), context: txt, commitBy: date?, options: { label: str(200), probability: pct, impact: money, timeCostH: number }[].min(2).max(8) } & Idem` | `{ decisionId, version }` | `CreateDecisionHandler` (EV = Σ p·impact computed in-handler — algorithmic floor) |
| `command.upsertOption` **Ver** | `{ decisionId, optionId: id?, label?, probability?, impact?, timeCostH? } & Ver` | `{ optionId, version }` | `UpsertOptionHandler` |
| `command.requestRedTeam` **Idem** | `{ decisionId: id } & Idem` | `{ runId }` — `reasoning`-tier agent argues against the leader | `RequestRedTeamHandler` |
| `command.commitDecision` **Ver** | `{ decisionId, optionId: id, rationale: txt, reviewBy: date } & Ver` | `{ state: 'committed', version }` — schedules follow-up job at `reviewBy` | `CommitDecisionHandler` |
| `command.recordOutcome` **Ver** | `{ decisionId, outcome: E(better,as_expected,worse,mixed), realizedImpact: money?, notes: txt? } & Ver` | `{ state: 'reviewed' }` — writes calibration event + semantic memory | `RecordOutcomeHandler` |

### 5.9 `memory` — inspect and correct memories

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.list` | `Cur & { layer?: E(episodic,semantic,procedural), search?: str(200), minConfidence?: pct }` | `Page<{ memoryId, layer, content, confidence: pct, lastReinforcedAt: ts, sourceCount: int, pinned: bool }>` | `MemoryQueries.list` |
| `query.memory` | `{ memoryId: id }` | `MemoryDetail` = content + confidence history + provenance summary + entities it influences | `MemoryQueries.detail` |
| `query.provenance` | `{ memoryId: id }` | `{ sources: { eventId, type, at, excerpt }[], derivedInto: { kind, id, label }[] }` — bidirectional chain (ADR-012) | `MemoryQueries.provenance` |
| `command.correct` | `{ memoryId: id, correctedContent: txt, reason: str(500)? }` | `{ newMemoryId }` — original marked superseded; enqueues `memory.rederive` for downstream scores | `CorrectMemoryHandler` |
| `command.invalidate` | `{ memoryId: id }` | `{ affectedEntities: int }` — deletes memory, flags derived scores stale, enqueues re-enrichment | `InvalidateMemoryHandler` |
| `command.pin` | `{ memoryId: id, pinned: bool }` | `{ ok: true }` — pinned memories skip confidence decay | `PinMemoryHandler` |

### 5.10 `agents` — invoke, runs, approval gates, cancel

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.definitions` | `{}` | `{ agents: { key: E(planner,curator,writer,strategy), label, description, tools: str[], defaultBudget: Budget }[] }` where `Budget = { maxTokens: int, maxMicroUsd: int, maxSteps: int, maxWallMs: int }` | `AgentQueries.definitions` |
| `query.runs` | `Cur & { agentKey?: AgentKey, states?: E(queued,running,waiting_approval,completed,failed,cancelled)[] }` | `Page<{ runId, agentKey, state, goalSummary, startedAt, spentMicroUsd: int, stepCount: int }>` | `AgentQueries.runs` |
| `query.run` | `{ runId: id }` | `RunDetail` = steps `{ stepId, kind: E(llm,tool,compute,branch,gate), label, status, startedAt, durationMs, summary }[]` + budget consumed vs cap + checkpoint info | `AgentQueries.run` |
| `query.pendingApprovals` | `{}` | `{ gates: { runId, gateId, agentKey, proposal: { kind: str, summary: str, payload: unknown }, openedAt }[] }` | `AgentQueries.pendingGates` |
| `command.invoke` **Idem** | `{ agentKey: AgentKey, goal: txt, contextRefs: id[].max(20)?, budgetOverride: Partial<Budget>? } & Idem` | `{ runId }` — fail-fast `BUDGET_EXCEEDED` / `OFFLINE_DEGRADED`; enqueues `agent.run` job (section 8) | `InvokeAgentHandler` |
| `command.approveGate` | `{ runId: id, gateId: id, decision: E(approve,reject,edit), editedPayload: unknown? }` | `{ resumed: bool }` — `editedPayload` re-validated against the gate's own Zod schema | `ApproveGateHandler` (writes approval row; engine resumes from checkpoint) |
| `command.cancel` | `{ runId: id }` | `{ state: 'cancelled' }` — cooperative: executor checks a cancel flag between nodes (ADR-010) | `CancelRunHandler` |

### 5.11 `chat` — conversation surface

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.conversations` | `Cur` | `Page<{ conversationId, title, lastMessageAt, messageCount }>` | `ChatQueries.conversations` |
| `query.transcript` | `{ conversationId: id, before: ts?, limit: int(1..100) = 50 }` | `{ messages: { messageId, role: E(user,assistant), content, partial: bool, streamSeq: int?, usage: { tokens: int, costMicroUsd: int }?, at }[] }` | `ChatQueries.transcript` |
| `command.send` **Idem** | `{ conversationId: id?, content: txt } & Idem` | `{ conversationId, userMessageId, assistantMessageId }` — generation streams via `chat.subscription.stream`; raises `BUDGET_EXCEEDED` / `OFFLINE_DEGRADED` fast | `SendMessageHandler` (retrieval context via ADR-011 pipeline + memory injection) |
| `command.stop` | `{ assistantMessageId: id }` | `{ ok: true }` — aborts generation, keeps partial content | `StopGenerationHandler` |
| `subscription.stream` | `{ assistantMessageId: id }` | see section 6 | in-process `ChatStreamPublisher` |

### 5.12 `briefings` — briefings and the recommendation feed

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.today` | `{}` | `Briefing` = `{ briefingId, forDate, generatedAt, narrated: bool, sections: { key: E(focus,risks,reviews,schedule,business,health), items: BriefingItem[] }[] }`, `BriefingItem = { itemId, headline, detail, whyRef: { subjectType, subjectId }, state: E(pending,accepted,snoozed,dismissed) }` — `narrated: false` = algorithmic fallback layout (offline) | `BriefingQueries.today` |
| `query.history` | `Cur & { kinds?: E(morning,evening,weekly)[] }` | `Page<{ briefingId, kind, forDate, openedAt: ts?, actionRate: pct }>` | `BriefingQueries.history` |
| `query.feed` | `Cur & { states?: E(pending,accepted,snoozed,dismissed)[] }` | `Page<Recommendation>` = `{ recId, kind: E(risk_flag,suggested_action,review_due,opportunity), headline, sourceModule, urgency: int, whyRef, state, createdAt }` | `BriefingQueries.feed` |
| `query.eveningReview` | `{ date: date }` | `{ confirmations: { eventId, description, confirmed: bool? }[], ratingsNeeded: E(energy,mood,stress)[], adaptiveQuestion: { id, text }? }` | `BriefingQueries.eveningReview` |
| `command.generateNow` **Idem** | `{ kind: E(morning,weekly) } & Idem` (key convention: `kind + forDate`) | `{ jobId }` — completion arrives on the feed channel | `GenerateBriefingHandler` |
| `command.itemAction` | `{ itemId: id, action: E(accept,snooze,dismiss), snoozeUntil: ts?, reason: E(not_relevant,bad_timing,wrong,already_done)?, note: str(280)? }` | `{ state }` — emits `recommendation.feedback` (the AGR event; `reason` trains the selector) | `RecommendationActionHandler` |
| `command.completeEveningReview` **Idem** | `{ date: date, confirmations: { eventId: id, confirmed: bool, correction: str(280)? }[], ratings: { energy: int(1..5), mood: int(1..5), stress: int(1..5)? }, adaptiveAnswer: { questionId: id, answer: txt }? } & Idem` | `{ ok: true, tomorrowPlanStaged: bool }` | `CompleteEveningReviewHandler` |

### 5.13 `insights` — the "why?" provenance endpoint

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.why` | `{ subjectType: E(score,recommendation,briefing_item,memory,edge,agent_step), subjectId: id }` | `ProvenanceChain` = `{ subject: { type, id, label }, inputs: { eventId, type, at, excerpt }[], algorithm: { name, version, terms: { term, value, weight, contribution }[] }?, modelCalls: { traceId, promptVersion, tier, tokens: int, costMicroUsd: int, latencyMs: int }[], derivedFrom: { kind, id, label }[] }` | `ProvenanceService.chain` (walks event store + score snapshots + trace store; ADR-016/019) |
| `query.entityInsight` | `{ entityType: str(40), entityId: id }` | `Insight` (section 2) | `InsightQueries.forEntity` |
| `query.scoreHistory` | `{ entityId: id, scoreKind: E(importance,priority,risk,confidence), from: date?, to: date? }` | `{ points: { at, value, algoVersion, cause: str }[] }` | `InsightQueries.scoreHistory` |

### 5.14 `inspector` — jobs, traces, spend, schedules

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `query.jobs` | `Cur & { states?: E(pending,claimed,running,succeeded,failed,dead)[], types?: JobType[], since?: ts }` | `Page<{ jobId, type, state, priority: int, attempts: int, runAt, claimedBy: str?, durationMs: int?, correlationId }>` | `InspectorQueries.jobs` |
| `query.job` | `{ jobId: id }` | `JobDetail` = payload (Zod-pretty-printed), attempt history with errors + backoff schedule, emitting event, correlation chain | `InspectorQueries.job` |
| `command.retryJob` | `{ jobId: id }` | `{ ok: true }` — legal only from `failed` / `dead` | `RetryJobHandler` |
| `command.cancelJob` | `{ jobId: id }` | `{ ok: true }` — legal only from `pending` | `CancelJobHandler` |
| `query.traces` | `Cur & { tiers?: E(reasoning,standard,fast)[], from?: ts, minMicroUsd?: int }` | `Page<{ traceId, tier, promptVersion, tokensIn: int, tokensOut: int, costMicroUsd: int, latencyMs: int, cacheHit: bool, correlationId, at }>` | `InspectorQueries.traces` |
| `query.trace` | `{ traceId: id }` | full verbatim prompt + response + params — vision principle 8: the user sees exactly what left the machine | `InspectorQueries.trace` |
| `query.spend` | `{ from: date, to: date }` | `{ byDay: { date, costMicroUsd, byTier: Record<Tier, int> }[], budget: { dailyCapMicroUsd, spentTodayMicroUsd, resetsAt } }` | `InspectorQueries.spend` |
| `query.schedules` | `{}` | `{ schedules: { scheduleId, jobType, cron: str, nextRunAt, lastRunAt, lastResult: E(ok,failed)?, paused: bool }[] }` | `InspectorQueries.schedules` |
| `command.setSchedulePaused` | `{ scheduleId: id, paused: bool }` | `{ ok: true }` | `SetSchedulePausedHandler` |
| `query.engineHealth` | `{}` | `{ status, lastHeartbeatAt, queueDepth: int, oldestPendingAgeS: int, workersBusy: int }` | `InspectorQueries.engineHealth` |

### 5.15 `realtime` — subscription channels

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `subscription.workspace` | `{ lastEventId: str? }` (also auto-supplied by the SSE link on reconnect) | stream of `RealtimeEvent` (section 6) for **all** `ws:<wsId>:*` channels, multiplexed | `NotificationTailer` (tails `notifications` table) |

One subscription, deliberately. tRPC's `httpSubscriptionLink` opens one SSE request per
subscription, and the local Next.js server speaks HTTP/1.1 with the browser's six
connections-per-origin cap. Budget: one persistent multiplexed workspace stream + at most
one ephemeral `chat.subscription.stream` — never a subscription-per-widget.

---

## 6. Streaming design

**Transport.** tRPC v11 subscriptions over SSE. Client link stack:
`splitLink({ condition: op.type === 'subscription', true: httpSubscriptionLink, false: httpBatchStreamLink })`.
SSE auto-reconnects and carries `Last-Event-ID` natively — exactly the ADR-014 choice.

**Channel naming grammar.** Channels are routing keys *inside* the single multiplexed
stream, not separate connections:

```
ws:<workspaceId>:feed                — badges, briefing ready, score/insight updates, inbox deltas
ws:<workspaceId>:agent:<runId>       — agent step lifecycle + throttled output chunks
ws:<workspaceId>:import:<importId>   — import pipeline progress
ws:<workspaceId>:job:<jobId>         — watched one-off job progress
ws:<workspaceId>:inspector           — queue depth deltas, spend ticks, engine heartbeat
chat:<assistantMessageId>            — token deltas (separate ephemeral SSE, in-process only)
```

**Event envelope and payload types** (`packages/events/src/realtime.ts`):

```ts
export const RealtimeEvent = z.discriminatedUnion('type', [
  z.object({ base, type: z.literal('feed.badge'),        payload: z.object({ surface: z.enum(['inbox','reviews','approvals','feed']), count: z.number().int() }) }),
  z.object({ base, type: z.literal('briefing.ready'),    payload: z.object({ briefingId: Id, kind: z.enum(['morning','evening','weekly']) }) }),
  z.object({ base, type: z.literal('insight.updated'),   payload: z.object({ entityType: z.string(), entityId: Id, scoreKinds: z.array(z.string()) }) }),
  z.object({ base, type: z.literal('agent.step'),        payload: z.object({ runId: Id, stepId: Id, kind: StepKind, status: z.enum(['started','completed','failed']), summary: z.string().max(500) }) }),
  z.object({ base, type: z.literal('agent.output.delta'),payload: z.object({ runId: Id, stepId: Id, chunk: z.string().max(4000), seq: z.number().int() }) }),
  z.object({ base, type: z.literal('agent.gate.opened'), payload: z.object({ runId: Id, gateId: Id, proposalSummary: z.string() }) }),
  z.object({ base, type: z.literal('agent.run.finished'),payload: z.object({ runId: Id, state: z.enum(['completed','failed','cancelled']), costMicroUsd: z.number().int() }) }),
  z.object({ base, type: z.literal('import.progress'),   payload: z.object({ importId: Id, done: z.number().int(), total: z.number().int() }) }),
  z.object({ base, type: z.literal('import.finished'),   payload: z.object({ importId: Id, state: z.enum(['completed','failed']), created: z.object({ nodes: z.number().int(), edges: z.number().int() }) }) }),
  z.object({ base, type: z.literal('job.state'),         payload: z.object({ jobId: Id, state: JobState }) }),
  z.object({ base, type: z.literal('spend.tick'),        payload: z.object({ spentTodayMicroUsd: z.number().int(), dailyCapMicroUsd: z.number().int() }) }),
  z.object({ base, type: z.literal('sync.gap'),          payload: z.object({ oldestRetainedId: z.string() }) }),
]);
// base = { id: z.string(), channel: z.string(), v: z.number().int(), ts: z.string().datetime() }
```

**How events flow (two producers, one bus — the database, per ADR-002/014).**

- The **engine** announces work by inserting `notifications` rows *in the same transaction*
  as the state it announces (outbox-consistent):
  `notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id, channel, type, payload_json, created_at)`.
  The AUTOINCREMENT id is the SSE event id — monotonic by construction.
- The **web** process tails `WHERE id > :cursor AND workspace_id = :ws` on a 200 ms poll
  and fans out to subscribed SSE streams. Events produced by web-process code (e.g. a
  mutation that wants an instant badge update) are inserted the same way but also emitted
  in-process immediately, so the 200 ms tail latency applies only to engine-originated
  events. *Trade-off:* a 200 ms poll is beautifully boring and crash-safe; wake-on-write
  via SQLite `data_version` is a micro-optimization we defer (open question 2).

**Reconnect / catch-up protocol.**

1. Every delivered event is wrapped with tRPC's `tracked(id, event)`, so the SSE link
   automatically resends the last seen id as `lastEventId` on reconnect.
2. On subscribe, the server **replays** `notifications` rows with `id > lastEventId` for
   the workspace in order, then switches to live tailing. Replay and live delivery are the
   same code path — the tailer just starts its cursor at `lastEventId`.
3. Retention: a nightly maintenance job prunes `notifications` to 7 days / 50k rows. If
   `lastEventId` precedes the oldest retained row, the server sends a single `sync.gap`
   event; the client responds by invalidating its TanStack Query caches (using
   `updatedSince` refetches where supported) instead of pretending the replay was complete.

**Chat streaming (token-granular, in-process).** `chat.command.send` runs the ModelGateway
call in the **web** process — chat is the one interactive, request-scoped LLM surface, and
routing tokens through database rows would add a hop for no benefit. Deltas flow through an
in-process emitter to `chat.subscription.stream`:

```ts
type ChatStreamEvent =
  | { id: `${string}:${number}`, type: 'delta',     payload: { text: string, seq: number } }
  | { id: string,                type: 'completed', payload: { messageId: string, usage: { tokensIn: number, tokensOut: number, costMicroUsd: number } } }
  | { id: string,                type: 'failed',    payload: { error: NexusErrorShape } };
```

Durability: the generator flushes accumulated text to the `messages` row
(`partial_content`, `stream_seq`) every 500 ms. On reconnect the subscription resumes from
`lastEventId`'s seq — replaying from the persisted flush plus the in-memory tail; if the
generation already finished, it immediately emits `completed`. If the web process itself
died mid-generation, the persisted partial survives and the transcript marks the message
`partial: true` with a retry affordance. Spend is still recorded in the shared
`spend_ledger`, so budgets stay unified across both processes.

**Agent streaming (step-granular, row-backed).** Agent runs execute in the engine, so their
events cross the process boundary as notification rows: step lifecycle immediately, output
text batched into `agent.output.delta` chunks flushed at most every 300 ms. *Trade-off
stated:* agent output renders in ~300–500 ms beats rather than per-token smoothness. That
is the right trade — agents are watched, not conversed with, and step visibility (not token
latency) is what the Inspector and trust model need. Checkpoints (ADR-010) mean a dropped
stream loses nothing: `agents.query.run` reconstructs every step from SQLite.

---

## 7. The import pipeline API

Staged, resumable, previewed — never "drop a file and pray". The `import_session`
aggregate has an explicit FSM (ADR-013):
`staged → parsing → previewed → confirmed → ingesting → completed | failed`, with
`cancelled` reachable from any pre-ingest state, plus `rolled_back` after completion.

**Stage 1 — upload.** `POST /api/import/upload` (multipart; session-cookie authed;
25 MB cap; `text/csv`, `text/markdown`, `text/plain` in v1 per vision non-goals). The file
is staged to `./data/imports/<importId>/source` and an `import_session` row is created. The
response `{ importId }` is Zod-validated by a shared `UploadResponse` schema. *Why not
tRPC:* v11's FormData support is workable, but a 30-line route handler keeps binary
streaming out of the RPC layer's batching/serialization path; the contract stays typed via
the shared schema (open question 3 tracks folding it in later).

**Stage 2 — parse preview** (procedures live in the `capture` router):

| Procedure | Input | Output | Delegates to |
|---|---|---|---|
| `command.requestParsePreview` | `{ importId: id }` | `{ jobId }` — enqueues `import.parse`; sub-1 MB CSVs parse synchronously and skip to `previewed` | `RequestParsePreviewHandler` |
| `query.importSession` | `{ importId: id }` | `{ importId, state, fileName, preview?: ImportPreview, progress?: { done, total }, result?: ImportResult, error? }` | `ImportQueries.session` |
| `query.listImports` | `Cur` | `Page<{ importId, fileName, state, createdAt, result? }>` | `ImportQueries.list` |

```ts
export const ImportPreview = z.object({
  format: z.enum(['csv', 'markdown', 'text']),
  targetKind: z.enum(['transaction', 'invoice', 'note', 'concept', 'contact']),
  rowCount: z.number().int(),
  columns: z.array(z.object({
    name: z.string(), sampleValues: z.array(z.string()).max(5),
    proposedField: z.string().nullable(), confidence: z.number().min(0).max(1),
  })),                                     // csv only
  sampleRows: z.array(z.record(z.string())).max(10),
  issues: z.array(z.object({ row: z.number().int().nullable(), message: z.string() })),
  rememberedMappingApplied: z.boolean(),   // header-signature hash matched a stored mapping
});
```

Column-mapping proposals come from a stored mapping memory keyed by the SHA-256 of the
sorted header names ("it remembers her mapping from last month" — vision §3), falling back
to a `fast`-tier LLM guess, falling back to header-name heuristics offline.

**Stage 3 — confirm.** `command.confirmImport` **Idem** takes
`{ importId: id, mapping: { column: str, field: str }[], targetKind } & Idem`, validates
the mapping against the stored preview (unknown column → `VALIDATION_FAILED`), transitions
to `confirmed`, persists the mapping memory, and enqueues `import.ingest`. Returns
`{ jobId }`.

**Stage 4 — ingestion job.** The engine streams the file, writes entities/nodes/edges in
500-row transaction batches (each batch tagged with `importId` for provenance), emits
`import.progress` every batch and `import.finished` at the end. Failures mid-ingest leave
completed batches intact and the session `failed` with a resume point — re-running the job
continues from the last committed batch (batch index is the job's internal checkpoint).

**Undo.** `command.rollbackImport` `{ importId: id }` enqueues `import.rollback`, which
deletes everything tagged with the `importId` (and, via provenance, derived memories and
scores — vision principle 8 makes deletion tractable). Available for 7 days after
completion.

---

## 8. Internal contracts: jobs and events across the process boundary

These are not HTTP APIs — they are typed contracts in shared packages, which is how a
mutation in `web` hands work to `engine` with compile-time *and* runtime safety (the
database is the transport, per ADR-002/005/006).

**The job payload registry** (`packages/events/src/jobs.ts`, imported by both processes):

```ts
export const jobRegistry = {
  'enrichment.capture.classify': z.object({ nodeId: Id }),
  'enrichment.entity':           z.object({ entityType: z.string(), entityId: Id, causeEventId: Id }),
  'score.refresh':               z.object({ entityId: Id, reason: z.string().max(200) }),
  'embedding.generate':          z.object({ nodeId: Id, contentHash: z.string() }),
  'import.parse':                z.object({ importId: Id }),
  'import.ingest':               z.object({ importId: Id, mappingVersion: z.number().int() }),
  'import.rollback':             z.object({ importId: Id }),
  'agent.run':                   z.object({ runId: Id, agentKey: AgentKey }),
  'briefing.morning.generate':   z.object({ forDate: IsoDate }),
  'briefing.weekly.generate':    z.object({ weekStart: IsoDate }),
  'memory.consolidate':          z.object({ window: z.enum(['daily', 'weekly']) }),
  'memory.rederive':             z.object({ memoryId: Id }),
  'decision.followup':           z.object({ decisionId: Id }),
  'maintenance.nightly':         z.object({}),
  'backup.snapshot':             z.object({}),
} as const satisfies Record<string, z.ZodTypeAny>;

export type JobType = keyof typeof jobRegistry;
export type JobPayload<T extends JobType> = z.infer<(typeof jobRegistry)[T]>;
```

`workspaceId`, priority, `runAt`, attempts, backoff, idempotency key, and correlation id
are **columns on the `jobs` row**, set by the enqueue API from ambient context — payloads
carry only job-specific data, so tenancy scoping cannot be forgotten per-payload.

**Enqueue side (web) — a mutation hands work to the engine atomically:**

```ts
// packages/core/src/agents/commands/invoke-agent.ts
export class InvokeAgentHandler {
  async execute(input: InvokeAgentInput, ctx: CommandContext) {
    await ctx.gateway.assertBudget('agent');               // fail fast: BUDGET_EXCEEDED
    return ctx.uow.transaction(async (tx) => {
      const run = AgentRun.create({ agentKey: input.agentKey, goal: input.goal });
      await tx.agentRuns.insert(run);
      await tx.events.append(agentRunRequested(run));      // event_store, same txn (ADR-006)
      await tx.jobs.enqueue('agent.run',                   // type-checked against jobRegistry:
        { runId: run.id, agentKey: input.agentKey },       //   payload is JobPayload<'agent.run'>
        { priority: 20, idempotencyKey: input.idempotencyKey });
      return { runId: run.id };
    });   // run row + domain event + job commit atomically — the ADR-005 superpower
  }
}
```

**Claim side (engine) — handlers registered against the same registry:**

```ts
// apps/engine/src/handlers/index.ts
engine.handle('agent.run', { concurrency: 1, timeoutMs: 600_000 }, async (payload, ctx) => {
  // payload is JobPayload<'agent.run'> — inferred, and re-parsed with Zod at claim time,
  // so a stale engine build meeting a newer payload fails loud, not weird.
  await ctx.cortex.startOrResume(payload.runId);
});
// Registration completeness is compile-checked:
//   engine.assertHandles<JobType>() — missing handler for any JobType is a type error.
```

An engine that claims a job whose payload fails its Zod parse marks it `failed` with a
schema-mismatch error rather than guessing; an engine that sees an *unknown* job type
(newer web build enqueued it mid-upgrade) leaves it `pending` — it runs after the engine
restarts on the new build. Both behaviors are forward-compatibility by construction.

**The event catalog** (`packages/events/src/catalog.ts`) uses the same pattern for domain
events, plus explicit versioning with upcasters:

```ts
export const eventCatalog = defineCatalog({
  // CONTRACTS C5: names are `context.entity.verb_past@version`, and doc 02 §7's catalog of
  // 48 events is canonical. The four entries below previously dropped the context segment,
  // and `task.transitioned` collapsed 02's seven per-verb task events into one — rejected,
  // because consumers subscribe to MEANING, not state tuples: the enrichment job wants
  // `completed` and must not wake for every backlog→planned edit. A generic transition event
  // forces every consumer to re-implement the same filter.
  'capture.item.created@1':   { v: 1, schema: z.object({ nodeId: Id, kindHint: z.string().nullable() }) },
  'execution.task.completed@1': { v: 1, schema: z.object({ taskId: Id, projectId: Id.nullable(), goalIds: z.array(Id), completedAt: z.string(), activeSessionId: Id.nullable() }),
                                upcasts: { 1: (p: { taskId: string; from: string; to: string }) => ({ ...p, cause: 'user' as const }) } },
  'learning.review.answered@1': { v: 1, schema: z.object({ cardId: Id, conceptId: Id, grade: z.number().int().min(0).max(3), elapsedMs: z.number().int() }) },
  'insights.recommendation.feedback_given@1': { v: 1, schema: z.object({ recId: Id, action: z.enum(['accept','snooze','dismiss']), reason: z.string().nullable() }) },
  // ... ~40 event types in v1
});
```

The engine's outbox dispatcher tails `event_store`, upcasts old versions on read, and fans
each event out to consumer jobs idempotently keyed by `(consumerName, eventId)` (ADR-006).
Consumers ignore unknown event types with a structured log line — never a crash.

---

## 9. Versioning and evolution policy

A local app ships client and server in the same build, but version skew is still real: a
browser tab cached from yesterday talking to a restarted server; an engine process that
kept running through a `pnpm install`; a `./data` directory restored from backup onto a
newer binary. Policy:

1. **Additive-only within a major.** Within major version `1.x`: never remove or rename a
   procedure; never add a required input field (new inputs are optional with defaults);
   never remove or re-type an output field; never change a procedure's semantics. Enum
   outputs may gain members (clients must handle unknown members as "other"); enum
   *inputs* may not lose members. The same rules govern job payloads, event schemas, and
   the `RealtimeEvent` union.
2. **Deprecation window.** A procedure is deprecated via
   `.meta({ deprecatedSince: '1.4.0', replacement: 'execution.query.plan' })`; a middleware
   logs every call to a deprecated procedure (visible in the Inspector). Removal happens
   only at the next major, and never sooner than 2 minor releases *and* 90 days after
   deprecation.
3. **Contract-hash drift detection.** A build step in `packages/api` serializes every
   procedure path + its Zod schemas (deterministic JSON-schema form), the event catalog
   (types + versions), and the job registry, and SHA-256s the result into a generated
   `contract-meta.ts` embedded in **both** app bundles. At startup each process writes its
   row to `contract_meta (process PK, contract_hash, app_version, schema_version,
   started_at, heartbeat_at)` and compares the other's on every heartbeat:
   - **browser ↔ web:** the client compares its embedded hash against
     `identity.query.systemInfo` on boot, on window focus, and on every SSE reconnect;
     mismatch → non-dismissable "NEXUS was updated — reload" prompt. Cheap, total.
   - **web ↔ engine:** hash mismatch → both log loudly; `web` shows the
     `ENGINE_UNAVAILABLE`-style banner ("engine is running an older build — restart with
     `pnpm nexus`"); the engine keeps draining only job types whose payload parses cleanly
     (section 8), so mid-upgrade skew degrades to "new work waits", never corruption.
4. **Database migrations** run in the `pnpm nexus` launcher *before* either process
   starts, expand-and-contract style (add column → dual-write → backfill → later drop),
   keeping the schema Postgres-portable per ADR-004. A process whose expected
   `schema_version` is newer than the database refuses to start with a migration hint; the
   reverse (older process, newer DB) is safe by the additive rule.
5. **Cursors, idempotency keys, and SSE event ids** are opaque and versioned (`c1:`
   prefix), so their encodings can change without breaking clients that honored opacity.

*Trade-off:* additive-only accumulates cruft between majors — dead optional fields,
deprecated procedures kept alive. For a 10-year local product that users update on their
own schedule, cruft-until-major is far cheaper than any breakage that silently corrupts a
decade of `./data/nexus.db`.

---

## 10. Open questions

1. **Chat generation in `web` vs. moving all ModelGateway calls into `engine`.** This doc
   puts interactive chat in the web process (token latency, request-scoped lifetime) with
   budgets unified through the shared `spend_ledger`. The alternative — engine owns every
   model call — gives one gateway instance and simpler budget enforcement, at the cost of
   row-hop token streaming for chat. Decide in the AI architecture doc (04) once the
   gateway's budget-locking design is concrete; the API surface is identical either way.
2. **Notification tail latency mechanism.** The 200 ms poll on `notifications` is the v1
   choice. Benchmark against a `PRAGMA data_version` wake check (and measure WAL-mode
   read-load cost of polling) during Phase 9 implementation; the `NotificationTailer` is
   the single seam if we swap.
3. **Upload endpoint convergence.** `POST /api/import/upload` is the only non-tRPC
   endpoint. When tRPC's FormData/binary support is stable enough for 25 MB streams, fold
   it into `capture.command.uploadImport` and delete the route handler — tracked for the
   roadmap doc (08).
4. **Rate-limit numbers are provisional.** The token-bucket classes (200/10s, 60/10s,
   6/min) are engineering judgment, not measurement. Calibrate against real UI telemetry in
   Phase 9 and move the values into workspace `Settings` if legitimate power-use (bulk
   keyboard triage) ever trips them.

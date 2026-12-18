# NEXUS — Development Roadmap (Phase 8)

> Derived from `BRIEF.md`, `00-foundational-decisions.md`, `CONTRACTS.md`, and design docs
> 01–07. This is the build order and the contract for what "done" means at each step.

## Table of contents

- [Sequencing philosophy](#sequencing-philosophy)
- [Milestone map](#milestone-map)
- [Milestones in detail](#milestones-in-detail)
- [M0 work items](#m0-work-items-13-day-granularity)
- [M1 work items](#m1-work-items-13-day-granularity)
- [Open questions, assigned](#open-questions-assigned)
- [Risk register](#risk-register)
- [Definition of done](#definition-of-done)

---

## Sequencing philosophy

**One feature at a time, and every milestone ends with something used daily.** A planning
document this large invites a six-month foundation phase that ships nothing. The counter
is a rule: from M1 onward, the founder uses NEXUS every day as their actual system. A
milestone that cannot be dogfooded is misscoped.

Four ordering principles, each of which overrides "what seems most exciting":

1. **The spine before the organs.** Schema, job engine, event bus, and ModelGateway (M0)
   are imported by literally every module. Building a module before the spine means
   rewriting it after.
2. **The graph before the intelligence.** Importance scoring needs graph centrality;
   retrieval needs chunks and edges; recommendations need both. So knowledge + retrieval
   (M2) precede the insight engine (M3), which precedes agents (M5). Building
   recommendations on an empty graph produces a system that recommends nothing useful and
   teaches us nothing about whether the design works.
3. **The algorithmic floor before the LLM ceiling** — inside every milestone, not as a
   phase. ADR-019 says every feature has a deterministic baseline; that baseline is what
   we build first and what the acceptance criteria test. LLM refinement is the second
   commit, always. This keeps the product honest offline and makes every regression
   debuggable.
4. **The shell early, because the product is the interface.** The command palette, dock,
   and capture bar land in M0–M1. A keyboard-first product whose shell arrives at M6 will
   have six milestones of features designed for a shell that does not exist.

**Deliberately deferred to after M8:** multi-user, mobile, plugins-for-third-parties,
cloud sync, and every integration. These are non-goals in 01 §8, and they stay non-goals.

---

## Milestone map

| # | Milestone | Goal | Size |
|---|---|---|---|
| **M0** | Foundation & spine | The skeleton every module imports, plus a shell that opens | L |
| **M1** | The daily loop | Capture → tasks → a real Morning Briefing, floor-only | L |
| **M2** | Knowledge graph & retrieval | Everything connects; hybrid search actually works | L |
| **M3** | Insight engine | Scores, recommendations, and "why?" everywhere | L |
| **M4** | Execution depth | Goals cascade to tasks; dependencies, planning, time | M |
| **M5** | Cortex & first agents | The agent runtime, three agents, approval gates | XL |
| **M6** | Learning & Health | SRS reviews, concepts, habits, energy patterns | M |
| **M7** | Business Brain & Decisions | Metrics, pipeline, runway, decision analysis, calibration | L |
| **M8** | Autonomy & Memory | The full review cadence, memory layers, full agent roster | L |

```mermaid
graph TD
  M0[M0 · Foundation & spine] --> M1[M1 · The daily loop]
  M1 --> M2[M2 · Knowledge graph & retrieval]
  M2 --> M3[M3 · Insight engine]
  M1 --> M4[M4 · Execution depth]
  M3 --> M5[M5 · Cortex & first agents]
  M4 --> M5
  M3 --> M6[M6 · Learning & Health]
  M3 --> M7[M7 · Business Brain & Decisions]
  M5 --> M8[M8 · Autonomy & Memory]
  M6 --> M8
  M7 --> M8
```

M4 depends only on M1, so it can run in parallel with M2–M3 if capacity allows. M6 and M7
are independent of each other and both only need M3.

---

## Milestones in detail

### M0 — Foundation & spine · **L**

**Goal.** A running two-process system with the schema, job engine, event bus, model
gateway, and an app shell that opens — no product features yet.

**Scope.** Turborepo + pnpm workspaces per ADR-001. `packages/config` (tsconfig, eslint
with the import-boundary rule, tailwind preset, Zod env schema). `packages/db`: the full
Prisma schema from doc 03 §3, raw-SQL companion migrations (03 §4), repository base with
workspace scoping and optimistic concurrency (CONTRACTS C1/§1.7a). `packages/core`: ids,
Result types, the FSM harness and the nine machines from 02 §10, command/query base
classes. `packages/events`: the typed catalog (02 §7, naming per CONTRACTS C5) and the
outbox dispatcher. `apps/engine`: the job engine from 02 §8 — atomic claim, worker pool,
retries with jitter, timeouts, heartbeat janitor, quarantine, cron scheduler.
`packages/ai`: ModelGateway with the reservation protocol (CONTRACTS C7), Anthropic +
OpenAI-compatible adapters, tier routing, structured-output enforcement, response cache.
`packages/ui`: tokens from 07 §2, the shadcn base set, and the shell — sidebar, dock,
command palette (navigate + command modes only). `apps/web`: Next.js, tRPC wiring, local
auth (ADR-008), SSE transport with notification tailing (02 §11).

**Acceptance criteria.**
- `pnpm install && pnpm nexus` starts web + engine on a clean machine with no other
  software installed; the shell opens at `localhost:3000`.
- `pnpm verify` (lint → typecheck → test) is green, and the import-boundary lint rule
  fails a deliberate cross-context import in a test fixture.
- A job enqueued in `web` inside a domain transaction is executed by `engine`; killing
  `engine` mid-job and restarting it completes the job exactly once (heartbeat reclaim).
- A domain event written to the outbox reaches a consumer, and replaying it twice produces
  one effect (idempotency by event id).
- The ModelGateway refuses to exceed a $0.10 test cap under two processes hammering it
  concurrently, and a killed process's `reserved` row is swept and refunded.
- Command palette opens in < 50 ms and navigates between empty screens.

**Deferred.** Every domain feature. Palette search/create/ask modes. Any AI-generated
content.

**Depends on.** Nothing.

---

### M1 — The daily loop · **L**

**Goal.** NEXUS becomes daily-usable: capture anything, manage tasks, and receive a real
Morning Briefing — all floor-only, no LLM required.

**Scope.** Capture context: QuickCapture bar (07 §3.5), inbox triage, file import
(CSV/markdown/text) with the staged upload → preview → confirm → ingestion-job pipeline
(06 §7). Execution v1: Task CRUD with the seven-state FSM including `blocked`, the task
list and board, keyboard triage. Briefing v1: the assembly pipeline from 04 §8 running
**floor-only** — deterministic section selection, no narration. The Today screen (07 §5.1)
as the app's home. Notification → SSE → UI push for "briefing ready".

**Acceptance criteria.**
- Capture from the palette to a persisted node in < 200 ms, without leaving the keyboard.
- A CSV of 500 rows imports with a preview step and is undoable as one batch.
- The Morning Briefing generates on schedule at 06:30 local via the cron scheduler, with
  the machine having been asleep (catch-up policy `latest` fires it once, not three times).
- **The briefing is generated with no network access at all** and still contains ranked
  tasks, deadlines, and habit state. This is the ADR-019 floor proving itself.
- Every briefing item links to the entity it came from.

**Deferred.** LLM narration (M3, once scores exist to narrate). Goals/projects (M4).
Semantic search (M2).

**Depends on.** M0.

---

### M2 — Knowledge graph & retrieval · **L**

**Goal.** Everything the user captures connects, and hybrid search finds it.

**Scope.** Node registry and the nine-kind edge model (CONTRACTS C3). Content entities
(note, document, book, article, idea, person, company, meeting note). Chunking pipeline
with contextual headers (03 §4.1). FTS5 BM25 + query expansion via `node_alias`. The local
ONNX embedding module — downloaded once at setup, then fully offline. RRF fusion, spreading
activation over `edge_bidir`, and the composed `retrieve(context, query, budget)` contract
(04 §3). Palette search-everything mode. GraphCanvas (07 §4) with keyboard navigation and
its accessible list-view fallback. Enrichment pipeline v1: link extraction proposing edges
for user confirmation.

**Acceptance criteria.**
- Search returns in < 150 ms p95 over a 30 k-node corpus.
- With the embedding model absent, search still works on BM25 + graph expansion alone, and
  the UI says so honestly rather than silently returning worse results.
- Spreading activation surfaces a related node that shares no keywords with the query.
- Machine-proposed edges land as `status='proposed'` and require confirmation; nothing
  silently rewires the user's graph.

**Deferred.** LLM reranking (add once cost telemetry exists). Auto-summarisation (M3).

**Depends on.** M1.

---

### M3 — Insight engine · **L**

**Goal.** Every entity carries scores that explain themselves, and the briefing gets its
voice.

**Scope.** The four scoring algorithms with the real formulas from 04 §5, writing
`insight_score` rows with `input_snapshot` (CONTRACTS C6). Score recomputation driven by
events, never in request paths. `Insight` envelopes: summary, suggested actions, forecast.
Recommendation lifecycle with accept/snooze/dismiss-with-reason. The `query.why`
provenance endpoint and the "why?" affordance everywhere a score appears (07 §4). LLM
refinement bounded to ±15 points, enforced in the Zod schema. Briefing narration. The
Inspector v1: model spend, job queue, trace browser.

**Acceptance criteria.**
- The property test passes: re-running `priority@1` against any stored `input_snapshot`
  reproduces `floor_value` bit-for-bit.
- Every visible score opens a "why?" panel showing its terms, weights, and contributions.
- Pulling the network cable degrades scores to floor-only, badges the UI, and breaks
  nothing.
- A model attempting a ±40 refinement is rejected by schema validation, logged, and the
  floor stands.

**Deferred.** Cross-entity forecasting (M7). Cognitive dimensions (M6).

**Depends on.** M2.

---

### M4 — Execution depth · **M**

**Goal.** Goals cascade into projects, milestones, and tasks with real dependency logic.

**Scope.** Goal/Project/Milestone entities and FSMs (02 §10). Task dependencies with cycle
detection, auto-block/auto-unblock cascade jobs. Deadline pressure and dependency
criticality feeding the priority formula. TimeBlocks and the planner surface. Recurring
tasks. Goals cascade view (07 §5.4).

**Acceptance criteria.**
- Completing a blocker auto-unblocks dependents within one job cycle and emits the correct
  per-verb events.
- A dependency cycle is rejected at insert with a clear error naming the cycle.
- Goal progress rolls up from task completion without a full recompute.

**Depends on.** M1 (can run parallel to M2–M3).

---

### M5 — Cortex & first agents · **XL**

**Goal.** The agent runtime works, is resumable, and three agents earn their keep.

**Scope.** The Cortex executor from 05 §1: six node kinds, checkpoint-per-node,
resume semantics, `effect_journal` exactly-once act-tools, budget leases, cancellation.
ToolRegistry with the 19-tool v1 catalog and the three permission tiers. Approval gates
end-to-end: `approval_request` → 06 §5.10 → 07's ApprovalGateDialog, including
edit-then-approve. AgentRunViewer with live step streaming. First three agents: **Planner**
(decompose a goal), **Knowledge Curator** (propose edges, find orphans), **Researcher**
(local-corpus synthesis with honest gap reports).

**Acceptance criteria.**
- Killing `engine` mid-run and restarting resumes without re-executing any completed node
  and without duplicating any side effect (the `effect_journal` test).
- An act-tool cannot execute without an approval gate; a lint rule plus a registry-walking
  test prove no tool can reach the network except via ModelGateway.
- A run exceeding its budget stops at a node boundary with partial output salvaged and
  tagged, not lost.
- `resumeCount ≥ 3` quarantines the run and surfaces it in the Inspector.

**Depends on.** M3, M4.

---

### M6 — Learning & Health · **M**

**Goal.** NEXUS tracks what the user knows and how they are actually doing.

**Scope.** Concepts, mastery, flashcards, and the FSRS-lite scheduler on the 0–3 scale
(CONTRACTS C9). ReviewSession flow (07 §4) with the `1 2 3 4` keybinding. Auto-generated
cards from captured knowledge (proposed, never auto-accepted). Habits with the four-state
FSM, logs, streaks-as-data. Mood/energy/sleep self-reports. The cognitive model from 04 §6
— EWMA updates with decay toward prior, confidence intervals shown in the UI, and the
explicit "what we will not infer" list rendered in Settings.

**Acceptance criteria.**
- A 500-card import does not produce a synchronized review avalanche (the ±5 % jitter
  works, verified by simulating 180 days).
- Every cognitive estimate displays a confidence interval and its contributing signals.
- Learning Coach suggestions never fire more than the interruption budget allows.

**Depends on.** M3.

---

### M7 — Business Brain & Decisions · **L**

**Goal.** The business half of the system: money, pipeline, and better decisions.

**Scope.** BusinessProfile, MetricSeries/MetricPoint, the `Entry` ledger, Client, Deal
pipeline board, Invoice with overdue detection, Offer. Runway and burn computation with
the forecast bands from 04 §7. Decision entity with options, expected value, opportunity
cost against the user's real alternatives, and the calibration record (Brier scoring of
the user's own probability estimates). Financial Analyst and CEO agents.

**Acceptance criteria.**
- Runway recomputes on every ledger write and emits `business.runway.updated@1` only past
  the user's delta threshold.
- The calibration curve renders from at least 20 resolved predictions and is honest about
  small-sample uncertainty.
- Overdue invoices surface as risk-flag recommendations with the amount at stake.

**Depends on.** M3.

---

### M8 — Autonomy & Memory · **L**

**Goal.** The system becomes proactive on its own cadence and remembers across time.

**Scope.** The full review cadence (evening, weekly, monthly, quarterly, annual) plus the
domain reports, each with its producing agent, ReviewCycle FSM, and reader UI. The
Chief-of-Staff orchestrator with subagent trees and Decision-as-arbitration for conflicting
recommendations. The four memory layers (ADR-012): episodic summaries, semantic memory with
provenance and decay, procedural pattern mining. MemoryInspector (07 §5) for correcting
what NEXUS believes. The remaining agent roster.

**Acceptance criteria.**
- Every memory row traces to the events that produced it, and correcting one at the root
  propagates.
- The interruption budget holds: never more than two proactive surfacings per day,
  regardless of how much the agents find.
- A missed evening review is skipped, never nagged (product principle 7).

**Depends on.** M5, M6, M7.

---

## M0 work items (1–3 day granularity)

1. Monorepo skeleton: Turborepo, pnpm workspaces, `packages/config` (tsconfig base, eslint
   + import-boundary rule, prettier, Zod env schema).
2. ~~**Spike (blocking): Prisma driver-adapter vs better-sqlite3.**~~ ✅ **DONE** —
   [docs/spikes/M0-prisma-better-sqlite3.md](spikes/M0-prisma-better-sqlite3.md).
   Connections are *not* shared (the adapter owns its own), but
   `prisma.$transaction` + `tx.$executeRaw` is atomic across ORM and raw SQL, so ADR-006
   holds and the fallback is not needed. Adds one item to §3 below: `packages/db` must
   export `withTransaction(fn)` as the sole write path.
3. `packages/db`: Prisma schema part 1 — Identity, kernel tables, Knowledge graph, Node
   registry. Migration runner including the raw-SQL companion mechanism.
4. `packages/db`: Prisma schema part 2 — Execution, Learning, Health, Business, Decision,
   Memory, AI/Ops. Indexes as specified in doc 03.
5. Repository base: workspace scoping enforced in the query builder, optimistic
   concurrency helper, soft-delete policy, transaction wrapper.
6. `packages/core`: `id()`, Result/error types, the FSM harness, and the nine machines with
   their exhaustive `state × command` tests.
7. `packages/events`: typed catalog with Zod schemas and versions; outbox writer;
   contract-hash check for build drift.
8. Job engine part 1: tables, atomic claim, worker pool, per-type concurrency, timeouts.
9. Job engine part 2: retries with backoff + jitter, heartbeat janitor, quarantine,
   crash recovery, `job_run` history, cron scheduler with catch-up policies.
10. Outbox dispatcher: tail, fan-out to job handlers, idempotent consumption, replay tool.
11. `packages/ai`: ModelGateway core — provider adapters, tier routing, streaming,
    structured-output enforcement with bounded repair retry.
12. ModelGateway budgets: `model_budget`, the reservation protocol, janitor sweep for stale
    reservations, response cache, circuit breaker, offline detection.
13. `apps/web`: Next.js App Router skeleton, tRPC server + client, local auth with
    passphrase lock, session handling, secret storage via OS keychain.
14. SSE transport: notification tailing, channel subscription, `Last-Event-ID` replay,
    reconnect with resync frame.
15. `packages/ui`: tokens (07 §2) as Tailwind v4 `@theme`, self-hosted fonts, base shadcn
    components, light/dark with the `data-theme` override.
16. The shell: sidebar with SystemChip (engine heartbeat), dock, command palette in
    navigate + command modes, full keyboard map scaffolding.
17. Test harness: Vitest with per-test SQLite, Playwright smoke test, `pnpm verify`
    composite, git pre-push hook.

## M1 work items (1–3 day granularity)

1. Capture context: schema, commands, QuickCapture bar, palette create-mode.
2. Inbox triage screen with keyboard-first classification.
3. File import part 1: staged upload endpoint, parser for CSV/markdown/text, preview.
4. File import part 2: ingestion job, batch tagging, batch undo.
5. Task entity: FSM wiring, commands, optimistic concurrency, per-verb events.
6. Task list + board UI with keyboard triage and optimistic updates with rollback.
7. Briefing assembly: candidate queries, the deterministic bucket-capped selector, the
   `BriefingDoc` output contract.
8. Briefing scheduling: cron entry at 06:30 local, catch-up `latest`, generation job,
   `briefing_ready` notification.
9. BriefingReader UI with per-item entity links and the feedback keystroke.
10. Today screen assembly: briefing + recommendation feed placeholder + habit strip.
11. Empty states that teach capture (07 §5) — the cold-start problem is a design
    deliverable, not a placeholder.
12. Offline-mode E2E test: disable the network, assert the full M1 loop still works.

---

## Open questions, assigned

Each unresolved question from docs 01–07 now has a milestone, a decider, and the evidence
that settles it. None is left to be discovered during implementation.

| # | Question | Decide in | Settled by |
|---|---|---|---|
| 1 | ~~Prisma driver-adapter vs better-sqlite3 transaction interop~~ | ✅ **Resolved** | [Spike M0-2](spikes/M0-prisma-better-sqlite3.md): two connections, one file; transactions are Prisma-driven; ADR-006 intact |
| 2 | Local embedding model + dimensionality (384 vs 768) — changes storage sizing | **M2** | Benchmark retrieval quality vs disk on a real corpus |
| 3 | ModelGateway in `web` or `engine` only (06 OQ1) | **M0** (item 12) | Falls out of the reservation design; engine-owned unless chat streaming demands otherwise |
| 4 | Notification tail: 200 ms poll vs `PRAGMA data_version` wake | **M1** | Measure WAL read-load of polling under real use |
| 5 | Palette index placement: server memory vs IndexedDB mirror | **M2** | The < 30 ms budget, measured with a real corpus |
| 6 | FTS5 tokenizer for non-English corpora | Post-M8 | Only matters when a non-English user exists; schema already accommodates |
| 7 | `ScoreHistory` write-damping thresholds (once/day, \|Δ\| ≥ 2) | **M3**, revisit M6 | Real telemetry; the eval suite asserts sparkline fidelity survives |
| 11 | FSRS-lite seed values for a new card (`stability = 1`, `difficulty = 0.3`) | **M6** | Chosen during schema transcription because CONTRACTS C9 specifies the multipliers but not the seeds. Calibrate against real review logs once ~200 reviews exist; the columns already hold whatever the tuning concludes |
| 8 | Rate-limit token-bucket numbers | **M1**, calibrate M4 | UI telemetry; move to workspace Settings if power use trips them |
| 9 | Upload endpoint folding into tRPC | Post-M8 | When tRPC binary/FormData support stabilises |
| 10 | Full-database encryption (SQLCipher) | **Decided** — rejected for v1 | CONTRACTS C11; revisit only for shared/managed devices |

---

## Risk register

| # | Risk | Mitigation | Early-warning signal |
|---|---|---|---|
| 1 | **Cold start**: an empty graph makes every intelligent feature look stupid | Empty states that teach capture; import pipeline in M1; seed the graph from the founder's real corpus during M2 dogfooding | Briefing has < 3 items after two weeks of use |
| 2 | **Briefing quality**: the daily artifact is boring or wrong, and the habit never forms | Floor-only briefing ships first and must be independently useful; one-keystroke feedback from day one; AGR tracked as the north star | Briefing open rate below 60 % of days |
| 3 | **Scope explosion**: ten modules is a lot of surface for a small team | Milestones end at daily-usable increments; anything not dogfooded is cut; M6/M7 are parallel and either can slip without blocking M8 | A milestone runs > 1.5× its estimate with nothing shippable |
| 4 | **Owning the queue/runtime**: we build what others rent, and edge cases bite | Crash/resume semantics are acceptance criteria, not aspirations; chaos tests kill processes mid-job and mid-run in CI | Any "it worked on my machine" job bug reaching M2 |
| 5 | **LLM cost drift**: enrichment fan-out quietly burns the daily cap | Reservation protocol with per-feature partitions; Inspector spend meter from M0; degradation ladder tested | Daily spend regularly hitting 80 % threshold |
| 6 | **SQLite write contention** between web and engine under WAL | Engine batches writes; long reads use snapshots; the claim query is the only hot contended write | `SQLITE_BUSY` appearing in logs at all |
| 7 | **Trust collapse**: one confidently wrong score and the user stops believing every number | "Why?" on every score from M3; confidence intervals shown; scores never silently change without a traceable cause | User disabling recommendations or ignoring the feed |
| 8 | **Local embedding model** is too slow or too weak on real hardware | Retrieval works without it (BM25 + graph); it is an optional module, benchmarked in M2 before commitment | Search p95 > 300 ms, or semantic results no better than lexical |
| 9 | **Agent runaway**: an agent loops, spends, or acts wrongly | Budgets enforced by the executor not the agent; approval gates default-on for act-tools; depth limit 2; quarantine at 3 resumes | Any run hitting its step cap more than rarely |
| 10 | **Doc/implementation drift**: these nine documents rot as code lands | CONTRACTS becomes shared types in `packages/core` at M0 — the compiler enforces what review cannot; docs updated in the same PR as the code | A PR changing an event name without touching `packages/events` |

---

## Definition of done

Applies to every milestone without exception:

- `pnpm verify` green: lint (including the import-boundary rule), typecheck with
  `strict` + `noUncheckedIndexedAccess`, unit and integration tests.
- **The offline path is tested**, not assumed: every AI-touching feature has a test that
  runs it with the gateway disabled and asserts the floor behaviour.
- **The Inspector shows the new surface's internals** — new jobs appear in the queue view,
  new model calls in the trace view, new scores in the provenance view. A feature whose
  internals are invisible is not done.
- Evals updated: any new prompt has a golden set; any new scoring algorithm has a
  reproducibility property test.
- Docs updated in the same commit as the code, and `CONTRACTS.md` amended first if a
  shared vocabulary changed.
- Dogfooded for at least three days by the founder before the milestone is called done.

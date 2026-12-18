# NEXUS — Foundational Architecture Decisions (ADR Summary)

> These decisions are binding for all other design documents. Each records the choice,
> the reasoning, the trade-off accepted, and the escape hatch if we outgrow it.
> Status: **Accepted** unless marked otherwise. Date: 2026-07-19.
>
> **Prime directive:** NEXUS is local-first. It runs entirely on the user's machine.
> The only external network dependency is the LLM chat API. All intelligence beyond the
> model itself — retrieval, scoring, memory, scheduling, orchestration — is our own code.

---

## ADR-000 — Constraint charter (binding)

No external APIs except the LLM used for chat. No MCP. No LangGraph. No third-party
integrations (no Google, Notion, GitHub, calendar, email, Stripe). No Redis. No Docker
requirement. No Kubernetes. No microservices. No dedicated vector database. No cloud
dependencies. Everything works locally; the app must start with `pnpm install` + one
command on a stock machine. Every later ADR is shaped by this charter; any design doc
that violates it is wrong by definition.

**Consequence embraced:** every capability normally outsourced (queues, vector search,
observability, workflow engines, auth providers) becomes first-party code. That is not a
limitation — it is where this product's engineering depth and differentiation live.

---

## ADR-001 — Monorepo: Turborepo + pnpm workspaces

**Choice.** Single monorepo managed by Turborepo with pnpm workspaces (both are local dev
tools — no cloud involved).

```
nexus/
├── apps/
│   ├── web/          # Next.js app: UI, tRPC API, SSE streaming
│   └── engine/       # The intelligence process: jobs, schedulers, agents, enrichment
├── packages/
│   ├── core/         # Domain layer: entities, value objects, domain events, state machines
│   ├── db/           # Prisma schema (SQLite), client, repositories, raw-SQL migrations
│   ├── ai/           # Model gateway, retrieval, scoring, memory, Cortex agent runtime
│   ├── api/          # tRPC routers + contracts
│   ├── ui/           # Design system: tokens, shadcn-based components, motion primitives
│   ├── events/       # Typed event catalog, outbox dispatcher, bus abstractions
│   └── config/       # tsconfig, eslint, tailwind preset, env schema (zod)
```

**Trade-off.** A monorepo demands tooling discipline (build graph, cyclic-dependency
policing) vs. a single app's simplicity. Shared types across UI, API, jobs, and agents
are the core leverage of a TypeScript-first product; we pay the discipline cost.

---

## ADR-002 — Runtime topology: two local processes over one shared SQLite file

**Choice.** Exactly two long-lived processes on the user's machine:

- **`web`** — Next.js: serves the UI, handles tRPC commands/queries, streams SSE.
- **`engine`** — Node: runs the job system, schedulers, enrichment pipelines, and agents.
  Long AI work never blocks the request path.

Both share one SQLite database in WAL mode (single writer at a time, many readers —
SQLite handles cross-process WAL safely). Coordination between processes happens through
the database (jobs table, outbox), never through HTTP between them. Internally the code
is a modular monolith: bounded contexts with enforced boundaries (lint-enforced import
rules; contexts communicate via public module APIs and events only).

**Trade-off.** Microservices are banned and unnecessary; the risk of a monolith is
entanglement. We spend the savings on boundary discipline, so a future hosted/multi-user
edition can extract contexts by swapping the in-process bus — the seams exist, unpaid-for
infrastructure does not.

---

## ADR-003 — Language & typing: TypeScript strict everywhere

**Choice.** TypeScript `strict: true` + `noUncheckedIndexedAccess: true`. No `any` (lint
error). Zod validation at every boundary: API inputs, job payloads, event payloads, LLM
outputs, env/config. **Node 24 LTS** (revised from 22 during M0: 24 is the current LTS
line and is what the dev machine runs; `engines` allows ≥22 so the prior LTS still works).

**Trade-off.** Strictness slows initial writing; it is the cheapest insurance a 10-year
codebase can buy. LLM outputs are *always* schema-validated with retry-on-mismatch — an
AI product that trusts model output shapes is an incident generator.

---

## ADR-004 — Datastore: SQLite (WAL) via Prisma — one file holds everything

**Choice.** SQLite is the only datastore. One database file (default `./data/nexus.db`)
holds: relational domain data, the knowledge graph (node/edge tables), the event store,
audit history, job queue, agent checkpoints, memory layers, LLM traces, and embeddings
(as BLOBs). Prisma for schema/migrations/typed access; raw SQL where Prisma is weak:
FTS5 virtual tables (BM25 full-text search), recursive CTEs (graph traversal), window
functions (analytics).

**Why SQLite over Postgres.** No server to install or run — the app starts anywhere with
zero setup; single-file backup/restore; in-process reads are microsecond-fast, which our
read-heavy graph/scoring workloads exploit; WAL gives us the multi-process concurrency
the two-process topology needs. A single-user local OS is exactly SQLite's sweet spot.

**Trade-off.** We give up Postgres's write concurrency, RLS, and pgvector. Write
concurrency doesn't matter for one user; tenancy is enforced in the repository layer
(ADR-008); vectors are handled in-process (ADR-011). **Escape hatch:** the Prisma schema
stays Postgres-portable (no SQLite-only types in domain tables; FTS5/vector tables are
isolated behind repository interfaces), so a hosted edition is a migration, not a rewrite.

---

## ADR-005 — Background work: a first-party persistent job system (no Redis, no BullMQ)

**Choice.** We build the **NEXUS Job Engine** in `packages/core` + `apps/engine`:

- Jobs are rows in SQLite: type, payload (Zod-validated), status, priority, run-at,
  attempts, backoff, idempotency key, correlation id, result/error.
- The engine process runs a worker pool that claims jobs atomically
  (`UPDATE ... WHERE status='pending' RETURNING` pattern), executes with per-type
  concurrency limits and timeouts, retries with exponential backoff + jitter.
- Recurring work (briefings, score refreshes, memory consolidation, backups) is a
  cron-style scheduler table evaluated by the engine.
- Every job run is recorded — the built-in Inspector UI (ADR-016) shows live and
  historical runs.

**Trade-off.** BullMQ+Redis would hand us this — at the cost of a Redis server, which is
banned and unneeded at single-user scale (dozens of jobs/minute, not thousands/sec).
Owning the queue means owning edge cases (crash recovery, poison messages), so the design
doc must specify them explicitly. In exchange: zero infrastructure, perfect
introspection, and jobs transactional with domain writes (job + state change commit
atomically in one SQLite transaction — a property Redis queues cannot give at all).

---

## ADR-006 — Eventing: transactional outbox + typed in-process event bus

**Choice.** Domain events append to an `event_store` table *in the same transaction* as
the state change. The engine tails the store and dispatches to consumers (enrichment,
scoring, memory, agent triggers) as jobs — idempotent by event id. The event catalog in
`packages/events` types every event with a Zod schema and version. The event store
doubles as the user-visible timeline and the audit log — one mechanism, three features.

**Trade-off.** Kafka/NATS-grade replay and throughput are irrelevant at this scale; the
outbox gives atomicity with business writes, full history, and replayability with zero
infrastructure. The dispatcher is the only component that knows the transport — the seam
for a future distributed edition.

---

## ADR-007 — API: tRPC for the first-party client, CQRS-lite

**Choice.** tRPC v11, routers organized by bounded context. Mutations are command
handlers in the service layer (validate → load → domain transition → persist + events in
one transaction). Queries hit read-optimized query services (tailored SQL, views —
bypassing domain objects freely). No REST/GraphQL surface at v1 — there are no external
consumers by constraint.

**Trade-off.** tRPC couples client and server to TypeScript; we own both ends, so the
coupling is pure benefit (end-to-end types, zero codegen). Full CQRS with materialized
read models everywhere is premature; we adopt the shape (command/query separation) so
read models can materialize later without API changes.

---

## ADR-008 — Identity: local-first single-user auth, multi-workspace schema

**Choice.** No OAuth, no identity provider. v1 auth is a local account: optional
passphrase lock (argon2id hash stored locally), session cookie for the browser client.
The schema still models User and Workspace, and every domain row carries `workspaceId`
with repository-layer scoping on every query.

**Trade-off.** Carrying workspace scoping for a single local user costs one column and a
query-builder rule; it keeps "multi-user someday" a migration instead of a rewrite, and
cleanly separates e.g. personal vs. business workspaces even for one human.

---

## ADR-009 — Model access: provider-agnostic gateway; the LLM API is the *only* socket out

**Choice.** A `ModelGateway` in `packages/ai` is the single choke point for network
access. Anthropic chat API primary; any OpenAI-compatible endpoint configurable —
including local model servers (which make NEXUS fully offline-capable). Task-tier
routing: `reasoning` (frontier model — agent planning, briefings, decision analysis),
`standard` (mid model — summaries, extraction, scoring assists), `fast` (small model —
classification, routing). Per-call logging (tokens, cost, latency, prompt version),
per-day/per-task budgets enforced in the gateway, response caching keyed on
prompt-version + input hash, graceful degradation: when offline or over budget, every AI
feature falls back to its algorithmic baseline (ADR-011/ADR-019) instead of erroring.

**Trade-off.** The abstraction costs same-day access to provider-specific features; it
buys provider independence and a real offline story. Prompts are versioned files in the
repo — reviewable in PRs, regression-tested by the local eval harness (ADR-017).

---

## ADR-010 — Agent runtime: **Cortex**, a first-party typed state-graph executor (no LangGraph)

**Choice.** We build our own agent runtime in `packages/ai`:

- An agent is a **typed state graph**: nodes are steps (LLM call, tool call, pure
  computation, decision branch, human-approval gate), edges are typed transitions; state
  is a Zod-schema'd object.
- The executor persists a **checkpoint to SQLite after every node** — runs are
  resumable after crashes, inspectable step-by-step in the Inspector UI, and cancellable.
- Tools come from a typed **ToolRegistry**; every tool is local (query DB, search
  knowledge, compute scores, read/write user files with permission) — no external calls
  except through the ModelGateway.
- Budgets (tokens, cost, wall-clock, step count) are enforced by the executor, not by
  agent goodwill. Side-effectful actions route through an approval gate by default.

**Trade-off.** LangGraph is banned and would anyway be a heavy dependency whose
abstractions we'd fight. Owning the runtime means owning correctness of
checkpoint/resume semantics — the agent architecture doc must specify them precisely. In
exchange the runtime is small, fully typed against our domain, and its every step is
visible in our own tracing. This is a core competency for an AI OS, not a place to rent.

---

## ADR-011 — Retrieval & the graph: hybrid, algorithmic, fully local (no vector DB)

**Choice.** Retrieval is a pipeline of first-party algorithms over SQLite:

1. **Lexical:** FTS5 BM25 over all text content (works instantly, zero AI cost).
2. **Semantic (optional module):** embeddings from a small local model running
   in-process via ONNX (downloaded once at setup, then fully offline — never a runtime
   API). Vectors stored as BLOBs; search is brute-force cosine over Float32Arrays —
   at personal-corpus scale (≤ a few hundred thousand chunks) this is milliseconds.
3. **Fusion:** reciprocal rank fusion merges lexical + semantic lists.
4. **Graph expansion:** spreading activation over the knowledge-graph edge table
   (recursive CTEs, decay per hop, edge-type weights) pulls in connected context that
   pure similarity misses.
5. **Rerank (optional):** `fast`-tier LLM rerank for high-stakes retrievals only.

**Why not a vector DB.** Banned — and unnecessary: dedicated vector DBs earn their keep
at tens of millions of vectors with high QPS; a personal corpus is orders of magnitude
smaller. Same for Neo4j: our traversals are 1–3 hops joined with relational data, which
SQLite recursive CTEs handle well. `VectorStore` and `GraphStore` interfaces isolate the
implementations — swappable if a hosted edition ever needs more. If the local embedding
model is absent, the system runs on layers 1+4 alone with graceful quality degradation.

---

## ADR-012 — Memory architecture: four layers, all in SQLite

**Choice.**

1. **Working memory** — current session context, in-process (per-conversation state).
2. **Episodic memory** — the event store + periodic LLM-written summaries of time spans.
3. **Semantic memory** — extracted facts/preferences/beliefs with confidence and
   **provenance** (which events produced each memory), embedded and linked into the graph.
4. **Procedural memory** — learned behavioral patterns ("deep work best 9–11am")
   produced by scheduled inference jobs over episodic data.

Memory writes are inferred by background jobs, never blocking user actions. Confidence
decays without reinforcement; every memory is traceable to its sources, so wrong memories
can be corrected at the root. Memory retrieval uses the ADR-011 pipeline.

---

## ADR-013 — Workflow engine & state machines: explicit typed FSMs in the domain layer

**Choice.** Entities with lifecycles (Goal, Project, Task, AgentRun, Briefing, Decision,
ReviewCycle, Job) get explicit finite state machines: typed transition maps in
`packages/core` (state × event → new state + emitted domain events), state persisted in
SQLite, transitions only via commands. No FSM library.

**Trade-off.** XState offers statecharts and tooling but a large conceptual surface; our
machines are flat (5–10 states) and a 40-line typed transition map is dependency-free and
trivially testable. Revisit only if hierarchical/parallel states genuinely appear.

---

## ADR-014 — Realtime: SSE + in-process pub/sub

**Choice.** Server-Sent Events for LLM token streaming and server-push (briefing ready,
agent step completed, scores updated). Publisher is an in-process emitter in `web`; the
engine signals `web` by writing notification rows that `web` tails (the DB is the bus —
consistent with ADR-002). Client state: TanStack Query + tRPC over SSE for subscriptions.

**Trade-off.** WebSockets are bidirectional; our realtime needs are ~entirely
server→client (client→server goes through normal mutations), and SSE survives proxies and
auto-reconnects. One `RealtimeClient` interface on the client is the swap seam.

---

## ADR-015 — Frontend: Next.js App Router + Tailwind v4 + shadcn/ui + Motion

**Choice.** Next.js 15+ App Router. Server components for content-heavy surfaces
(reports, timelines, documents); client components for the operating shell (command
palette via `cmdk`, dock, boards, graph canvas). Tailwind CSS v4 token-first theme (CSS
variables, dark-first). shadcn/ui as the owned component base (copied in, not a
dependency). Motion for animation. All of it is npm packages running locally — no CDNs,
no external fonts at runtime (fonts self-hosted).

**Trade-off.** RSC + heavy interactivity is a real tension; the server/client split above
resolves it deliberately. Owning shadcn components means more maintenance and total
control — correct for a product whose UI is the product.

---

## ADR-016 — Observability: built-in, self-contained — and a product feature

**Choice.** No Sentry, no Langfuse, no OTel exporters. Instead:

- **Structured logs** (pino) to rotating local files, correlation ids across
  web → job → agent → model call.
- **Trace store in SQLite:** every model call (prompt version, tokens, cost, latency),
  every agent run (step-by-step with checkpoints), every job run.
- **The Inspector** — a first-class UI surface in NEXUS showing live agent runs, job
  queues, model spend, and "why did it recommend this?" provenance chains.

**Trade-off.** We build what vendors give free. But an AI OS whose core loop is invisible
background reasoning *needs* legible internals — and for a trust-critical personal system,
transparency ("show me exactly why") is a differentiator, not plumbing. Non-negotiable.

---

## ADR-017 — Testing & quality gates: local, no CI service

**Choice.** Vitest for unit + integration (SQLite in-memory/per-test file — no
Testcontainers needed), Playwright for critical-path E2E, contract tests over the event
catalog and job payloads, and a **local eval harness**: golden-set regression tests for
prompts and scoring algorithms, run on demand and before release tags. Quality gate is
`pnpm verify` (lint → typecheck → test) enforced by a local git pre-push hook. Git is
used as a local VCS; no GitHub integration is required by the product or the process.

---

## ADR-018 — Distribution & operations: one command, one file, boring by design

**Choice.** `pnpm install` then `pnpm nexus` starts both processes (web + engine) with
sensible defaults. All state lives under `./data/` (database, logs, local models,
config). Backups are a scheduled job using SQLite `VACUUM INTO` snapshots with rotation.
No Docker, no cloud — Docker may optionally be *offered* later for convenience, never
required.

---

## ADR-019 — Intelligence contracts: algorithmic floor, LLM ceiling

**Choice.** Every scoreable entity implements a uniform **Insight contract**: summary,
importance (0–100), priority (0–100), confidence (0–1), risk (0–100), relationships,
suggested actions, forecast. Two rules govern all intelligence features:

1. **Algorithmic floor:** every score/recommendation has a deterministic, explainable
   baseline computed from data (recency, graph centrality, deadlines, dependency
   criticality, EWMA trends, spaced-repetition curves, expected-value math). The system
   is useful with the network cable unplugged.
2. **LLM ceiling:** models refine, explain, and synthesize on top of the floor — never
   replace it. Every stored score records the algorithm/model version and input snapshot
   that produced it (reproducibility), recomputed on relevant events via jobs — never
   synchronously in request paths.

**Trade-off.** Designing real algorithms is harder than "ask the model." It is also what
makes NEXUS fast, cheap, debuggable, offline-capable — and genuinely an operating system
rather than a chat wrapper.

---

*Everything above is binding for docs 01–08. Deviations require editing this file first.*

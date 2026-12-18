# NEXUS — Cross-Document Contracts (Normative)

> **Status: normative.** This document outranks docs 01–08 on every item it covers, and
> is outranked only by `BRIEF.md` and `00-foundational-decisions.md`.
>
> **Why this exists.** Docs 02–07 were authored in parallel by separate specialists. That
> bought depth per document and cost consistency between them: three adversarial reviews
> found 49 defects, of which 16 were independently verified before triage was cut short.
> Almost every verified defect was the same failure — two documents naming the same thing
> differently, or specifying the same mechanism three incompatible ways. Fixing those
> pairwise would invite the drift to return on the next edit.
>
> So each contested item is settled **once, here**, with the losing alternative and the
> reason recorded. When a design doc and this file disagree, this file wins and the doc is
> a bug. When implementation begins, these contracts become shared types in
> `packages/core` and `packages/events` — the compiler, not review discipline, enforces
> them from that point on.

## Table of contents

- [C1. Identifiers](#c1-identifiers)
- [C2. Money, cost, and time units](#c2-money-cost-and-time-units)
- [C3. Edge kind vocabulary](#c3-edge-kind-vocabulary)
- [C4. State machine vocabularies](#c4-state-machine-vocabularies)
- [C5. Event catalog naming](#c5-event-catalog-naming)
- [C6. The score / Insight contract](#c6-the-score--insight-contract)
- [C7. LLM budget enforcement](#c7-llm-budget-enforcement)
- [C8. Retrieval grain](#c8-retrieval-grain)
- [C9. Spaced-repetition grading](#c9-spaced-repetition-grading)
- [C10. Notifications and realtime](#c10-notifications-and-realtime)
- [C11. Kernel tables](#c11-kernel-tables)
- [C12. Transactions are Prisma-driven](#c12-transactions-are-prisma-driven)
- [C13. Workspace scoping applies to entities, not dependent detail rows](#c13-workspace-scoping-applies-to-entities-not-to-dependent-detail-rows)
- [C14. `MetricPoint.value` is a float, and money never lives there](#c14-metricpointvalue-is-a-float-and-money-never-lives-there)
- [Conformance checklist](#conformance-checklist)

---

## C1. Identifiers

**Decision.** Every domain row id is a **cuid2** (`TEXT`, 24 chars), generated in the
repository layer via `@paralleldrive/cuid2`.

**Rejected: ULID/UUIDv7** (proposed by 06 §2, 02 §7, 05 §1.2). Doc 03 §1.1 rejects them
for a substantive reason we affirm: ids appear in provenance chains, exports, and shared
briefing artifacts, and a sortable id **leaks creation time** to anyone who sees it.
Opacity is a privacy property, not a style preference.

**Consequence — this was a hard bug.** `z.string().ulid()` rejects every cuid2, so the
API layer as written in 06 §2 would reject every live id at the boundary. The shared
validator is:

```ts
// packages/core/src/ids.ts — the ONLY id validator any doc or module may use
export const id = () => z.string().regex(/^[a-z][a-z0-9]{23}$/, 'expected cuid2')
export type Id<Brand extends string> = string & { readonly __brand: Brand }
```

**Exception — monotonic streams.** Four append-only tables use
`INTEGER PRIMARY KEY AUTOINCREMENT` because consumers page them by cursor and ordering
*is* the contract: `event_store.seq`, `notification.id`, `job_run.id`, `agent_step.seq`.
These ids are internal (never exported, never shown in provenance output), so the
timestamp-leak objection does not apply. No other table may use an integer id.

**Never** order by a cuid2. Order by `createdAt` with the id as a stable tiebreaker.

---

## C2. Money, cost, and time units

Two different concerns, two different units. Conflating them was the source of a verified
defect (06 §5/§6 priced LLM calls in integer cents, where a real $0.0021 call rounds to
**zero** and the Inspector spend meter reads zero forever).

| Concern | Unit | Field naming | Type |
|---|---|---|---|
| **LLM cost** | integer **micro-USD** (1 USD = 1 000 000) | `costMicroUsd`, `maxMicroUsd`, `spentMicroUsd`, `dailyCapMicroUsd` | `Int` |
| **Business money** | integer **minor currency units** + explicit currency | `amountMinor` + `currency` (ISO-4217) | `Int` + `TEXT` |
| **Durations** | integer **milliseconds** | `*Ms` (`timeoutMs`, `durationMs`) | `Int` |
| **Timestamps** | UTC ISO-8601 in transport, `DATETIME` in SQLite | `*At` | — |

**Banned:** cents for LLM cost (06), microcents (02 §7/§12), floating `maxCostUsd`
(05 §1.5), and any float for money anywhere. Floating-point money in a system that sums
thousands of rows to compute runway is a correctness bug waiting for a demo.

---

## C3. Edge kind vocabulary

The knowledge graph is the product's spine, and three docs defined three different edge
vocabularies (03: `part_of/mentions/relates_to`; 04: `blocked_by/belongs_to/similar_to`;
02 §4.2 and 06 §5.3: `references/blocks/supports/contradicts/derived_from/about`). The
canonical set is these **nine kinds** — the union, deduplicated, with weights for
spreading activation (04 §3.4):

| Kind | Meaning | Origin | Activation weight |
|---|---|---|---|
| `part_of` | structural containment (task→project, chunk→node) | user + system | 0.90 |
| `blocks` | execution dependency (task→task) | user | 0.90 |
| `derived_from` | provenance (summary→source, memory→event) | system | 0.80 |
| `references` | explicit user-authored link | user | 0.75 |
| `about` | topical (note→concept) | user + extraction | 0.70 |
| `mentions` | extracted entity mention | extraction | 0.55 |
| `supports` | argumentative support | user + extraction | 0.60 |
| `contradicts` | argumentative conflict | user + extraction | 0.60 |
| `similar_to` | computed embedding similarity | system only | 0.40 |

**Renames applied:** `belongs_to` → `part_of`; `relates_to` → `references`;
`blocked_by` → the inverse of `blocks`.

**Inverses are never stored.** Traversal reads the `edge_bidir` view, which unions the
edge table with its transpose. Storing both directions doubles writes and guarantees
eventual disagreement between them.

**Column names** (settling 03 vs 04): `edge(sourceId, targetId, kind, weight, ...)`.
The weight lookup table is `edge_kind_weight(kind, weight)` — not `edge_type_weight`, and
the column is `kind`, never `edge_type`.

`similar_to` is **system-generated only** and excluded from provenance chains — a
computed similarity is not evidence, and letting it appear in a "why did you recommend
this?" answer would make the explanation circular.

---

## C4. State machine vocabularies

Every FSM state set is fixed here. Doc 02 §10 owns the *transitions*; this table owns the
*state names*, because a state a doc forgets is a feature that cannot persist (verified
defect: 03's `Task.status` omitted `blocked`, and its CHECK trigger hard-coded the
six-value list — so the entire dependency/cascade-unblock feature in 02 §6 had nowhere to
store its state).

**Doc 02 §10 is the authority for the machines it lists** — it defines them with
transitions and guards, which is the harder and more valuable half. This table reproduces
those state sets verbatim so no other doc has to guess, and adds the machines 02 omitted.

Taken verbatim from 02 §10:

| Entity | States |
|---|---|
| **Goal** | `draft, active, paused, achieved, abandoned` |
| **Project** | `proposed, active, paused, done, cancelled` |
| **Task** | `backlog, planned, active, blocked, review, done, dropped` |
| **Habit** | `draft, active, paused, retired` |
| **AgentRun** | `pending, running, waiting_approval, completed, failed, cancelled` **+ `quarantined`** |
| **Briefing** | `scheduled, assembling, narrating, ready, viewed, archived` |
| **Decision** | `draft, open, decided, outcome_pending, closed, abandoned` |
| **ReviewCycle** | `scheduled, in_progress, completed, skipped` |
| **Job** | `pending, running, succeeded, failed, quarantined, cancelled` |

Defined here because 02 §10 omitted them:

| Entity | States |
|---|---|
| **Deal** | `lead, qualify, propose, negotiate, won, lost` |
| **Client** | `lead, active, dormant, churned` |
| **Invoice** | `draft, sent, paid, overdue, void` |
| **ApprovalRequest** | `pending, granted, denied, expired` |
| **Recommendation** | `proposed, surfaced, accepted, snoozed, dismissed, expired` |

**One amendment to 02 §10:** `AgentRun` gains `quarantined`, because 05 §7 quarantines a
run at `resumeCount ≥ 3` and 02's set has nowhere to put it. Note `completed`, not
`succeeded` — 02's word wins, and doc 03's schema comment must match.

**Job states settled:** `claimed` and `dead` (03) are dropped. The atomic claim
(`UPDATE … WHERE status='pending' RETURNING`) transitions `pending → running` in one
statement, so `claimed` never exists as an observable state; `dead` is renamed
`quarantined` to match 02 §8's poison-job handling.

**Business entity settled:** the pipeline entity is **`Deal`**, not `Lead` (03 §3.6).
`Lead` survives only as the *first stage* of `Client`. Docs 02 §4.5, 06 §5.7, and 07 §5.7
all specify Deal with a stage FSM and an `Invoice` entity; 03 was the lone dissenter.

Every FSM status column carries a CHECK constraint listing exactly these values, and the
TypeScript union in `packages/core` is the same list — generated from one source.

---

## C5. Event catalog naming

**Doc 02 §7 is canonical.** Grammar: `context.entity.verb_past@version` — lowercase,
dot-separated, past tense, explicit integer version.

Valid context prefixes: `identity, capture, knowledge, execution, cognitive, business,
learning, health, decision, memory, agents, insights, system`.

**Corrections required** (all verified defects):

- 06 §8 registered `capture.created`, `review.answered`, `recommendation.feedback` —
  missing the context segment. Correct: `capture.item.created@1`,
  `learning.review.answered@1`, `insights.recommendation.feedback_given@1`.
- 06 §8 replaced 02's seven per-verb task events with a single `task.transitioned@2`
  carrying `{from, to, cause}`. **Rejected.** Per-verb events
  (`execution.task.created/planned/started/completed/blocked/unblocked/dropped@1`) stay,
  because consumers subscribe to *meaning*, not to state tuples: the enrichment job cares
  about `completed` and must not wake for every `backlog→planned` edit. A generic
  transition event forces every consumer to re-implement the same filter, and 02 §6's
  entire worked example subscribes to `execution.task.completed@1` with a payload
  (`{taskId, projectId, goalIds, completedAt, activeSessionId}`) that a generic event
  cannot carry.
- 05 §1.2/§8 used `agent.node.completed`, `agent.run.finished`,
  `agent.run.waiting_approval`, `agent.approval.granted`, `report.published`,
  `goal.created`, `task.created`, `finance.runway.updated` (also in 01 §3). Correct:
  `agents.run.completed@1`, `agents.approval.requested@1`, `agents.approval.resolved@1`,
  `execution.goal.activated@1`, `execution.task.created@1`, `business.runway.updated@1`.
  Per-node progress is **not** an event — it is an `agent_step` row plus a notification
  (C10); domain events are for cross-context meaning, not intra-run progress, or the
  event store fills with node chatter nobody subscribes to.

**SSE frame types are a separate namespace.** Transport frames pushed to the browser
(`spend.tick`, `agent.step`, `stream.completed`) are *not* domain events and do not follow
this grammar — they are the wire format of C10's notification channels, versioned with the
client, and carry no entry in the event catalog. The rule is: if a consumer can subscribe
to it in `packages/events`, it follows `context.entity.verb_past@version`; if it only ever
travels down an SSE socket to a browser, it does not.

Since `packages/events` is one typed catalog imported by both processes, and 06 §9.3's
startup contract-hash check compares catalogs between builds, exactly one naming scheme
can physically exist.

---

## C6. The score / Insight contract

**Grain.** One row per `(entityId, kind)` — not one blended row per node (03 §3.11).
`kind ∈ {importance, priority, risk, confidence}`.

**Reproducibility is the whole point.** ADR-019 requires every stored score to record the
algorithm/model version *and the input snapshot* that produced it. Doc 03 stored only
`inputsHash` — and a hash reproduces nothing. That single omission also stranded
06 §5.4's `priorityTerms: {term, value, weight, contribution}[]` and 06 §5.13's
`query.why → algorithm.terms[]`, which had no data source at all.

```
insight_score(
  id              TEXT PK,          -- cuid2
  workspace_id    TEXT NOT NULL,
  entity_id       TEXT NOT NULL,
  entity_type     TEXT NOT NULL,
  kind            TEXT NOT NULL,    -- importance | priority | risk | confidence
  floor_value     REAL NOT NULL,    -- deterministic algorithmic result (ADR-019 floor)
  refined_value   REAL,             -- after LLM refinement; NULL when offline
  delta           REAL,             -- refined - floor; |delta| <= 15, schema-enforced
  rationale       TEXT,             -- model's short justification for the delta
  algorithm       TEXT NOT NULL,    -- e.g. 'priority@3'
  input_snapshot  TEXT NOT NULL,    -- JSON: every term and its inputs. NOT NULL, always.
  inputs_hash     TEXT NOT NULL,    -- skip-recompute optimisation ONLY
  model_call_id   TEXT,             -- FK; NULL when floor-only
  computed_at     DATETIME NOT NULL,
  UNIQUE (entity_id, kind)
)
```

**Property test (blocking, in the eval suite):** re-running `algorithm` against
`input_snapshot` must reproduce `floor_value` **bit-for-bit**. A score that cannot be
recomputed from its own record is not explainable, and "every claim explains itself" is
product principle #2.

`inputs_hash` exists solely so enrichment can skip unchanged recomputation. It is never
the provenance record.

---

## C7. LLM budget enforcement

Three incompatible mechanisms were specified: derived `SUM(...)` cached 5 s (04 §2.5),
reservation rows (02 §12), and a `spend_ledger` under the write lock (06 §4).

**Decision: the reservation protocol (02 §12).** Two processes call the LLM. A derived
SUM cached for 5 seconds cannot prevent web and engine from both reading "under cap" and
both spending — 04 §2.5's own words, "accurate enough across two processes without a
lock", concede the race. A budget that is advisory under concurrency is not a budget.

```
1. BEGIN IMMEDIATE
2. SELECT spent_micro_usd FROM model_budget WHERE day = ? AND feature = ?   -- write lock
3. if spent + estimated > cap  ->  reject with BUDGET_EXCEEDED (degrade per C7 fallback)
4. INSERT INTO model_call (..., status='reserved', est_micro_usd = ?)
5. UPDATE model_budget SET spent_micro_usd = spent_micro_usd + ?
6. COMMIT                                    -- lock released BEFORE the network call
7. ... perform the model call ...
8. UPDATE model_call SET status='ok'|'error', cost_micro_usd = <actual>
   and reconcile the estimate delta into model_budget
```

The write lock is held for microseconds around the reservation, never across the network
call. `model_call.status ∈ {reserved, ok, error, timeout, over_budget}` — `reserved` was
missing from 03's enum. Required tables: `model_budget`, `model_call`,
`model_call_payload`, `model_response_cache`. There is no `spend_ledger` (that was 06's
third mechanism; the `model_call` table already *is* the ledger).

Crash recovery: `reserved` rows older than 10 minutes are swept to `timeout` by the
janitor and their reservation refunded — otherwise a crashed process silently burns
budget until midnight.

**Degradation ladder** (uniform across every feature): at 80 % of cap, drop `reasoning`
tier to `standard`; at 100 %, serve the algorithmic floor only (ADR-019) and badge the UI
honestly. Never error a user action because of budget.

---

## C8. Retrieval grain

**Decision: chunk-grain.** Doc 04's entire retrieval pipeline (chunking policy per entity
type, `chunk_fts`, `chunk_embedding`, citation precision) assumes chunks; doc 03 §4.1
indexed whole nodes (`search_doc` + `node_fts`). Node-grain loses the ability to cite
*where* in a 40-page document a claim came from, which product principle #2 requires.

Canonical tables: `chunk(id, node_id, seq, text, token_count, content_hash)`,
`chunk_fts` (contentless FTS5 over `text, node_id, chunk_id`),
`chunk_embedding(chunk_id PK, vec BLOB, model, dims)`. Doc 03's `search_doc`/`node_fts`
and its `embedding(nodeId, chunkIndex, ...)` table are superseded and must be removed.

`node_alias(node_id, alias)` (04 §3.1, required by query expansion) is real and belongs
in the schema — it existed in no other doc.

Ranking rolls chunk scores up to nodes with max-plus-mean: `0.7·max + 0.3·mean` of a
node's matching chunks, so a single strong hit outranks diffuse mediocre coverage without
letting one lucky chunk fully mask an otherwise weak document.

---

## C9. Spaced-repetition grading

**Decision: a 0–3 scale** — `0 again, 1 hard, 2 good, 3 easy` — bound to keys `1 2 3 4`
in the review UI (03 §3.7 and 07 §3.4 agree; 06 §5.5 and 02 §7 event 31 were the
dissenters at 0–5).

This was not cosmetic. Doc 06 imported classic SM-2 unmodified, which treats
`grade ≥ 3` as a pass and `< 3` as a lapse. Under the 0–3 scale a **"good" answer is
grade 2**, so every correct review would have been scored a lapse and reset the card's
interval — silently destroying the user's entire learning schedule.

The scheduler is FSRS-lite over four grades (stability/difficulty state per card), not
SM-2:

```
again (0): stability *= 0.5 ; difficulty += 0.15 ; due = now + 10min   (relearn)
hard  (1): stability *= 1.2 ; difficulty += 0.05
good  (2): stability *= 2.5 ; difficulty unchanged
easy  (3): stability *= 4.0 ; difficulty -= 0.10
due = now + stability days ;  difficulty clamped to [0,1] ; interval jittered ±5%
```

The ±5 % jitter prevents a large import from collapsing into synchronized review
avalanches months later — a real failure mode of naive SRS on bulk-imported decks.

---

## C10. Notifications and realtime

```
notification(
  id            INTEGER PRIMARY KEY AUTOINCREMENT,  -- monotonic: this IS the SSE event id
  workspace_id  TEXT NOT NULL,
  channel       TEXT NOT NULL,   -- ws:<wsId>:feed | agent:<runId> | job:<jobId>
  type          TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  created_at    DATETIME NOT NULL
)
```

Doc 03 §3.11 had a cuid2 id and `kind/title/bodyMd/linkNodeId` columns, with no `channel`
and no `payload_json` — which made both the channel grammar and the `Last-Event-ID`
replay protocol in 02 §11 and 06 §6 unimplementable. It also contradicted 03's own §1.1
rule ("cuid2 is not sortable, so we never order by id") while both consumers tail this
table *by id order*.

**Retention: 7 days or 50 000 rows, whichever binds first.** (02 said 24 h/50 k; 06 said
7 d/50 k; 03 said 90 d after `readAt`.) 24 hours is too short — a laptop closed over a
weekend would return to a broken replay window and silently miss events. 90 days is
pointless for a transport buffer. Notifications are ephemeral transport; durable history
lives in `event_store`.

Replay: client sends `Last-Event-ID: <n>`; server returns rows `WHERE id > n` on the
subscribed channels. If `n` is older than the retention floor the server replies with a
`resync` frame and the client refetches, rather than pretending it delivered a
gap-free stream.

---

## C11. Kernel tables

Doc 02 §3/§13 specifies kernel tables that doc 03 never modelled, stranding several
features that other docs already surface (02 §14 staleness detection, 06 §5.1
`systemInfo.engine.lastHeartbeatAt`, 06 §5.14 `query.engineHealth`, 07 §3.1's
SystemChip). All of these belong in the schema:

| Table | Purpose |
|---|---|
| `secret` | encrypted LLM API key and future secrets (AES-256-GCM, key from OS keychain) |
| `secret_grant` | sealed-KEK handoff from web to engine (02 §13) |
| `engine_heartbeat` | engine pid, boot time, `beat_at`, ephemeral public key |
| `app_meta` | schema version, install id, first-run state |
| `migration_history` | applied migrations (Prisma-managed + raw-SQL companions) |
| `job_run` | one row per job attempt, for the Inspector (02 §8) |
| `agent_step` | one row per Cortex node execution (02 §4.10, 05 §1.2) |
| `approval_request` | pending approval gates (05 §3.2, 06 §5.10, 07 §4) |
| `effect_journal` | intent/committed rows giving act-tools exactly-once semantics (05 §1.4) |

**Encryption at rest — the deferred decision, now made.** Doc 02 §16 assigned this to doc
03 "before schema freeze"; doc 03 never mentioned it, so it silently lapsed. **Decision:
v1 encrypts secrets at the column level (AES-256-GCM, key in the OS keychain) and relies
on OS full-disk encryption for the rest.** Full-database encryption (SQLCipher) is
rejected for v1: it forces a passphrase prompt before *any* background work, which breaks
the engine's ability to run scheduled briefings on a machine that just booted — the core
proactive promise. It also forfeits plaintext-file inspectability, which is a real
debugging asset for a local product. Revisit if NEXUS ever targets shared or managed
devices.

---

## C13. Workspace scoping applies to entities, not to dependent detail rows

Doc 03 §1.2 says "`workspaceId` on every domain table". Taken literally that includes join
and detail tables, and the parallel transcription of schema part 2 flagged the ambiguity
from four different contexts at once (`TaskDependency`, `DecisionOption`,
`DecisionOutcome`, `LearningPathStep`, `MemoryProvenance`).

**Decision: `workspaceId` is required on every table that is independently queryable, and
omitted from dependent detail rows** — rows that exist only in relation to a parent, are
always reached through it, and are cascade-deleted with it.

The rule is not aesthetic. A scoping column earns its place by appearing as the leading
column of a hot index; on a detail row reached exclusively via its parent's id, it is
never that, so it is pure denormalisation that can silently disagree with the parent.
Where a detail table *does* get queried directly (`LearningPathStep` in the path editor),
it carries the column and the transcription added it.

Repository rule that makes this safe: a detail row may only be loaded through a parent
whose scope has already been checked. `packages/db` enforces it by not exposing
detail-row finders that take a bare id.

## C14. `MetricPoint.value` is a float, and money never lives there

`MetricSeries`/`MetricPoint` is a generic derived time series that must hold percentages,
counts, months of runway, and currency amounts in one column, so `value` is `REAL`. That
is in tension with C2's "no float for money anywhere", and the transcription was right to
flag it rather than silently pick a side.

**Decision: `MetricPoint` is a derived, display-and-trend surface — never a source of
truth for money.** Every currency figure originates in `Entry`, `Invoice`, or `Deal` as
integer minor units; a revenue series is a *rollup* of those, computed by a job, and
rounding in the third decimal of a chart is harmless. Cash-flow, runway, and any figure a
user could act on read from the integer tables, never from `MetricPoint`.

Guard: `MetricSeries.unit` uses `minor` (not `cents`) for currency series, so any code
path that reads a money value out of `MetricPoint` is visibly reading a derived number and
must state its currency from the parent series.

## Conformance checklist

Applied to docs 01–07 in the fix pass that follows this document, and to every future
edit:

- [ ] No `ulid()` / `uuid()` validators — `id()` from `packages/core` only (C1)
- [ ] No cents or floats for LLM cost — micro-USD integers (C2)
- [ ] Only the nine canonical edge kinds; `sourceId`/`targetId`/`kind` columns (C3)
- [ ] FSM status columns match C4 exactly, including `Task.blocked` and Deal-not-Lead
- [ ] Event names are `context.entity.verb_past@version`; per-verb task events (C5)
- [ ] Scores are per-`(entityId, kind)` with `input_snapshot` NOT NULL (C6)
- [ ] Budget uses the reservation protocol; `reserved` in the status enum (C7)
- [ ] Retrieval is chunk-grain; no `search_doc`/`node_fts`/node-level `embedding` (C8)
- [ ] SRS grades are 0–3 with the FSRS-lite scheduler (C9)
- [ ] `notification.id` is INTEGER AUTOINCREMENT with `channel` + `payload_json` (C10)
- [ ] All eleven kernel tables exist in the schema (C11)
- [ ] Mixed ORM/raw writes go through `withTransaction` / `prisma.$transaction`, never `sqlite.transaction()` (C12)

**Open, deliberately.** One decision remains genuinely undecided and is assigned to the
roadmap rather than guessed at here: the local embedding model's dimensionality, which
changes storage sizing (M2 benchmark), scheduled in `08-roadmap.md` with the evidence
needed to settle it.

The Prisma driver-adapter question is now **settled** by
[Spike M0-2](spikes/M0-prisma-better-sqlite3.md), which adds one binding rule:

## C12. Transactions are Prisma-driven

Prisma's SQLite adapter creates and owns its own connection; it cannot be handed an
existing `better-sqlite3` instance. The runtime therefore holds two connections to one
file. Any write that must be atomic across both layers — every domain write plus its
outbox event (ADR-006) — goes through `prisma.$transaction`, with raw statements issued
via `tx.$executeRaw` / `tx.$queryRaw` so they execute inside that transaction.

`sqlite.transaction()` is **synchronous** and cannot await a Prisma call: using it for
mixed work commits before the promise settles and loses atomicity with no error. It is
permitted only for pure-raw work touching no Prisma model (index rebuilds, FTS
re-population, vector cache warms).

`packages/db` exports `withTransaction(fn)` as the only supported write path — making the
correct route the easy one is cheaper than remembering this rule forever.

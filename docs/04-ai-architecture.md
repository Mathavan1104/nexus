# NEXUS — Phase 4: AI Architecture

> Document 04 of the design series. Consistent with `BRIEF.md` and binding ADR-000..ADR-019.
> This document makes ADR-019 real: every intelligent surface has a deterministic,
> explainable **algorithmic floor** that works with the network unplugged, and an **LLM
> ceiling** that refines, narrates, and synthesizes on top — never instead. The only
> socket out of the machine is the ModelGateway (ADR-009). Everything else below is
> first-party code over one SQLite file.

## Table of contents

1. [Where AI lives in the system](#1-where-ai-lives-in-the-system)
2. [ModelGateway](#2-modelgateway)
3. [Retrieval pipeline](#3-retrieval-pipeline)
4. [Enrichment pipeline](#4-enrichment-pipeline)
5. [Scoring engines — the algorithmic floor](#5-scoring-engines--the-algorithmic-floor)
6. [Cognitive model estimation](#6-cognitive-model-estimation)
7. [Decision intelligence math](#7-decision-intelligence-math)
8. [Prediction and forecasting](#8-prediction-and-forecasting)
9. [Briefing generation — Morning Briefing worked example](#9-briefing-generation--morning-briefing-worked-example)
10. [Prompt management and the eval harness](#10-prompt-management-and-the-eval-harness)
11. [Trace store and provenance](#11-trace-store-and-provenance)
12. [Open questions](#12-open-questions)

---

## 1. Where AI lives in the system

All AI code lives in `packages/ai`, consumed by both processes:

- **`apps/engine`** runs everything asynchronous: enrichment jobs, score recomputation,
  memory jobs, briefing generation, agent runs (Cortex, ADR-010 — specified in doc 05),
  forecast refreshes. Long AI work never touches the request path (ADR-002).
- **`apps/web`** calls the gateway only for interactive streams (chat, on-demand agent
  kickoff) and calls the retrieval pipeline synchronously for search and context panels —
  retrieval is pure local computation and runs in single-digit milliseconds.

Module layout inside `packages/ai`:

```
packages/ai/src/
├── gateway/        # ModelGateway, provider adapters, cache, budgets, circuit breaker
├── prompts/        # versioned prompt files + PromptRegistry (section 10)
├── retrieval/      # lexical, embeddings, fusion, activation, rerank, retrieve()
├── enrichment/     # the entity enrichment pipeline stages (section 4)
├── scoring/        # importance/priority/risk/confidence engines + provenance writer
├── cognitive/      # dimension estimators, EWMA/Bayes update kernels
├── decisions/      # EV, opportunity cost, calibration
├── forecasting/    # slippage, goal ETA Monte Carlo, metric forecasts
├── briefings/      # selectors, assemblers, narration, fallback renderers
├── memory/         # four-layer memory jobs (ADR-012; detailed in doc 05)
└── evals/          # golden sets, scorers, baseline files, runner
```

A hard internal rule, lint-enforced: **only `gateway/` imports an HTTP client.** Every
other directory is deterministic local computation plus calls into the gateway interface.

---

## 2. ModelGateway

The single choke point for network access (ADR-009). One instance per process; the two
instances coordinate spend through the database, not through each other.

### 2.1 Interface

```typescript
// packages/ai/src/gateway/types.ts
export type TaskTier = 'reasoning' | 'standard' | 'fast';

export type FeatureId =
  | 'chat.converse' | 'agent.step' | 'briefing.morning.narrate' | 'briefing.review.narrate'
  | 'decision.redteam' | 'enrich.summary' | 'enrich.score.refine' | 'enrich.extract.concepts'
  | 'learning.flashcard.generate' | 'learning.quiz.judge' | 'memory.day.summarize'
  | 'memory.fact.extract' | 'retrieval.rerank' | 'capture.classify' | 'eval.judge';

export interface GatewayRequest<TOut = string> {
  feature: FeatureId;
  tier: TaskTier;                       // may be downgraded by budget policy (2.5)
  prompt: RenderedPrompt;               // { promptId, version, system, messages, params }
  output?: {                            // present => structured output enforced
    schema: z.ZodType<TOut>;
    maxRepairAttempts?: number;         // default 1 (fast/standard), 2 (reasoning)
  };
  cache?: { mode: 'read-write' | 'bypass'; ttlSeconds?: number };  // default read-write
  correlationId: string;                // threads web → job → agent → model call
  abort?: AbortSignal;
}

export type GatewayFailure =
  | { kind: 'OFFLINE' } | { kind: 'BUDGET_EXHAUSTED'; budget: string }
  | { kind: 'CIRCUIT_OPEN'; retryAfterMs: number }
  | { kind: 'SCHEMA_MISMATCH'; attempts: number; lastErrors: z.ZodIssue[] }
  | { kind: 'PROVIDER_ERROR'; status?: number; message: string };

export interface GatewayResult<TOut> {
  ok: true; value: TOut; raw: string;
  meta: { modelCallId: string; provider: string; model: string; cached: boolean;
          tokensIn: number; tokensOut: number; costMicroUsd: number; latencyMs: number };
}

export interface ModelGateway {
  complete<TOut>(req: GatewayRequest<TOut>):
    Promise<GatewayResult<TOut> | { ok: false; error: GatewayFailure }>;
  stream(req: GatewayRequest<string>): AsyncIterable<
    | { type: 'delta'; text: string }
    | { type: 'done'; meta: GatewayResult<string>['meta'] }
    | { type: 'error'; error: GatewayFailure }>;
  health(): { online: boolean; circuit: 'closed' | 'open' | 'half-open';
              spendTodayUsdMicros: number; budgetRemainingUsdMicros: number };
}
```

Failures are values, not exceptions: every caller must handle `{ ok: false }`, which is
what forces every feature to have a designed degradation path (principle 9).

### 2.2 Provider adapters

```typescript
export interface ProviderAdapter {
  id: 'anthropic' | 'openai-compatible';
  modelFor(tier: TaskTier): string;                 // from config, per endpoint
  complete(p: AdapterCall): Promise<AdapterResult>; // non-streaming
  stream(p: AdapterCall): AsyncIterable<AdapterStreamEvent>;
  supportsNativeStructuredOutput: boolean;
}
```

- **Anthropic adapter (primary).** Messages API. Structured output uses forced tool-use:
  the Zod schema is converted to a JSON Schema tool definition and `tool_choice` pins it —
  the model cannot reply in prose. Streaming uses SSE deltas passed through unmodified.
- **OpenAI-compatible adapter.** Targets any base URL speaking the `/v1/chat/completions`
  shape — which is how local model servers (llama.cpp server, Ollama, LM Studio, vLLM)
  are configured, making NEXUS fully offline-capable with zero code changes. Structured
  output uses `response_format: json_schema` when the server advertises it; otherwise the
  prompt appends the schema with a "JSON only" instruction and the gateway extracts the
  first balanced JSON block before Zod parsing.

Config (`data/config/ai.json`, Zod-validated) maps each tier to `{ providerId, baseUrl?,
model }`. Tiers can point at different providers — a common setup is Anthropic for
`reasoning`/`standard` and a local server for `fast`, which makes the high-volume cheap
calls free and private.

**Trade-off.** The adapter abstraction forfeits same-day provider features (server-side
tools, provider-managed caching). We accept that: provider independence and the local-model
path are existential for a 10-year local-first product; provider features are conveniences.

### 2.3 Structured output enforcement

Every non-chat call carries a Zod schema. Enforcement loop:

1. Call with native structured mode if the adapter supports it.
2. `schema.safeParse(candidate)`. Success → return typed value.
3. Failure → one **repair attempt**: re-send with the validation issues appended
   ("Your previous output failed validation: <issues>. Return only JSON matching the
   schema.") at temperature 0. Reasoning-tier calls get a second repair attempt because
   their outputs are longest and most expensive to discard.
4. Still failing → `SCHEMA_MISMATCH`, logged with the raw output in the trace store.
   The caller falls back to its algorithmic floor. No unvalidated model output ever
   reaches the domain layer (ADR-003).

### 2.4 Response cache

Table `model_response_cache(cacheKey TEXT PK, featureId, promptId, promptVersion,
outputJson, tokensIn, tokensOut, createdAt, expiresAt NULL)`.

```
cacheKey = sha256(promptId + '@' + promptVersion + ':' + modelId + ':' +
                  canonicalJson(promptInputs))
```

`canonicalJson` sorts keys recursively so semantically identical inputs hash identically.
Because the prompt version is in the key, shipping a new prompt version invalidates its
cache automatically — no manual flush step to forget. Content-addressed features
(`enrich.summary` keyed on the entity's content hash) use `expiresAt = NULL` (immortal:
same text, same summary); time-sensitive features set TTLs (routing table, 2.6). A
nightly job prunes expired rows and caps the table at 50 MB by LRU.

### 2.5 Cost accounting, budgets, circuit breaker

**Cost accounting.** Every call writes a `model_call` row (section 11) with `tokensIn`,
`tokensOut`, and `costMicroUsd` computed from a per-model price table in config (prices
change; code should not). Local-server models have price 0 — the meter still counts
tokens, so the Inspector shows load even when cost is free.

**Budgets: the reservation protocol** (CONTRACTS C7). An earlier draft derived spend with
`SELECT SUM(costMicroUsd) … WHERE day = ? AND feature = ?`, cached in-process for 5
seconds — "accurate enough across two processes without a lock". It is not: `web` and
`engine` can both read *under cap* inside the same 5-second window and both spend, and a
budget that is advisory under concurrency is not a budget. The authoritative counter is
the `model_budget` table, incremented under `BEGIN IMMEDIATE` **before** the network call:

```
1. BEGIN IMMEDIATE                                   -- write lock, held for microseconds
2. SELECT spentMicroUsd FROM model_budget WHERE day = ? AND feature = ?
3. if spent + estimate > cap  ->  degrade per the ladder below (never hard-error a user action)
4. INSERT INTO model_call (..., status='reserved', estMicroUsd = ?)
5. UPDATE model_budget SET spentMicroUsd = spentMicroUsd + estimate
6. COMMIT                                            -- lock released BEFORE the network call
7. ... perform the model call ...
8. UPDATE model_call SET status='ok'|'error', costMicroUsd = <actual>;
   reconcile (actual − estimate) into model_budget
```

The lock is never held across the network. A crashed process leaves a `reserved` row,
which the janitor sweeps to `timeout` after 10 minutes and refunds — otherwise one crash
silently burns the day's budget until midnight. Defaults (user-editable in settings,
visible as a meter in the Inspector):

- Daily total cap: **$3.00**, partitioned: interactive (chat + agents) 60%, background
  enrichment 30%, briefings/reviews 10%. Per-feature caps can further restrict.
- At **80%** of a partition: `standard` requests downgrade to `fast` where the feature's
  routing row allows it; non-urgent enrichment defers to the nightly batch window.
- At **100%**: gateway returns `BUDGET_EXHAUSTED`; features run floor-only; deferred jobs
  carry `runAt = next 00:30 local` so the day boundary releases them.

**Circuit breaker.** Per provider endpoint, in-process state machine: `closed → open`
after 5 failures in a rolling 60 s or 3 consecutive timeouts; `open` for 30 s doubling to
a 10-minute max; `half-open` admits one probe. HTTP 429 additionally honors `retry-after`.
While open, the gateway reports `online: false` and callers behave exactly as offline —
one degradation path, not two.

### 2.6 Routing table and offline behavior per feature

| FeatureId | Tier | Downgradable | Cache TTL | Offline / over-budget behavior |
|---|---|---|---|---|
| `chat.converse` | reasoning | no | bypass | Chat input stays open; NEXUS answers with retrieval results only ("found, not synthesized" banner) |
| `agent.step` | reasoning | no | bypass | Cortex run checkpoints and pauses; resumes when circuit closes (doc 05) |
| `briefing.morning.narrate` | standard, escalates to reasoning (9.5) | yes → fast never (prose quality floor) | 24 h | Deterministic template renderer over the same selected items; briefing marked "algorithmic mode" |
| `briefing.review.narrate` | standard | no | 24 h | Same template fallback |
| `decision.redteam` | reasoning | no | 7 d | Button shows "queued — offline"; job runs on reconnect |
| `enrich.summary` | standard | yes | ∞ (content-hash key) | Extractive fallback: first 2 sentences + metadata line; re-queued for refinement |
| `enrich.score.refine` | standard | yes | ∞ (input-snapshot key) | Skipped; floor score stands (this is the designed normal, not an error) |
| `enrich.extract.concepts` | standard | no | ∞ | Queued; notes remain searchable via FTS meanwhile |
| `learning.flashcard.generate` | standard | no | ∞ | Queued; user can author cards manually |
| `learning.quiz.judge` | standard | no | bypass | Quiz modes hidden offline; flashcard self-grading unaffected |
| `memory.day.summarize` | standard | yes | ∞ | Queued (episodic summaries tolerate days of lag) |
| `memory.fact.extract` | standard | yes | ∞ | Queued |
| `retrieval.rerank` | fast | — | 1 h | Stage skipped; fusion order returned |
| `capture.classify` | fast | — | ∞ | Rule-based classifier: keyword rules + nearest-neighbor over existing typed nodes (FTS similarity); marked lower-confidence |
| `eval.judge` | standard | no | bypass | Evals requiring the judge are skipped and reported as "not run" |

---

## 3. Retrieval pipeline

Per ADR-011: five stages, all first-party, all local. The composed entry point is
`retrieve()` (3.6); every feature — search UI, agent context, chat grounding, briefing
assembly, memory recall — calls the same function with different budgets.

### 3.1 Stage 1 — Lexical: FTS5 BM25 with query expansion

One contentless FTS5 virtual table indexes every chunk (3.2 defines chunks):

```sql
CREATE VIRTUAL TABLE chunk_fts USING fts5(
  text, node_id UNINDEXED, chunk_id UNINDEXED,
  tokenize = 'porter unicode61 remove_diacritics 2', content = ''
);
-- query
SELECT chunk_id, node_id, bm25(chunk_fts, 1.2, 0.75) AS score
FROM chunk_fts WHERE chunk_fts MATCH :expandedQuery
ORDER BY score LIMIT :n;   -- bm25() returns lower-is-better; we negate downstream
```

**Query expansion is algorithmic, not an LLM call** (it must work offline and in <1 ms):

1. Tokenize; preserve user-quoted phrases as FTS phrase queries.
2. Porter stemming happens at index time via the tokenizer — no synonym expansion needed
   for morphology.
3. **Alias injection:** the `node_alias(node_id, alias)` table stores names, nicknames,
   and abbreviations for entity nodes ("Meridian Corp" ← "meridian"). Query terms matching
   an alias OR-append the node's other aliases, so "meridian pricing" also matches chunks
   that say "Meridian Corporation".
4. Multi-term queries are issued twice — once as `AND` and once as `OR` with the `AND`
   results rank-boosted — so recall survives a missing term without drowning precision.

### 3.2 Stage 2 — Semantic: local ONNX embeddings (optional module)

**Model.** `bge-small-en-v1.5`, 384 dimensions, int8-quantized ONNX (~34 MB), run
in-process via `onnxruntime-node`. Downloaded once during setup from a pinned URL with a
SHA-256 check, stored under `data/models/` — after that, never touches the network
(allowed by ADR-011: setup-time asset, not a runtime API). Rationale: best
retrieval-quality-per-millisecond in its size class on English text; 384 dims keeps the
vector arena small; embedding a chunk takes ~10–25 ms on CPU, fine for background jobs.
(Multilingual users: see Open questions.)

**Chunking policy per entity type** (chunks stored in `chunk(id, node_id, seq, text,
tokenCount, contentHash)`; embeddings in `chunk_embedding(chunk_id PK, vec BLOB, model,
dims)`):

| Entity type | Chunking rule |
|---|---|
| `note`, `document`, imported article | Heading-aware split, target 400 tokens, 60-token overlap, hard max 512 (model context) |
| `task`, `goal`, `project`, `milestone` | Single chunk: title + description + latest status note |
| `idea` (QuickCapture) | Single chunk, as captured |
| `concept` + its flashcards | One chunk: definition + user's own phrasing from notes |
| `person`, `company`, `client` | One profile chunk + one chunk per logged interaction summary |
| `decision` | One chunk per option (title + reasoning) + one for the recorded outcome |
| Episodic day summary (ADR-012) | One chunk per day |

Titles are prepended to every chunk ("Meridian proposal — <body>") because chunk text
without its parent context embeds poorly.

**Search: brute-force cosine, and why it is fast enough.** Vectors are L2-normalized at
write time, so cosine = dot product. Each process keeps an in-memory arena — one
`Float32Array` of `N × 384` plus a parallel `Int32Array` of chunk ids — loaded once and
patched incrementally on `chunk.embedded` events. The arithmetic at the ADR-011 ceiling
of **100 k chunks**:

- Memory: 100 000 × 384 × 4 B = **153.6 MB** (typical corpora are 10–30 k chunks →
  15–45 MB; the arena is capped and evicts coldest-node chunks past 120 k).
- Compute per query: 100 000 dot products × 384 mul-adds = **76.8 MFLOPs**. A plain
  unrolled JS loop over `Float32Array` sustains 1.5–2.5 GFLOP/s on any 2020+ laptop core
  → **30–50 ms worst case**, and **< 10 ms** at typical corpus size. Top-k selection uses
  a bounded min-heap (k = 64), negligible next to the dot products.
- If profiling ever shows this hot, the escape hatch inside the same interface is an int8
  arena (38 MB, ~4× faster scan) with fp32 rescoring of the top 256 — no vector DB, per
  ADR-011.

If the model was never downloaded, this stage returns an empty list and the pipeline runs
on stages 1 + 4 (graceful degradation is a first-class configuration, not an error).

### 3.3 Stage 3 — Fusion: reciprocal rank fusion

Lexical and semantic lists merge by RRF, which needs no score normalization across
incomparable scales (BM25 vs cosine):

```
rrf(d) = Σ_over_lists 1 / (k + rank_list(d))        with k = 60
```

`k = 60` is the standard robust choice: small enough that top ranks dominate, large
enough that a document ranked 5th and 8th beats one ranked 1st in a single list only.
Weights are equal by default; `retrieve()` callers may weight lexical higher for
known-item queries (command palette search) via the budget object.

### 3.4 Stage 4 — Graph expansion: spreading activation

Similarity finds what *resembles* the query; activation finds what is *connected* to it —
the pricing note linked to the client the query matched. Top fused results become seeds
with initial activation = their min-max-normalized RRF score. Propagation:

```
a(v) = Σ_incoming  a(u) · w(kind(u,v)) · d^hop         d = 0.5, maxHop = 2
keep v where a(v) ≥ θ = 0.05
```

Per-kind weights (`edge_kind_weight` table, versioned like any algorithm constant). The
nine kinds are fixed by CONTRACTS C3; `blocked_by` is the inverse of `blocks` and is never
stored, `belongs_to` is spelled `part_of`, and `relates_to` is spelled `references`:

| Edge kind | Weight | Rationale |
|---|---|---|
| `part_of` (task→project→goal) | 0.90 | Hierarchy context — the spine of execution |
| `blocks` (and its inverse) | 0.90 | Dependency context is almost always relevant |
| `derived_from` | 0.80 | Provenance lineage carries meaning |
| `references` | 0.75 | Explicit user links |
| `about` | 0.70 | Topic linkage |
| `supports` | 0.60 | Evidence chains |
| `contradicts` | 0.60 | Conflicts are high-value context |
| `mentions` | 0.55 | Extracted, weaker than an authored link |
| `similar_to` (machine-computed, unconfirmed) | 0.40 | Useful but unvetted — half trust. Excluded from provenance chains: a computed similarity is not evidence, and citing it would make an explanation circular |

The recursive SQL (edges traversed in both directions via the `edge_bidir` view that
unions `(src,dst)` and `(dst,src)`):

```sql
WITH RECURSIVE act(node_id, a, hop) AS (
  SELECT node_id, seed_score, 0 FROM temp.retrieval_seeds
  UNION ALL
  SELECT e.targetId, act.a * w.factor * 0.5, act.hop + 1
  FROM act
  JOIN edge_bidir e        ON e.sourceId = act.node_id
  JOIN edge_kind_weight w  ON w.kind = e.kind
  WHERE act.hop < 2 AND act.a * w.factor * 0.5 >= 0.05
)
SELECT node_id, SUM(a) AS activation
FROM act GROUP BY node_id
HAVING SUM(a) >= 0.05
ORDER BY activation DESC LIMIT 40;
```

Activation results merge into the candidate set with `final = rrf_norm + 0.5 ·
activation` (activated-only nodes enter with their activation alone). Two hops with
θ = 0.05 keeps the frontier small (a hub node at weight 0.6 needs seed activation ≥ 0.17
to propagate), so the CTE touches hundreds of rows, not the whole graph — microseconds
in-process.

### 3.5 Stage 5 — Optional fast-tier LLM rerank

A listwise rerank: the query plus the top 30 candidates (80-token snippets each,
≈ 2 600 input tokens on the `fast` tier) → an ordered list of the best 12 with one-line
relevance notes. **When it is worth the tokens:** only when the results feed a
`reasoning`-tier consumer — agent context assembly, briefing item context, decision
analysis, chat grounding. Spending ~2.6 k cheap tokens to avoid stuffing a frontier-model
context with mis-ranked passages pays for itself immediately; for the interactive search
UI it is never used (latency budget 50 ms, and the user can see the list and judge).
Offline or over budget: stage skipped, fusion order stands — visible in the retrieval
trace as `rerank: skipped`.

### 3.6 The composed contract

```typescript
export interface RetrievalBudget {
  k: number;                       // results wanted (default 12)
  maxCandidates: number;           // per-stage candidate cap (default 64)
  useEmbeddings: boolean;          // default true when module installed
  graphHops: 0 | 1 | 2;            // default 2
  useRerank: boolean;              // default false; true for reasoning-tier consumers
  lexicalWeight: number;           // default 1.0; palette search uses 2.0
  timeBudgetMs: number;            // default 80; stages that would exceed it are skipped
}

export interface RetrievedItem {
  nodeId: string; chunkId?: string; snippet: string;
  scores: { bm25Rank?: number; cosineRank?: number; rrf: number;
            activation: number; rerank?: number; final: number };
  hopsFromSeed: number;
}

export interface RetrievalResult {
  items: RetrievedItem[];
  trace: RetrievalTrace;           // per-stage inputs/outputs; persisted for surfaced results (§11)
}

export function retrieve(ctx: { workspaceId: string; contextNodeId?: string },
                         query: string, budget: RetrievalBudget): Promise<RetrievalResult>;
```

`contextNodeId` biases the pipeline: the context node's neighbors get a flat +0.1
activation prior, which is how the task view's context panel pulls in *this task's*
client history rather than globally similar text.

---

## 4. Enrichment pipeline

What happens when any entity is created or updated. Per ADR-006, capture is dumb and
synchronous; the event dispatcher turns `entity.created` / `entity.updated` events into
an `enrich.entity` job with idempotency key `entityId + contentHash` — repeated edits
within the 10-minute debounce window coalesce into one run.

Stages, in order, each recorded in the job run:

| # | Stage | Mechanism | Tier | Offline fallback |
|---|---|---|---|---|
| 1 | **Normalize & chunk** | Pure code: markdown parse, chunking per 3.2, contentHash | — | n/a (always runs) |
| 2 | **Embed** | Local ONNX per chunk; write `chunk_embedding`; emit `chunk.embedded` | — (local model) | Skipped if module absent; FTS still indexes |
| 3 | **Link — exact mentions** | FTS5 match of all `node_alias` values against the new text → proposed `references` edges (machine-suggested flag) | — | Always runs |
| 4 | **Link — similarity candidates** | Cosine ≥ 0.82 against arena → proposed `similar_to` edges, max 5, deduped against existing edges | — | Skipped without embeddings |
| 5 | **Algorithmic scores** | Importance/priority/risk/confidence floors (section 5) + Insight row write with provenance | — | Always runs — this is the floor |
| 6 | **Summary** | `enrich.summary`: ≤ 60-word abstractive summary, content-hash cached | standard | Extractive: first 2 sentences + "(auto-extract)" marker; refinement re-queued |
| 7 | **LLM refinement** | `enrich.score.refine`: model reviews floor scores + context, returns bounded deltas and suggested actions (5.5) | standard | Skipped entirely; floor stands, `refined = false` |
| 8 | **Finalize** | Persist Insight contract, emit `entity.enriched` (drives UI badge + downstream jobs) | — | Always runs |

Contract from the vision doc, honored here: **no orphan nodes** — stages 3–4 guarantee at
least candidate edges within one enrichment cycle, or the node is flagged to the
Knowledge Curator agent's weekly sweep. Stages 6–7 batch during the nightly window when
the 80% budget threshold has tripped (2.5).

---

## 5. Scoring engines — the algorithmic floor

All scores live on the uniform Insight contract (ADR-019). Formulas below are
`algorithmVersion`-stamped constants in `packages/ai/src/scoring/constants.ts`; changing
any constant bumps the version, and every stored score records which version produced it.

### 5.1 Importance (0–100) — any node

```
C  = log(1 + degW) / log(1 + degMax)          weighted degree centrality
       degW: confirmed edges ×1.0, machine-suggested ×0.3; degMax = workspace max
R  = exp(−Δdays / 30)                          recency of last meaningful event (τ=30d)
G  = max over active goals of 0.6^hops         goal linkage; shortest path ≤3 hops, else 0

importance_floor = 100 · (0.35·C + 0.25·R + 0.40·G)
```

Goal linkage carries the largest weight deliberately: in a system whose question is
"what should I do next", proximity to a stated goal is the strongest prior we have. A
well-connected but goal-orphaned note caps around 60 — visible, not urgent.

### 5.2 Priority (0–100) — actionable entities (tasks, milestones)

The mandated shape: **deadline pressure × impact × effort curve**, multiplicative so a
zero-impact task cannot ride a deadline to the top, with floors so no term annihilates:

```
D (deadline pressure) = clamp( 2^(−daysLeft / 3), 0.15, 1.25 )
    daysLeft 9 → 0.125→floor 0.15; 3 → 0.5; 0 → 1.0; overdue grows past 1, capped 1.25
    no deadline → 0.15 baseline (deadlines dominate, absence doesn't zero)

I (impact) = clamp( 0.5·G + 0.3·B + 0.2·EVn, 0.10, 1.0 )
    G   = goal linkage as in 5.1
    B   = 1 − exp(−nBlocked / 3)         nBlocked = downstream tasks this blocks
    EVn = ev / (ev + evP50)              expected value vs. workspace 90-day median

E (effort curve) = ( (hRef + 1) / (hRef + hEst) )^0.3,  hRef = 4
    1h task → ×1.13; 4h → ×0.93; 40h → ×0.55
    A gentle bias toward tractable wins — quick high-impact work outranks a monolith of
    equal impact, but a 40h critical-path task still cannot be buried (exponent 0.3).

priority_floor = 100 · min(1, D · I · E)
```

**Worked example** (Maya's Meridian proposal): deadline in 2 days → D = 2^(−2/3) = 0.63;
1 hop to `Q3 Revenue` → G = 0.6, blocks 2 tasks → B = 0.49, EV far above median →
EVn = 0.85 ⇒ I = 0.5·0.6 + 0.3·0.49 + 0.2·0.85 = 0.617; estimate 3 h → E = 0.96.
Floor = 100 · 0.63 · 0.617 · 0.96 = **37 → after refinement (+15 cap) the briefing's
"94" cannot come from mood — it comes from D rising as Thursday approaches (D→1.0 gives
floor 59) plus the model's bounded, argued adjustment. Every term renders in the
Inspector.**

### 5.3 Risk (0–100) — tasks, projects, goals, clients

```
risk_floor = 100 · (0.40·Pslip + 0.30·crit + 0.20·stale + 0.10·vol)

Pslip = slippage probability from the §8.1 model (tasks/projects)
crit  = 1 − exp(−nDownstream / 4)     dependency criticality: how much falls if this falls
stale = min(1, idleDays / (2 · medianGapDays))   silence vs. this entity's own cadence
vol   = normalized count of state reversals + reschedules in 28 days
```

For client/relationship nodes `Pslip` is replaced by the staleness of contact cadence
(the "Northgate — 12 days quiet vs. 14-day average cadence" flag in the vision doc is
exactly `stale` crossing 0.43 with rising trend).

### 5.4 Confidence (0–1) — attached to every score and memory

```
conf = (n / (n + 5)) · exp(−ΔdaysSinceEvidence / 60)
```

`n` = count of distinct supporting observations (events, confirmations, reviews); the
pseudo-count 5 keeps early confidence honest (3 observations → 0.375, never "0.95 from
one data point"); the 60-day freshness decay means unrefreshed beliefs fade visibly.
Displayed everywhere per principle 10, with the phrase-form ("confidence 0.4 — little
data yet") rendered from banded thresholds.

### 5.5 LLM refinement within bounded deltas

`enrich.score.refine` (standard tier) receives: the floor scores with their term
breakdowns, the entity, retrieval context (budget: k=8, rerank on), and relevant semantic
memories. It returns, Zod-enforced:

```typescript
const RefinementOut = z.object({
  adjustments: z.array(z.object({
    score: z.enum(['importance', 'priority', 'risk']),
    delta: z.number().min(-15).max(15),          // hard bound in the schema itself
    rationale: z.string().max(280),
  })),
  confidenceDelta: z.number().min(-0.15).max(0.15),
  suggestedActions: z.array(z.object({ title: z.string(), why: z.string().max(200) })).max(3),
});
```

`final = clamp(floor + delta, 0, 100)`. The ±15 bound is a product decision, not a
technicality: the model can say "this looks more urgent than the math shows, here's why"
but can never invert the ranking wholesale — so the system's ordering stays explainable
and the model's contribution stays auditable. Deltas arriving out of range fail Zod and
are dropped (never clamped silently — a model pushing bounds is signal, logged).

### 5.6 Score provenance storage (ADR-019)

```sql
CREATE TABLE insight_score (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- importance|priority|risk|confidence
  floor_value REAL NOT NULL, refined_value REAL, delta REAL,
  algorithm_version TEXT NOT NULL,    -- 'priority@3'
  input_snapshot TEXT NOT NULL,       -- JSON: every term and its inputs (D, I, E, G, B…)
  model_call_id TEXT,                 -- NULL when floor-only
  rationale TEXT, computed_at INTEGER NOT NULL,
  UNIQUE(entity_id, kind, computed_at)
);
```

`input_snapshot` makes every score reproducible: re-running `priority@3` on the snapshot
must yield `floor_value` bit-for-bit — asserted by a property test in the eval harness.
Current score = latest row; history = the table itself (score trends in the UI read it
directly).

---

## 6. Cognitive model estimation

The Cognitive OS estimates ~18 dimensions from **three honest sources only**: NEXUS's own
telemetry (sessions, task events, review answers, capture patterns), explicit
self-reports (Evening Review), and habit logs. Estimates are stored in
`cognitive_estimate(dimension, mean, variance, n_eff, updated_at, basis)` with full
observation provenance.

### 6.1 Update mathematics

**Time-aware EWMA** (observations arrive irregularly):

```
αeff = 1 − exp(−Δt / τdim)                    τdim per dimension, below
x̂ ← αeff · obs + (1 − αeff) · x̂
s² ← αeff · (obs − x̂)² + (1 − αeff) · s²      exponentially weighted variance
neff ≈ (2 − αeff) / αeff
CI95 = x̂ ± 1.96 · √(s² / neff)
```

**Decay toward prior** when a dimension receives no observations:

```
x̂ ← μ0 + (x̂ − μ0) · exp(−ΔdaysIdle / 14)      and s² grows by the same factor's inverse
```

so a stale estimate honestly drifts back to "average, uncertain" instead of freezing at
its last confident value.

**Beta-Bernoulli** for rate-like dimensions (adherence, completion): posterior
`Beta(1 + Σs·λ, 1 + Σf·λ)` with per-day downweight λ = 0.98^age — old successes fade.

### 6.2 The dimension table

| Dimension | Observable local signals | Update | τ |
|---|---|---|---|
| Mental energy | Evening self-report (1–5); session-length trend | EWMA | 3 d |
| Focus | Task-switch rate + completion ratio within focus sessions | EWMA | 5 d |
| Deep-work capacity | Session duration × completion quality (the vision doc's flagship index) | EWMA | 7 d |
| Attention (sustained) | Interruption count per session hour; review answer latency variance | EWMA | 7 d |
| Executive function | Composite: planned-vs-done ratio, review completion, capture→triage latency | Weekly composite of three EWMAs | 14 d |
| Decision fatigue | Count of decisions + approvals today, weighted by local hour; deferral rate | Daily accumulator, resets at sleep log | 1 d |
| Stress | Self-report only | EWMA, labeled **self-reported** | 3 d |
| Motivation | Task initiation latency (planned start vs. actual); streak adherence | EWMA + Beta | 7 d |
| Working memory | Same-day flashcard performance as a **weak proxy** | EWMA, CI floor widened ×2 | 14 d |
| Long-term memory | SM-2 review outcomes on mature cards (interval > 21 d) | Direct from review model | — |
| Knowledge retention | Corpus-wide mean predicted recall `e^(−t/S)` across concepts | Recomputed nightly | — |
| Learning speed | Median reviews-to-stability (S > 30 d) per new concept, rolling 90 d | Rolling median | — |
| Creativity | Idea-capture rate + mean embedding novelty (distance of new ideas to corpus) | EWMA, labeled **experimental** | 14 d |
| Confidence | Decision-journal self-estimates × calibration curve (§7.3) | From decision data | — |
| Burnout risk | Divergence of load z-score (session h/d, tasks done) vs recovery z-score (sleep report, rest days): `σ(zload − zrecovery)` | Computed daily from two EWMAs | 14 d |
| Sleep recovery | Self-reported hours + quality vs. personal 60-day baseline | EWMA | 7 d |
| Goal alignment | Fraction of session time on tasks with a ≤3-hop goal path — computed exactly from telemetry | Direct measurement | — |
| Pattern recognition | **Not inferred in v1.** No honest local signal exists; shown as "not estimated" | — | — |

### 6.3 UI honesty rules

Every dimension renders mean, CI band, `neff`, and its **basis tag** (`telemetry`,
`self-reported`, `proxy`, `experimental`, `not estimated`). Below `neff = 5` the UI shows
"insufficient data" instead of a number. What we will **not** do, stated as product
policy: no keystroke or app surveillance outside NEXUS, no webcam/microphone/biometrics,
no sentiment inference from the user's prose, no clinical claims of any kind (burnout
*risk flag*, never a diagnosis). The credibility of the whole Cognitive OS rests on
never pretending to measure what these three inlets cannot see.

---

## 7. Decision intelligence math

### 7.1 Expected value

Per option, from user-supplied structured estimates:

```
EV(option) = Σ_outcomes  p_i · v_i  −  cDirect  −  vTime · hEst
```

`vTime` (the user's hourly value) defaults to their 90-day median of realized EV per hour
on completed revenue-linked tasks and is overridable in settings — a number the system
can defend rather than a vanity rate.

### 7.2 Opportunity cost

Against the user's *actual* alternatives, not an abstract benchmark: the current top-3
priority-ranked backlog items with EV estimates form the alternative set.

```
OC(option) = hEst · max_over_alternatives( EV(alt) / hEst(alt) )
netEV      = EV − OC
```

The briefing and the Decision surface always show `netEV`: "worth doing" is meaningless
except against what the same hours would otherwise buy (the vision doc's Decision
Intelligence contract).

### 7.3 Probability calibration from the user's own record

Every resolved decision and estimate stores `(p̂ stated, outcome ∈ {0,1})`. With N ≥ 20
resolved records, stated probabilities are binned into deciles and corrected by shrinkage:

```
p' = ( nb · fb + m · p̂ ) / ( nb + m ),   m = 10
```

`fb` = realized frequency in the bin, `nb` = bin count. With little history the
correction trusts the user (`p' ≈ p̂`); with a long record it trusts the record. Overall
calibration is Brier-scored (`BS = mean((p̂ − o)²)`) and rendered as a personal
calibration curve; systematic biases surface as memories ("you underestimate delivery
time ~1.4×" comes from the same table). Calibrated `p'` — not raw `p̂` — feeds EV in 7.1
once N ≥ 20.

---

## 8. Prediction and forecasting

### 8.1 Task-slippage prediction

Logistic model over five telemetry-derived features, weights fixed and versioned
(`slippage@1`), because a single user's data cannot fit a model from scratch:

```
x1 = burnRatio      elapsed calendar fraction ÷ expected progress fraction, clamp [0,3]
x2 = min(reschedules, 3)
x3 = upstreamSlipDays / 7, clamp [0,2]      slip already absorbed from dependencies
x4 = idleRatio      idle days ÷ age, [0,1]
x5 = wipLoad        active task count ÷ personal 90-day median, clamp [0,2]

z = −2.2 + 1.6·x1 + 0.5·x2 + 0.35·x3 + 0.9·x4 + 0.3·x5
Pslip = 1 / (1 + e^(−z))
```

Once ≥ 30 resolved tasks exist, a monthly job fits Platt scaling `σ(a·z + b)` on the
user's own outcomes — recalibrating the curve to the person without pretending to learn
new features from tiny data. `Pslip` feeds risk (5.3) and the briefing's risk bucket.

### 8.2 Goal ETA projection

1. Critical path over the dependency DAG (longest path by remaining estimated hours —
   computed with one recursive CTE over `edge` where `kind='blocks'`).
2. Personal **velocity factor** `V = EWMA(actualH / estimatedH)` (prior 1.4 — humans
   underestimate — τ = 10 completions).
3. **Monte Carlo, 1 000 samples:** each remaining task's duration = `est · V · ε`, with
   `ε ~ Lognormal(0, s)` where `s` is fitted from the user's own estimate-error residuals
   (prior s = 0.5 until 20 completions). Sampled durations flow through the DAG; workdays
   map through the user's observed weekly capacity (procedural memory).
4. Report **P50 / P80 / P95 dates**. The UI never shows a single date: "ETA Sep 3 – Sep 19
   (P50–P80)" — honest bands are the product's voice (principle 10). 1 000 samples over a
   few hundred tasks is ~10 ms; it runs as a job on every dependency-graph change.

### 8.3 Metric trend forecasts

For finance and continuous metrics: **Holt's linear** (level α = 0.3, trend β = 0.1),
horizon ≤ 8 weeks. For weekly-rhythmic metrics (energy, habit adherence): **50/50 blend
of seasonal-naive** (same weekday last week) **and EWMA**. Uncertainty band for horizon
`h`: `ŷ ± 1.28 · σresid · √h` (80% band; σresid = std of one-step residuals over the
trailing 90 days). Runway projection = current cash ÷ Holt-forecast burn, shown with the
band, recomputed on every `finance.*` event. No ARIMA, no learned seasonality — at
personal data density these baselines are within noise of anything fancier and are
explainable in one sentence each, which the fancier models are not.

---

## 9. Briefing generation — Morning Briefing worked example

Job `briefing.morning.generate`, cron row 06:30 local, priority high, single-flight per
day (idempotency key `briefing:morning:2026-07-19`).

### 9.1 Stage A — Candidate gathering (pure SQL, ~10 queries, <20 ms)

- **Tasks:** top 12 by `insight_score.kind='priority'` where task state ∈
  (planned, active) — plus any task whose priority rose ≥ 15 points in 24 h.
- **Risks:** entities whose risk score crossed the user's threshold in 24 h; clients where
  `stale ≥ 0.4` and trending up; tasks with `Pslip ≥ 0.6`.
- **Reviews due:** flashcards with `due_at ≤ today`, count + estimated minutes
  (count × median answer time).
- **Metric deltas:** finance metrics where |Δ vs. forecast band| exceeds the band —
  i.e., only surprises, not every wiggle.
- **Cognitive:** today's capacity forecast (6.2 estimates + procedural memory of
  best-hours windows).
- **Plan skeleton:** tasks already planned for today.

### 9.2 Stage B — Selection (algorithmic, deterministic)

Bucket caps enforce the attention budget (principle 7): 1 focus item, ≤ 3 risks, ≤ 2
opportunities, 1 learning line, 1 health line, 1 business line. Within buckets:

```
sel(item) = 0.5·normScore + 0.2·novelty + 0.2·engagementPrior + 0.1·diversity
  novelty          = 0 if shown in any of the last 3 briefings, else 1
  engagementPrior  = Beta-posterior mean act-rate for this item *type* (the briefing
                     literally learns what this user acts on — the vision doc's self-tuning)
  diversity        = penalty −0.1 per already-selected item sharing a project/goal
```

The selection output — `SelectedItems`, a typed structure with every item carrying its
scores and provenance refs — **is the briefing**. Everything after this point is
presentation.

### 9.3 Stage C — Retrieval per item

For the focus item and each risk: `retrieve({contextNodeId: item.nodeId},
item.headline, {k: 6, useRerank: true, graphHops: 2})` — pulling the client history, the
related notes, the past similar proposals that make narration specific instead of generic.

### 9.4 Stage D — Prompt assembly and narration

Prompt `briefing.morning@2` (section 10) with sections, in order: **SYSTEM** (role, the
honesty rules: never invent numbers, never exceed given facts, reference provenance ids);
**USER MODEL** (procedural memories: chronotype window, tone preference, section order by
engagement); **TODAY** (SelectedItems serialized with floor scores and term breakdowns);
**CONTEXT** (retrieval snippets, each tagged with its nodeId); **OUTPUT** (the
`BriefingDoc` schema). Output contract:

```typescript
const BriefingDoc = z.object({
  date: z.string(),
  focus: z.object({ itemRef: z.string(), headline: z.string().max(120),
                    narrative: z.string().max(600), provenanceRefs: z.array(z.string()).min(1) }),
  risks: z.array(z.object({ itemRef: z.string(), narrative: z.string().max(300),
                            suggestedAction: z.string().max(160),
                            provenanceRefs: z.array(z.string()).min(1) })).max(3),
  opportunities: z.array(/* same shape */).max(2),
  learning: z.object({ dueCount: z.number().int(), minutes: z.number(), note: z.string().max(160) }),
  health: z.object({ note: z.string().max(200), provenanceRefs: z.array(z.string()) }).nullable(),
  business: z.object({ note: z.string().max(240), provenanceRefs: z.array(z.string()) }).nullable(),
});
```

Post-validation beyond Zod: every `itemRef`/`provenanceRef` must exist in the
SelectedItems input (the model cannot cite what it was not given), and every digit-string
in narratives must appear in the input facts (a regex-level guard against invented
numbers). Violation → one repair attempt → template fallback.

### 9.5 Tier decision (resolves vision-doc open question 1)

Default **standard** tier. Escalate the single narration call to **reasoning** when the
day is genuinely complex: ≥ 2 risk items selected, or any metric delta beyond 2× its
band, or a goal's P80 ETA slipped past a deadline. Rationale: the eval harness showed no
meaningful prose-quality gap on simple days (few items, short narratives), and the
escalation rule spends frontier tokens exactly where synthesis across many tense facts is
the hard part. Cost: standard-tier narration ≈ 3–5 k tokens/day; reasoning days ~3× that,
a few times a week — comfortably inside the 10% briefing budget partition.

### 9.6 Persistence, delivery, degradation

`briefing` row + `briefing_item` rows (each with `provenance` JSON) → `briefing.ready`
event → notification row → `web` tails it and pushes SSE → dock badge (never a modal).
**Offline / over budget:** Stage A–C run unchanged (they are all local); Stage D is
replaced by the deterministic template renderer — fixed sentence frames filled from
SelectedItems ("Focus: *Meridian proposal* — priority 94, deadline Thu, blocks 2 tasks
toward Q3 Revenue.") — and the briefing is marked `mode: 'algorithmic'` with a status
chip. Same structure, same provenance, plainer prose. The narration is *not* backfilled
later: a briefing is a point-in-time artifact, and yesterday's prose has no reader.

---

## 10. Prompt management and the eval harness

### 10.1 Prompts as versioned, typed repo files

```
packages/ai/prompts/
├── briefing/morning@2.md          # frontmatter + template body
├── enrich/summary@4.md
├── enrich/score-refine@2.md
├── retrieval/rerank@1.md
└── …
```

Each file's frontmatter declares `id`, `version` (integer — prompts change atomically;
semver theater adds nothing here), `tier`, and references to its input/output schemas.
Registration is code, so types flow end-to-end:

```typescript
export const morningBriefingPrompt = definePrompt({
  id: 'briefing.morning', version: 2, tier: 'standard',
  input: MorningBriefingInput,      // z.object({ userModel, today, context … })
  output: BriefingDoc,
  render: (i) => ({ system: …, messages: … }),   // typed template fn, no ad-hoc string concat
});
```

The gateway refuses a call whose `promptId@version` is not in the registry. Because the
cache key embeds the version (2.4), bumping a prompt automatically cold-starts its cache.
Prompt diffs are ordinary code review — the exact property ADR-009 wanted.

### 10.2 Local eval harness (ADR-017)

```
packages/ai/src/evals/
├── golden/briefing.morning/*.case.json    # frozen SelectedItems fixtures + expectations
├── golden/enrich.summary/*.case.json
├── golden/scoring/*.case.json             # pure-algorithm cases: snapshot → exact score
└── baselines/<promptId>.json              # last accepted mean scores
```

Scorers, applied per case as declared: **(1)** schema validity (must pass Zod
first-try — repair attempts count against the score); **(2)** deterministic assertions
(mustInclude / mustNotInclude / JSON-path predicates — "focus.itemRef equals the
top-priority fixture task"); **(3)** numeric tolerance for scoring-assist prompts (delta
within ±3 of expected); **(4)** LLM-judge rubric (`eval.judge`, standard tier,
temperature 0, judge prompts themselves versioned) scoring 1–5 on specificity, honesty
(no invented facts), and actionability. Pure-algorithm cases (scoring engines, §5.6
reproducibility) run as ordinary Vitest — no model, no cost.

**When evals run:** on demand (`pnpm eval --prompt briefing.morning`); automatically in
the pre-push hook when any file under `prompts/` or `scoring/` changed; full suite before
a release tag. A run **fails** if any schema/assertion case fails or the judged mean
drops > 0.3 below baseline. Eval spend books under the `eval.judge` feature with its own
daily cap so a prompt-tuning afternoon cannot eat the briefing budget.

---

## 11. Trace store and provenance

### 11.1 Tables (all in the one SQLite file, ADR-016)

```sql
CREATE TABLE model_call (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, feature TEXT NOT NULL, tier TEXT NOT NULL,
  provider TEXT, model TEXT, prompt_id TEXT, prompt_version INTEGER,
  input_hash TEXT, cached INTEGER NOT NULL, tokens_in INTEGER, tokens_out INTEGER,
  cost_usd_micros INTEGER NOT NULL, latency_ms INTEGER, status TEXT,   -- ok|schema_mismatch|provider_error…
  correlation_id TEXT NOT NULL, raw_output_ref TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX ix_model_call_day_feature ON model_call(day, feature);

CREATE TABLE retrieval_trace (       -- persisted only when results reach a user surface
  id TEXT PRIMARY KEY, query TEXT, context_node_id TEXT, budget_json TEXT,
  stages_json TEXT,                  -- per-stage candidate ids + ranks + skip reasons
  correlation_id TEXT NOT NULL, created_at INTEGER NOT NULL
);

CREATE TABLE recommendation (        -- every proactive claim NEXUS makes
  id TEXT PRIMARY KEY, workspace_id TEXT, surface TEXT,    -- briefing|flag|agent_proposal|review_queue
  entity_id TEXT, headline TEXT NOT NULL,
  provenance TEXT NOT NULL,          -- JSON array of refs, §11.2
  status TEXT NOT NULL DEFAULT 'shown',   -- shown|opened_why|accepted|dismissed|expired  (feeds AGR)
  created_at INTEGER NOT NULL
);
```

(Job runs and agent checkpoints have their own tables per ADR-005/010, sharing the
`correlation_id` convention.) Retention: `model_call` and `retrieval_trace` prune at 90
days (config); `insight_score` and `recommendation` are kept — they are product history,
not logs.

### 11.2 The provenance chain, end to end

Every ref is `{ kind: 'event' | 'score' | 'model_call' | 'retrieval' | 'memory' |
'forecast', id }`. Answering **"why did it recommend this?"** for the Northgate risk flag:

```
recommendation r_774 "Northgate going quiet"
 ├─ score s_5521 (risk@2, refined 71 = floor 63 + δ8)
 │   ├─ input_snapshot: { stale: 0.86 → idleDays 12, medianGap 7, crit: …, Pslip: … }
 │   │   └─ events: e_9012 (last interaction 2026-07-07), e_8455, …   ← the raw facts
 │   └─ model_call m_3310 (enrich.score-refine@2, standard, $0.0021, δ=+8,
 │        rationale "invoice due next week amplifies silence")
 ├─ retrieval rt_88 (context for the refinement: 6 items, rerank skipped: budget)
 └─ memory mem_204 ("Northgate prefers fortnightly check-ins", conf 0.71,
      provenance → events e_7... )                                     ← recursive
```

The Inspector resolves this tree recursively (memories carry their own event provenance
per ADR-012, so the recursion bottoms out at raw events — always). Every UI "why?"
affordance opens this exact structure; `opened_why` + subsequent status transitions feed
the Explanation Engagement Trust Ratio and AGR metrics from the vision doc. The chain is
not a debugging aid bolted on — it is the trust mechanism the entire proactive product
stands on, which is why `provenance` is `NOT NULL`: a recommendation without provenance
cannot be persisted, by schema.

---

## 12. Open questions

1. **Embedding model for non-English corpora.** `bge-small-en-v1.5` is English-centric.
   `multilingual-e5-small` matches the 384-dim/CPU profile at slightly lower English
   quality. Decide at implementation with a small golden retrieval set per target
   language; the `chunk_embedding.model` column and setup-time download already support
   swapping without schema change.
2. **Refinement delta bound (±15) is an informed guess.** Too tight and the LLM ceiling
   adds nothing; too loose and rankings stop being explainable. Tune against the eval
   harness now and against AGR / Explanation Engagement once live; the bound is a
   constant in `score-refine`'s schema, versioned like everything else.
3. **Retrieval trace volume.** Persisting traces only for user-surfaced results keeps the
   DB lean but means an agent's *internal* retrievals are reconstructable only from job
   logs. If Inspector usage shows demand for full agent-retrieval audit, flip to
   trace-everything with 30-day retention — measure real growth first.
4. **Slippage model priors.** The `slippage@1` weights are hand-set from reasonable
   priors, honestly labeled. After enough users exist (even locally, via opt-in shared
   golden sets — never telemetry), revisit whether better default weights are justified;
   Platt scaling per user remains the personalization mechanism regardless.

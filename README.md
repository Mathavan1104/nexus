# NEXUS

**The AI Operating System for thinking, learning, executing, and building businesses.**

NEXUS is not a chatbot, an AI wrapper, or a note-taking app. It is a local-first operating
system that continuously understands you, reasons about your life and business, predicts
outcomes, and proactively answers one question: *what should you do next?*

It runs entirely on your machine. One SQLite file holds everything. The only external
dependency is the LLM chat API — and point it at a local model server and there is no
external dependency at all.

## Status

**Milestone M0 — Foundation & spine.** In progress. See
[`docs/08-roadmap.md`](docs/08-roadmap.md) for the plan and
[`docs/00-foundational-decisions.md`](docs/00-foundational-decisions.md) for why the
architecture looks like this.

**324 tests passing** across 8 packages (`corepack pnpm verify`).

| M0 item | State |
|---|---|
| 1 · Monorepo, `@nexus/config`, import-boundary enforcement | ✅ |
| 2 · Prisma / better-sqlite3 spike | ✅ [findings](docs/spikes/M0-prisma-better-sqlite3.md) |
| 3–4 · `packages/db` — 72 models, raw-SQL companion | ✅ |
| 5 · Repository base — scoping, versioning, node-backed invariant | ✅ |
| 6 · `packages/core` — ids, Result, 14 FSM machines, cron, backoff | ✅ |
| 7 · `packages/events` — typed catalog, contract hash, registry | ✅ |
| 8–9 · Job engine — atomic claim, retries, quarantine, scheduler | ✅ |
| 10 · Outbox dispatcher — fan-out, exactly-once, replay | ✅ |
| 11–12 · `packages/ai` — ModelGateway, reservation protocol | ✅ |
| 15 · `packages/ui` — tokens, score ramps, primitives | ⚠️ built, no tests yet |
| — · `packages/api` — tRPC routers | ✅ |
| 13, 16 · `apps/web` — Next.js, tRPC, shell, palette, Inspector | ✅ |
| 14 · SSE realtime transport | ⬜ (polling for now) |
| 17 · Pre-push hook | ⬜ |

## Running it

```bash
corepack pnpm install
corepack pnpm nexus       # starts engine + web
```

Open <http://localhost:3000>. `⌘K` opens the command palette; `⌘⇧N` captures a thought;
`/` inside the palette searches. No API key needed — everything working today runs offline.

**→ [docs/USING-NEXUS.md](docs/USING-NEXUS.md) is the practical guide**: the keyboard map,
what the loop does, and an honest list of what is not built yet.

Run `corepack pnpm demo` to see the foundation working end to end; `corepack pnpm nexus`
starts the engine.

## Requirements

- **Node ≥ 22.11** (24 LTS recommended)
- **pnpm 10** — no global install needed; `corepack pnpm <cmd>` provisions it from the
  `packageManager` field

No Docker. No database server. No cloud account. No Redis. Nothing else to install.

## Getting started

```bash
corepack pnpm install
cp .env.example .env        # add your LLM API key, or set NEXUS_OFFLINE=true
corepack pnpm verify        # lint → typecheck → test
```

Once M0 lands, `corepack pnpm nexus` starts both processes.

> If `corepack enable pnpm` fails with EPERM on Windows, that is expected without
> administrator rights — it wants to write shims into `C:\Program Files\nodejs`. Prefixing
> commands with `corepack` works without elevation and pins the same version.

## Architecture at a glance

Two processes over one SQLite file (WAL):

- **`apps/web`** — Next.js: UI, tRPC API, SSE streaming
- **`apps/engine`** — jobs, schedulers, enrichment, agents

They coordinate only through the database. No HTTP between them, no message broker.

Packages are layered, and the layering is enforced by ESLint rather than by good
intentions (`packages/config/boundaries.js`):

```
config → core → events → db → ai → api ─┬→ web
                                   ui ──┘
                                        └→ engine   (may not import ui)
```

## Documentation

Read in order:

| Doc | What it covers |
|---|---|
| [BRIEF.md](docs/BRIEF.md) | Canonical product intent and binding constraints |
| [00-foundational-decisions.md](docs/00-foundational-decisions.md) | ADRs, each with its trade-off and escape hatch |
| [CONTRACTS.md](docs/CONTRACTS.md) | **Normative** cross-document vocabulary — outranks the design docs |
| [01-product-vision.md](docs/01-product-vision.md) | Personas, a day with NEXUS, principles, core loop |
| [02-system-architecture.md](docs/02-system-architecture.md) | Topology, bounded contexts, job engine, event catalog |
| [03-database-design.md](docs/03-database-design.md) | Full schema, FTS5, embeddings, growth arithmetic |
| [04-ai-architecture.md](docs/04-ai-architecture.md) | ModelGateway, retrieval, scoring formulas, cognitive model |
| [05-agent-architecture.md](docs/05-agent-architecture.md) | Cortex runtime, tools, the agent roster |
| [06-api-design.md](docs/06-api-design.md) | tRPC routers, streaming, error taxonomy |
| [07-ui-design-system.md](docs/07-ui-design-system.md) | Tokens, shell, components, screens |
| [08-roadmap.md](docs/08-roadmap.md) | M0–M8, work items, risks, definition of done |

## Two rules worth knowing before you read code

**Algorithmic floor, LLM ceiling** (ADR-019). Every score and recommendation has a
deterministic, explainable baseline computed from your data. Models refine and narrate on
top — they never replace it. Unplug the network and NEXUS still works.

**Every claim explains itself.** Every score stores the exact inputs that produced it, and
re-running the algorithm on that snapshot must reproduce it bit-for-bit. If NEXUS cannot
show its work, it does not get to make the claim.

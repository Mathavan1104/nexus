# Using NEXUS

What works today, and how to drive it. This describes the software as it actually is at
M0 — not the vision in `BRIEF.md`. Anything not listed here is not built yet.

## First run

```bash
corepack pnpm install     # once
corepack pnpm nexus       # starts both processes
```

Open <http://localhost:3000>.

The first run creates `./data/nexus.db` and applies migrations automatically. That single
file is your entire NEXUS — back it up by copying it, move it by moving it, delete it to
start over. Nothing lives anywhere else and nothing leaves the machine.

No API key is needed yet: everything below runs offline. (The `ModelGateway` exists and is
tested, but no feature calls it until M2.)

## The two processes

`pnpm nexus` starts both halves and prefixes their logs:

```
[engine]  job engine started with 4 workers
[engine]  outbox dispatcher started with 2 consumer(s)
[web]     - Local: http://localhost:3000
```

- **`web`** — the UI and the API you interact with
- **`engine`** — the background half: jobs, the outbox, indexing, the scheduler

They share the database and never talk directly (ADR-002). You can run `web` alone, but
nothing will be indexed, so search will stay empty — which the sidebar tells you.

**The engine chip, bottom-left of the sidebar**, is the honest signal: green means the
background half is alive, red means captures will not become searchable until you restart
it. If it is red, `pnpm nexus` again.

## The keyboard

NEXUS is keyboard-first. The palette is the primary interface, not a shortcut.

| Key | Does |
|---|---|
| `⌘K` / `Ctrl-K` | Open the command palette |
| `⌘⇧N` / `Ctrl-Shift-N` | Capture immediately |
| `g` then `t` | Go to Today |
| `g` then `k` | Go to Knowledge |
| `g` then `i` | Go to Inspector |
| `Esc` | Close the palette |

Inside the palette, the first character picks the mode:

| Type | Mode |
|---|---|
| *(nothing)* | Navigate between surfaces |
| `/` | Search everything you have captured |
| `+` | Capture a thought — `Enter` saves |
| `>` | Run a command |
| `?` | Ask NEXUS — **not built yet** (M2) |

## The loop that works today

**Capture → index → find.**

1. Press `⌘⇧N`, type a thought, press `Enter`.
2. The web process writes a node, its note, and an outbox event — in one transaction.
3. The engine picks the event up within ~2 seconds, splits the text into chunks, and
   indexes them for full-text search.
4. Press `⌘K`, type `/` and a word from it. It is there.

The round trip is about five seconds, entirely offline. No model is involved: chunking and
BM25 are the *algorithmic floor* (ADR-019), which is why this keeps working with the
network unplugged.

### Surfaces

- **Today** (`g t`) — the capture inbox. The briefing panel is a placeholder until M1.
- **Knowledge** (`g k`) — search, plus the graph neighbourhood of whatever you select.
  The number beside each neighbour is its activation energy: how strongly the graph thinks
  it is related, and why it is on screen at all.
- **Inspector** (`g i`) — what NEXUS has actually done. Jobs and their retries, the event
  store, outbox lag, model spend. This is where you check its work rather than trust it.

## Command line

```bash
corepack pnpm nexus      # start engine + web
corepack pnpm demo       # exercise the whole foundation on a clean database, no UI
corepack pnpm status     # print database contents and exit
corepack pnpm verify     # lint, typecheck, and the full test suite
```

`pnpm demo` is the fastest way to see every mechanism at once — capture, graph edges,
FTS, spreading activation, the job engine's retry and quarantine behaviour, the cron
scheduler, and the outbox fanning out with a replay that produces no duplicates.

## What is deliberately not built yet

Being clear about this matters more than looking finished:

| Not yet | Milestone |
|---|---|
| Morning briefing (the panel on Today is a placeholder) | M1 |
| Ask AI / chat — the `?` palette mode | M2 |
| Semantic search (embeddings); today is keyword + graph only | M2 |
| Summaries, extracted links, importance and priority scores | M2–M3 |
| Goals, projects, tasks, habits, decisions — schema exists, no UI | M4+ |
| Agents and the approval-gate flow | M5 |
| Live updates — surfaces poll every 4–10s rather than streaming | M0 item 14 |

The `Ask AI` mode and the briefing panel say so on screen rather than failing silently.

## When something looks wrong

- **Search finds nothing you just captured** — check the engine chip. If it is red the
  background half is not running; indexing is its job.
- **A job is stuck** — Inspector shows attempts and the last error. Jobs retry with
  exponential backoff and land in `quarantined` after their attempt budget, where they
  stay visible rather than disappearing.
- **Outbox lag is climbing** — the engine is down or a consumer is failing. Both are
  visible on the Inspector.
- **Start over** — stop NEXUS, delete `./data/`, start again.

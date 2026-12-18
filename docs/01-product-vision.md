# NEXUS — Phase 1: Product Vision

> Document 01 of the design series. Consistent with `BRIEF.md` and binding ADR-000..ADR-019
> in `00-foundational-decisions.md`. Everything here is implementable within the constraint
> charter: local-first, SQLite-only, two processes, one external socket (the LLM chat API
> via the ModelGateway).

## Table of contents

1. [Vision narrative](#1-vision-narrative)
2. [Who it serves](#2-who-it-serves)
3. [A day with NEXUS](#3-a-day-with-nexus)
4. [Product principles](#4-product-principles)
5. [The ten modules](#5-the-ten-modules)
6. [The core loop](#6-the-core-loop)
7. [North-star metric and input metrics](#7-north-star-metric-and-input-metrics)
8. [Non-goals for v1](#8-non-goals-for-v1)
9. [Differentiation](#9-differentiation)
10. [Risks and mitigation](#10-risks-and-mitigation)
11. [Open questions](#11-open-questions)

---

## 1. Vision narrative

NEXUS is an AI Operating System for one person's entire cognitive life: thinking, learning,
executing, and building businesses. It is not a chatbot you prompt, not a notes app you
garden, not a task manager you feed. It is a system that runs continuously on your machine,
holds everything you know and everything you intend in one intelligent graph, and answers —
without being asked — the only question that matters: **"What should I do next, and why?"**

The world where NEXUS wins is the one already arriving. Knowledge workers drown in their own
outputs: notes that are never re-read, tasks that never connect to goals, books whose
insights evaporate in a month, business metrics reviewed too late to act on. The tools of the
last decade solved storage and the tools of this decade solved conversation — nothing yet
solves *continuity*: a system that remembers, reasons, and pushes. Meanwhile trust in
cloud AI is eroding precisely as people's most sensitive material — their business finances,
health data, half-formed ideas, private doubts — is exactly what an AI OS must ingest to be
useful. Those two curves cross at NEXUS.

**Local-first with a single LLM dependency is the strength, not the compromise:**

- **Privacy is structural, not promised.** Your goals, revenue, health metrics, and journal
  live in one SQLite file on your disk (`./data/nexus.db`). The only bytes that ever leave
  the machine are the specific prompt contexts sent through the ModelGateway — visible,
  logged, and budgeted per ADR-009. There is no server to breach because there is no server.
- **Sovereignty compounds.** A 10-year system must survive vendors. NEXUS survives its own
  LLM vendor: swap the gateway to any OpenAI-compatible endpoint, including a local model,
  and every feature still runs on its algorithmic floor (ADR-019). Your intelligence graph
  is a file you can copy, back up, and open in any SQLite client. No export button needed —
  it was always yours.
- **Speed is physics.** In-process SQLite reads are microseconds. The command palette,
  graph traversal, full-text search, and score lookups never cross a network. NEXUS feels
  like Raycast and Linear because it shares their architecture: local state, no spinners.
- **Trust is inspectable.** Every score, recommendation, and briefing line carries a
  provenance chain in the Inspector (ADR-016): which events, which algorithm version, which
  model call, at what cost. A cloud system asks you to trust it; NEXUS lets you audit it.

The complexity budget that other products spend wiring Google, Notion, and Stripe together,
NEXUS spends on what those products never build: real scoring algorithms, a real memory
architecture, a real agent runtime, and a graph where nothing exists in isolation. The
software becomes more intelligent every day — because every day generates events, every
event updates the models, and every model sharpens tomorrow's recommendation.

---

## 2. Who it serves

Three personas, one shared trait: their work and life are too interconnected for siloed
tools, and they are willing to capture deliberately in exchange for compounding intelligence.

### Persona A — Maya, solo founder building a business

Runs a bootstrapped B2B service/product business alone: sales, delivery, marketing, finance,
strategy — all of it. No co-founder to argue with, no exec team to delegate to.

**Jobs to be done:**
- "Tell me every morning which of the forty things on my plate actually moves revenue."
- "Hold my whole business in your head — clients, pipeline, cash, content — so I don't have to."
- "Warn me about the risk I'm not seeing: the client going quiet, the runway math, the
  project silently slipping."
- "Be the executive team I can't afford: challenge my pricing, critique my funnel, pressure-test my plan."

**Current painful workarounds:** a Notion workspace that is a graveyard of dashboards she
built and abandoned; a spreadsheet of finances updated in guilt-driven bursts; ChatGPT
sessions where she re-explains her entire business context every single time and the advice
resets to generic the moment the tab closes; priorities decided by whichever client emailed
last.

**What NEXUS gives her:** Business Brain holds the durable model of her business; Decision
Intelligence prices her choices; the Morning Briefing replaces the anxious 6 a.m. mental
inventory; agent personas (CEO, CFO, Marketing Strategist) argue with her using *her own
numbers*, remembered across every session.

### Persona B — Devraj, serious autodidact

An engineer compounding a second expertise (say, machine learning and financial modeling)
through books, papers, courses, and projects. Learning is not a hobby; it is his career
strategy.

**Jobs to be done:**
- "Make what I read stay learned — schedule my reviews so forgetting is a choice, not a default."
- "Show me what I actually know versus what I've merely read."
- "Connect the book I read in March to the problem I'm solving in July."
- "Turn a vague ambition ('understand transformers deeply') into a sequenced path with
  visible progress."

**Current painful workarounds:** Anki decks he makes for two weeks then abandons because
card creation is manual toil; a highlights file nobody ever re-opens; Obsidian links he
makes by hand and never traverses; no honest signal of retention — just the warm feeling
of having finished a book.

**What NEXUS gives him:** drop a markdown file of notes into the app and the Learning Engine
extracts concepts, generates flashcards, schedules reviews on a spaced-repetition curve, and
maps a knowledge graph where weak concepts glow. Learning velocity and retention become
numbers on his dashboard, not vibes.

### Persona C — Elena, operator running life and work as one system

A consultant/manager with a demanding job, a family, health goals after a burnout scare, and
a side project. Her problem is not any single domain — it is that every domain taxes the
same finite person.

**Jobs to be done:**
- "Schedule my hardest work when I'm actually sharp, not when the calendar happened to be empty."
- "Catch the burnout spiral three weeks before I would — I've missed it twice."
- "Let one review cover everything: work delivery, sleep debt, the side project, the habit streaks."
- "When I log 'slept badly, skipped run, snapped at standup', notice the pattern I can't see."

**Current painful workarounds:** a habit tracker, a fitness app, a work task tool, and a
paper journal — four disconnected mirrors, none of which talks to the others; Sunday-night
planning sessions that take ninety minutes and are abandoned by Tuesday; the correlation
between her sleep and her output known only in hindsight, after the crash.

**What NEXUS gives her:** the Cognitive OS and Health modules read the same event stream as
the Execution Engine, so "sleep score down 3 days → deep-work capacity flagged → briefing
recommends moving the strategy doc to Thursday" is one connected inference, made for her,
before 7 a.m.

---

## 3. A day with NEXUS

A concrete Tuesday for Maya, the solo founder. Everything below uses only capture, file
import, and NEXUS's own telemetry — no integrations exist.

**07:10 — Morning Briefing.** The engine process finished the `briefing.morning.generate`
job at 06:30 (scheduled cron row, ADR-005). Maya opens NEXUS to the Briefing surface:

> **Focus recommendation:** *Finish the Meridian proposal (Task, priority 94).* Deadline is
> Thursday; it blocks the `Q3 Revenue` goal through 2 dependency edges; expected value of
> winning is the largest single item in your 90-day forecast. Your procedural memory says
> your best writing block is 08:30–11:00 — it is reserved on today's plan.
> **Risk flag:** *Client "Northgate" — no logged interaction in 12 days* (last contact event
> 2026-07-07); their invoice history shows a 14-day average touch cadence. Confidence 0.71.
> Suggested action: a 15-minute check-in task, drafted.
> **Learning:** 9 flashcards due (pricing psychology deck, 3 marked weak last review).
> **Health note:** energy self-reports have trended down 4 days (EWMA crossing threshold);
> the briefing deliberately schedules nothing heavy after 16:00.

Every line has a small "why?" affordance that opens the Inspector provenance chain: the
events, scores, and model calls behind the claim.

**08:30 — Execution.** She hits `Cmd+K`, types "meridian", and the command palette drops her
into the proposal task. She starts a focus session (a `session.started` event). NEXUS
surfaces a context panel assembled by the retrieval pipeline (ADR-011): her three past
proposals to similar clients, the pricing note from April, the `Meridian Corp` company node
with every linked conversation. No searching — the graph did it.

**10:50 — Capture.** Mid-writing, an idea: a productized audit offering. `Cmd+Shift+C`
opens QuickCapture; she types two sentences and hits enter — four seconds, never leaving the
task. The capture lands as an `idea` node; within a minute the engine's enrichment jobs have
classified it, embedded it, linked it to the `Productization` idea cluster and the `Q3
Revenue` goal, and scored it (importance 62 — promising, not urgent).

**12:15 — Import.** Over lunch she updates her finance spreadsheet and drops the CSV into
NEXUS. The import pipeline maps columns (it remembers her mapping from last month), writes
transaction records, and recomputes: cash position, monthly burn, runway 7.2 months (down
from 7.8). A `business.runway.updated@1` event fires; the Business Brain queues a note for
tonight's review rather than interrupting her — the delta is notable, not urgent.

**14:00 — Working with an agent.** She asks the Strategy Consultant agent to pressure-test
the new audit-offering idea. The Cortex run (ADR-010) is visible step by step: retrieve
related knowledge → pull business KPIs → reason (LLM, `reasoning` tier) → draft a
one-page assessment with an expected-value estimate and three named risks. The draft is
saved as a linked document node; the two suggested tasks sit in an approval gate — nothing
enters her task list without her explicit accept.

**16:30 — Learning review.** A gentle prompt (not a modal — a dock badge): 9 cards due,
estimated 6 minutes. She runs the review; two pricing-psychology cards fail and their
next-review intervals shorten automatically. Each answer is a `review.answered` event —
telemetry that feeds both the Learning Engine's retention model and the Cognitive OS's
attention estimate.

**21:30 — Evening Review.** Three minutes, keyboard-only: rate energy and mood (two
keystrokes each), confirm or correct what the day's events already recorded ("focus session
08:34–11:02 on Meridian proposal — accurate?"), answer one adaptive question ("Runway
dropped 0.6 months — planned expense or drift?"). NEXUS closes the loop: 2 of 3 planned
outcomes done, the proposal task advanced to `review` state, tomorrow's draft plan is
staged for the morning job. Her answer about the expense writes a semantic memory with
provenance, so the Business Brain never nags about that transaction again.

Total deliberate input for the day: roughly six minutes of capture and review. Everything
else was the system reasoning over its own accumulating record.

---

## 4. Product principles

Ten principles. When designs conflict, these resolve the argument — in this order of appeal.

1. **Proactive over reactive.** The default surface is what NEXUS pushes (briefings, flags,
   recommendations), not an empty prompt box. A feature that waits to be asked is half a
   feature. Chat exists; it is the escape hatch, not the paradigm.
2. **Every claim explains itself.** Any score, ranking, or recommendation must render a
   provenance chain — inputs, algorithm version, model calls — in one click via the
   Inspector. If we cannot explain it, we do not ship it. (Direct consequence of ADR-016/019.)
3. **Algorithmic floor, LLM ceiling.** Every intelligent feature works — degraded but
   correct — with the network unplugged. Models refine and narrate; they never *are* the
   feature. A feature that errors when offline is a design bug. (ADR-019, ADR-009.)
4. **The graph is the product.** Value comes from connection, not storage. Every new entity
   type must define its edges on day one; a feature that creates orphan nodes is rejected.
   Ranking, retrieval, and briefings all read the graph — so the graph must be fed by everything.
5. **Capture must be cheaper than forgetting.** Under five seconds from impulse to captured,
   from anywhere, via QuickCapture. Enrichment is always the machine's job, asynchronously
   (ADR-006) — the user provides atoms, NEXUS builds molecules.
6. **Keyboard-first, mouse-optional.** Every action reachable through the command palette;
   every recurring flow (capture, review, briefing triage) fully operable without a pointer.
   Speed of interaction is a trust signal.
7. **Respect attention like a scarce budget.** NEXUS models the user's attention — it must
   not then plunder it. Hard cap on proactive interruptions (badge, not modal; digest, not
   drip). One briefing in the morning, one review at night, silence in between unless a
   risk score crosses a threshold the user configured.
8. **User data is sacred and local.** Nothing leaves the machine except ModelGateway
   payloads, which are logged and inspectable verbatim. No telemetry to us, ever. Deleting
   an entity deletes it and its derived memories (provenance makes this tractable).
9. **Degrade gracefully, everywhere.** Offline, over-budget, or model-outage states are
   designed states with designed UX (floor scores shown, refinement queued), never error
   states. The user should discover NEXUS was offline from a status chip, not a failure.
10. **Honest numbers over impressive numbers.** Confidence is displayed, uncertainty is
    admitted ("confidence 0.4 — little data yet"), and scores show their trend rather than
    false precision. A system that bluffs once loses the authority its briefings depend on.
11. **Compounding beats features.** Prefer work that makes existing data smarter (better
    scoring, better linking, better memory) over new surface area. The moat is the graph's
    accumulated structure, not the feature list.
12. **One system, no silos.** Health informs scheduling; learning informs business; finance
    informs energy priorities. Any module that cannot state what it emits to and consumes
    from the others is not done being designed.

---

## 5. The ten modules

**How data enters — the ground truth for every module.** There are no integrations
(ADR-000). NEXUS has exactly three inlets, and every module below is designed around them:

1. **User capture** — QuickCapture, chat, forms, review answers, manual logging.
2. **File import** — CSV, markdown, and plain text dropped into the app (finance exports,
   book notes, article text, contact lists), parsed by first-party import pipelines.
3. **Self-generated telemetry** — NEXUS's own event stream: task transitions, focus
   sessions, review answers, capture timestamps, agent runs, navigation patterns. This
   third inlet is the secret advantage: it costs the user nothing and grows richer daily.

### 5.1 Cognitive Operating System

**What it is.** A continuously updated estimate of the user's cognitive state: mental
energy, focus capacity, decision fatigue, burnout risk, deep-work readiness, learning speed.

**v1 delivers.** Daily energy/mood/stress self-reports (two keystrokes in the Evening
Review); focus-session telemetry (duration, task switches, completion); derived indices via
transparent formulas — e.g. a deep-work capacity index as an EWMA of session length ×
completion quality, and a burnout-risk flag from sustained divergence of load (tasks
completed, hours in session) versus recovery (sleep self-reports, rest days). Honest
confidence displayed; no pretense of measuring what we cannot.

**Mature version adds.** Procedural-memory inference of personal chronotype patterns
("deep work best 9–11 a.m." learned, not asked); typing-cadence and interaction-latency
signals as consented, locally computed proxies; prediction ("tomorrow's capacity: low")
feeding the planner.

**Feeds the others.** The Execution Engine's scheduling (hard tasks to high-capacity
windows), the Autonomous Intelligence briefing tone and load, the Health module's
correlation analysis, agent budgets (fewer approvals requested on low-decision-budget days).

### 5.2 Business Brain

**What it is.** A durable model of the user's business — clients, offers, pipeline, money,
content — plus an executive team of agent personas that reason over it.

**v1 delivers.** Entity types for `Company`, `Client`, `Deal`, `Invoice`, `Transaction`,
`Offer`; finance via CSV import and manual entry with computed cash position, burn, runway,
and revenue trends; pipeline tracking with stage FSMs; a daily "highest-ROI action"
recommendation ranked by expected value × goal alignment; CEO and CFO agent personas with
full graph context.

**Mature version adds.** The full persona bench (CMO, Sales Director, Growth Engineer,
Business Analyst); funnel modeling from manually logged lead events; pricing experiments
tracked as decisions with outcomes; competitor and market notes woven into strategy
sessions; quarterly business reviews written by agents from the event history.

**Feeds the others.** Expected-value inputs to Decision Intelligence; revenue-linked
priorities to the Execution Engine; client and company nodes to the Knowledge Graph;
material for the Morning Briefing's business section.

### 5.3 Execution Engine

**What it is.** The goal → project → milestone → task hierarchy with dependencies,
priorities, effort estimates, and state machines (ADR-013) — the system's hands.

**v1 delivers.** Full CRUD with typed FSMs (`Task`: backlog → planned → active → review →
done/dropped); dependency edges with cycle detection; the priority formula as the flagship
algorithmic floor — priority = weighted blend of deadline urgency (exponential ramp),
goal-path impact (graph distance to active goals), dependency criticality (how many tasks
this blocks), effort-adjusted expected value, and staleness decay — every term inspectable;
LLM-assisted goal decomposition *proposing* project/task trees behind an approval gate.

**Mature version adds.** Effort-estimate calibration from actuals (personal estimate-error
distribution per task type); schedule risk simulation over the dependency graph; automatic
re-planning proposals when slippage cascades; "wasted effort" detection (active tasks with
no path to any active goal).

**Feeds the others.** Task events are the richest telemetry stream — feeding Cognitive OS
(load), Business Brain (delivery status), Decision Intelligence (outcome tracking), and the
briefings (progress and slippage).

### 5.4 Knowledge Graph

**What it is.** The substrate: every entity is a node, every relation a typed edge, stored
in `node` / `edge` tables and traversed with recursive CTEs (ADR-011). Not a module beside
the others — the floor they all stand on.

**v1 delivers.** Typed nodes for all domain entities plus free-form `note`, `idea`,
`concept`, `person`, `source`; typed edges (`references`, `blocks`, `supports`,
`contradicts`, `derived_from`, `about`) created manually and by enrichment jobs
(entity-mention detection, embedding-similarity suggestions above a threshold — always
marked as machine-proposed); hybrid search (FTS5 BM25 + local-ONNX embeddings + reciprocal
rank fusion + spreading activation); a navigable graph canvas scoped to a focus node's
neighborhood.

**Mature version adds.** Contradiction surfacing (`contradicts` edges flagged for review);
knowledge-gap detection (high-centrality concepts with thin support); temporal graph views
("what did I believe in March?" via the event store); community detection to discover
emergent clusters the user never named.

**Feeds the others.** Everything. Retrieval context for agents and chat, graph-centrality
terms in every priority score, relationship data for briefing narratives, the link
structure the Learning Engine mines for concept dependencies.

### 5.5 Learning Engine

**What it is.** Tracks what the user knows, forgets, and should study next; makes retention
an engineered outcome.

**v1 delivers.** Import of book/article notes (markdown/text) with LLM concept extraction
into `concept` nodes; auto-generated flashcards (user-editable, approval before entering
rotation); spaced repetition on an SM-2-family schedule — interval multiplied on success,
reset on failure, ease factor adjusted per card — with per-concept retention strength
decaying as e^(−t/S) where stability S grows with each successful review; a due-review
queue surfaced in the briefing and dock.

**Mature version adds.** Learning paths (concept-dependency ordering toward a target
skill); quiz generation beyond flashcards (application questions, explain-back prompts
judged by `standard`-tier LLM); learning-velocity analytics; reading recommendations *from
the user's own imported backlog* ranked by goal relevance (no external catalog — the
recommendation pool is what the user has captured).

**Feeds the others.** Retention strength annotates concept nodes graph-wide (agents know
what the user actually remembers and calibrate explanations); review telemetry feeds the
Cognitive OS; business-relevant concept gaps surface in the Business Brain's advice.

### 5.6 Health Optimization

**What it is.** Manually captured health signals — sleep, exercise, nutrition quality,
mood, energy — correlated with everything else the system sees. No wearable APIs by
constraint; the design embraces low-frequency, high-honesty manual data.

**v1 delivers.** Fast daily logging (sleep hours + quality, exercise type/duration, 1–5
energy and mood scales — under 30 seconds, keyboard-only, embedded in the Evening Review);
habit tracking with streaks and completion-rate trends; simple correlation surfacing
(Pearson correlation between lagged health variables and productivity indices, reported
only above a minimum sample size and with plain-language caveats).

**Mature version adds.** CSV import for exported wearable data (a file the user drops in —
not an integration); intervention experiments ("two weeks of pre-midnight sleep — did
deep-work capacity move?") tracked as decisions with measured outcomes; predictive energy
modeling feeding tomorrow's plan.

**Feeds the others.** Recovery signals into Cognitive OS capacity estimates; energy trends
into Execution Engine scheduling; health flags into briefings; habit adherence into the
procedural memory layer.

### 5.7 Decision Intelligence

**What it is.** Decisions as first-class entities with expected value, opportunity cost,
risk, confidence, and — crucially — recorded outcomes.

**v1 delivers.** A `Decision` entity with structured options; per-option expected value =
Σ(probability × impact) with user-supplied estimates and explicit time cost; opportunity
cost computed against the current top-ranked alternative use of the same time; an LLM "red
team" pass (`reasoning` tier) that argues against the leading option; a decision journal
with review-by dates that trigger outcome follow-ups.

**Mature version adds.** Calibration tracking (user's stated probabilities vs. realized
outcomes, Brier-scored, shown as a personal calibration curve); decision-pattern mining
from the journal ("you systematically underestimate delivery time 1.4×"); linkage of
recurring decision types to their historical outcome distributions.

**Feeds the others.** EV inputs from Business Brain and Execution Engine; outcomes write
semantic memories; calibration data adjusts how much confidence weighting the briefing
gives the user's own estimates versus the algorithmic priors.

### 5.8 AI Memory

**What it is.** The four-layer memory architecture of ADR-012 — working, episodic,
semantic, procedural — turning a stateless model into a system that knows you.

**v1 delivers.** Episodic memory as the event store plus nightly LLM-written day summaries;
semantic memory as extracted facts/preferences with confidence and provenance (every memory
lists the events that produced it); memory retrieval through the ADR-011 pipeline injected
into agent and chat context; a Memory browser UI where the user can inspect, correct, or
delete any memory — corrections propagate because provenance is bidirectional.

**Mature version adds.** Procedural pattern inference as scheduled jobs (work rhythms,
recurring blockers, seasonal cycles); confidence decay with reinforcement on re-observation;
memory consolidation jobs that merge duplicates and resolve contradictions, flagging
irreconcilable ones for the user.

**Feeds the others.** Context quality for every agent and every briefing; the persona
continuity that makes Business Brain advice specific; the learned patterns behind Cognitive
OS predictions. Memory is why day 300 is smarter than day 3.

### 5.9 AI Agent System

**What it is.** Specialized agents on the Cortex runtime (ADR-010): Planner, Researcher
(over the local corpus), Writer, CEO, CFO, Marketing Advisor, Financial Analyst, Health
Coach, Learning Coach, Strategy Consultant, Knowledge Curator.

**v1 delivers.** Four agents — Planner (goal decomposition), Knowledge Curator (linking,
deduplication, summarization sweeps), Writer (drafts from graph context), Strategy
Consultant (analyses like Maya's audit-offering assessment). Each is a typed state graph
with SQLite checkpoints, budget enforcement, step-by-step Inspector visibility, and
approval gates on every side effect. Tools are local-only via the ToolRegistry.

**Mature version adds.** The full bench; multi-agent collaboration (CEO delegates to CFO
and Marketing Advisor, synthesizes their outputs) via shared memory and a delegation
protocol inside Cortex; standing agent mandates ("Curator: sweep for orphan nodes weekly")
as scheduled agent runs.

**Feeds the others.** Agents are the actuators of every module's mature features — they
write the reviews, run the analyses, propose the plans. Their traces are themselves
telemetry: which advice was accepted trains what advice is offered.

### 5.10 Autonomous Intelligence

**What it is.** The proactive layer: scheduled jobs that read everything and produce the
Morning Briefing, Evening Review, periodic reviews, and threshold-triggered flags — the
module the user experiences as "NEXUS thinks about me when I'm not looking."

**v1 delivers.** Morning Briefing (focus recommendation, top risks, due reviews, schedule
suggestion) assembled by an algorithmic selector over module outputs and narrated by a
`reasoning`-tier model call — with a fully algorithmic fallback layout when offline;
Evening Review (three-minute guided close: confirm telemetry, rate energy/mood, one
adaptive question); Weekly Review (progress vs. plan, trend deltas, next-week proposal);
risk flags when a score crosses a user-set threshold.

**Mature version adds.** Monthly/Quarterly/Annual reviews; dedicated Business, Learning,
Health, Financial, Risk, and Opportunity reports; briefing self-tuning from engagement
telemetry (items acted on rise in prominence; items consistently ignored decay — the
briefing literally learns what deserves the user's morning).

**Feeds the others.** It is the primary consumer of all nine and the primary producer of
review-answer telemetry — the highest-signal data NEXUS gets. The Evening Review is the
flywheel's crank: thirty seconds of confirmation converts a day of ambient events into
labeled training signal for every model in the system.

---

## 6. The core loop

The heartbeat every other document implements. Seven stages, precisely defined, mapped to
architecture (ADR references throughout). Each stage's output is the next stage's input;
the last stage feeds the first — a flywheel, not a pipeline.

**1. Capture** — reality enters as entities and events. Sources: QuickCapture, forms,
imports, review answers, and self-telemetry (every user action that matters emits a domain
event). Contract: capture is synchronous, sub-5-second, and dumb — no enrichment inline.
A row lands, an event appends to `event_store` in the same transaction (ADR-006). Done.

**2. Connect** — the new node acquires edges. Engine jobs triggered by the capture event:
explicit references resolved, entity mentions detected, embedding-similarity candidates
proposed (marked machine-suggested until confirmed). Contract: no orphan nodes — every
entity has at least candidate edges within one enrichment cycle.

**3. Enrich** — the node receives its Insight contract (ADR-019): summary, importance,
priority, confidence, risk, suggested actions — algorithmic floor first (always), LLM
refinement second (when online and within budget). Contract: every stored score records
algorithm/model version and input snapshot; enrichment is always asynchronous jobs, never
in the request path.

**4. Recommend** — scored, connected knowledge becomes ranked guidance: the briefing's
focus recommendation, risk flags, review queues, agent-proposed actions. Contract: every
recommendation is explainable (principle 2), rate-limited (principle 7), and carries the
identity of the evidence that produced it.

**5. Execute** — the user acts: starts sessions, advances task FSMs, makes decisions,
runs agents, accepts or rejects proposals. Contract: execution is frictionless to record —
state transitions *are* the telemetry; no separate logging step. Agent side effects pass
approval gates (ADR-010).

**6. Learn** — outcomes are captured and labeled: the Evening Review confirms or corrects
what telemetry recorded; decision outcomes are followed up; review answers grade retention;
accepted/ignored recommendations are tallied. Contract: labeling costs the user minutes
per day, maximum — the system drafts, the user corrects.

**7. Adapt** — models update: memory jobs write and re-weigh semantic/procedural memories
(ADR-012); EWMA baselines and retention curves shift; scoring weights recalibrate against
observed outcomes; briefing composition re-ranks by engagement. Contract: adaptation is
inspectable (the user can see what changed and why) and reversible (memories are
correctable at the root via provenance).

Then tomorrow's capture lands in a smarter system. **The loop is the moat:** each cycle
deposits structure — edges, labels, calibrations, memories — that no competitor can copy,
because it exists only in `./data/nexus.db`.

---

## 7. North-star metric and input metrics

All metrics are computed locally by NEXUS over its own event store — they are product
features (visible to the user in a system-health surface), never telemetry sent anywhere.

**North star: Accepted Guidance Rate (AGR)** — the share of NEXUS's proactive
recommendations (briefing focus items, risk flags, suggested actions, agent proposals) that
the user acts on within 48 hours, measured over a rolling 28 days. AGR is chosen because it
can only rise if the whole loop works: capture must feed the graph, enrichment must score
truthfully, recommendations must be relevant, and trust must be earned — you cannot game
AGR with engagement tricks, because ignoring bad advice lowers it.

**Input metrics:**

1. **Daily Loop Completion** — % of days in the last 28 with ≥1 capture, briefing opened,
   and Evening Review completed. The habit substrate; if this decays, everything decays.
2. **Capture Latency** — median seconds from QuickCapture open to entity persisted. Target
   < 5 s. Guards principle 5; measured from UI telemetry events.
3. **Graph Connectivity** — % of nodes created in the last 28 days having ≥2 confirmed
   edges. Guards "the graph is the product"; orphan rate is its inverse alarm.
4. **Explanation Engagement Trust Ratio** — of recommendations whose "why?" provenance the
   user opened, the fraction subsequently accepted. Low ratio = explanations are failing
   audits = trust is eroding before AGR shows it.
5. **Retention Lift** — average recall strength on 30-day-old concepts versus the
   no-review forgetting-curve baseline predicted for the same cards. The Learning Engine's
   honest scoreboard.
6. **Floor Coverage** — % of user-facing intelligent surfaces that rendered a complete
   algorithmic result before (or without) LLM refinement in the last 7 days. Guards
   ADR-019 operationally; also the offline-readiness gauge.

---

## 8. Non-goals for v1

Explicit, so scope arguments end here:

- **No multi-user collaboration.** One human, one machine, one database file. The schema
  keeps `workspaceId` (ADR-008) so this remains a migration, not a rewrite — but no
  sharing, no permissions UI, no sync protocol.
- **No mobile apps.** Desktop browser on the local machine only. Responsive layout is a
  UX mandate; native iOS/Android and remote access are not.
- **No integrations of any kind** — restating ADR-000 as product scope: no calendar sync,
  no email ingestion, no bank feeds, no wearable APIs, no browser extension. Files the
  user drops in are the only bridge to other tools.
- **No plugin marketplace or third-party extension API.** The internal plugin architecture
  (BRIEF architecture mandates) is for our modularity; it is not a public surface in v1.
- **No cloud sync or hosted edition.** Backups are local `VACUUM INTO` snapshots
  (ADR-018). Multi-device sync is a hard problem worth doing properly, later, or never.
- **No fine-tuning or training of models.** "The software becomes more intelligent" via
  memory, calibration, and graph structure — not weight updates.
- **No voice interface, no OCR/PDF-parsing pipeline, no image understanding.** Text in,
  v1. (PDF import is a fast follow candidate; it is not v1.)
- **No real-time market/competitor data.** The Business Brain reasons over what the user
  captures about competitors — it does not fetch anything (nothing can, by ADR-009).

---

## 9. Differentiation

**Versus chatbots (ChatGPT, Claude apps, Perplexity).** A chatbot is a brilliant stranger:
every session starts near zero, context is whatever you paste, and it never initiates.
NEXUS inverts all three: durable structured memory with provenance, context assembled
automatically from the graph, and a proactive layer that works while the user sleeps. The
chat surface in NEXUS is one door into the system — the system is not behind it.

**Versus Notion-style workspaces (Notion, Obsidian, Tana).** These are places where *you*
build structure and *you* maintain it — and their graveyards of abandoned dashboards prove
the maintenance never lasts. NEXUS's structure is self-maintaining: enrichment jobs link,
score, and summarize continuously; the Curator agent gardens the graph. They store what you
wrote; NEXUS acts on what you know. And their AI features are bolted onto document stores —
NEXUS's data model was designed for machine reasoning from row one (Insight contract on
every entity, event-sourced history, typed edges).

**Versus task managers (Linear, Things, Todoist).** They rank what you already decided to
do inside one silo. NEXUS decides *with* you across every silo: the task list is ranked by
a formula that reads deadlines, goal paths, dependency criticality, business value, and
today's cognitive capacity — and shows its work. A task manager cannot say "skip this task;
it no longer leads anywhere" — NEXUS's wasted-effort detection exists precisely to say it.

**Why the moat holds.** Three reinforcing layers: (1) **the graph** — months of confirmed
edges, labeled outcomes, and calibrated scores form a dataset that exists nowhere else and
cannot be cold-start-copied by any competitor, including a model vendor; (2) **the
proactive engine** — briefings and flags produce the daily habit and the labeled feedback
that sharpens the ranking, a data flywheel competitors without the loop never spin up;
(3) **transparency** — provenance-on-everything builds the trust that proactive advice
requires, and it is architecturally native here (Inspector, event store, versioned scores)
while being nearly retrofit-proof for cloud products whose reasoning is a black box on
someone else's server. Local-first seals it: switching away is easy (it's your file — no
lock-in threat), but *equaling* NEXUS requires re-accumulating a year of your own labeled
life, which is exactly the work users will not do twice.

---

## 10. Risks and mitigation

| # | Risk | Why it is serious | Mitigation |
|---|------|-------------------|------------|
| 1 | **Cold start without integrations** — day-1 NEXUS is empty; no calendar/email autofill means value must be manufactured from nothing. | The riskiest hour of the product's life is the first one. | Guided first-run: one goal → Planner decomposes it live (first "wow" in <10 min); import wizards for the files users already have (notes folder, finance CSV); self-telemetry starts accruing immediately so day 3 is visibly smarter than day 1; briefing v1 designed to be useful with 10 entities, not 10,000. |
| 2 | **Briefing quality plateau** — if the Morning Briefing is generic twice, the habit dies and the flywheel never spins. | The briefing is the product's face; mediocrity there is invisible churn. | Algorithmic selector guarantees a relevance floor (deadlines, risk deltas, due reviews are never wrong to surface); golden-set eval harness for briefing prompts (ADR-017); engagement telemetry demotes ignored item types; explicit "was this useful?" one-keystroke feedback in the briefing itself. |
| 3 | **Users distrust the scores** — priority 94 reads as arbitrary; distrusted scores get ignored; ignored scores make the system decorative. | Trust is the currency every proactive feature spends. | Provenance-on-click for every score (principle 2); displayed confidence and trend instead of false precision; user-adjustable weights with live preview; scores earn authority progressively — early UI frames them as "suggested," graduating in prominence as AGR rises. |
| 4 | **LLM cost runaway** — an always-on enrichment engine can silently burn dollars per day. | Cost anxiety kills always-on usage; a monthly bill spike kills the install. | Gateway budgets per day/per task-tier enforced in code (ADR-009); algorithmic floor means zero-cost operation is *complete*, not broken; response caching keyed on prompt-version+input hash; batch enrichment in nightly windows; visible spend meter in the Inspector; local-model routing as a first-class configuration. |
| 5 | **Habit formation fails** — capture and Evening Review require discipline; miss a week and the graph goes stale, briefings degrade, spiral. | The loop's crank is human; humans lapse. | Reviews cost <3 minutes by design (confirm-not-compose); streak and Loop Completion visibility; graceful re-entry ("gap detected — 60-second catch-up?" not 40 nag cards); self-telemetry keeps accruing during lapses so the system decays slowly, not cliff-edge. |
| 6 | **Manual health/finance data is too sparse for honest inference** — thin data invites either silence or statistical malpractice. | One overclaimed correlation ("sleep causes churn!") poisons trust everywhere (risk 3 compounds). | Minimum-sample gates before any correlation is shown; caveated plain-language phrasing with confidence; prefer trend detection (EWMA crossings) over causal claims; design v1 features around low-frequency data honestly (streaks, trends) rather than pretending density we lack. |
| 7 | **Scope collapse** — ten modules is a decade of product; shipping shallow slices of all ten yields a demo, not an OS. | Breadth without depth is the classic AI-product death. | v1 scope per module is written down (section 5) and honest; the Knowledge Graph + Execution Engine + Autonomous Intelligence spine ships first-class while others ship v1-thin; the roadmap doc (08) sequences depth deliberately; principle 11 biases investment toward compounding over surface area. |
| 8 | **Proactivity becomes noise** — an eager system flags everything; the user mutes it; a muted OS is a filing cabinet. | The line between Jarvis and Clippy is thin and one-directional. | Hard interruption budget (one briefing, one review, threshold-crossing flags only); user-configurable thresholds; engagement-driven decay of ignored flag types; digest-first delivery (badges and briefing sections, never modals); Inspector shows suppressed items so restraint is visible, not suspicious. |

---

## 11. Open questions

No ADR conflicts were found while writing this document. Genuine open questions for later
phases:

1. **Briefing narration budget** — should Morning Briefing narration default to
   `reasoning` tier (best prose, highest cost) or `standard` tier with `reasoning`
   reserved for high-stakes days? Owner: AI architecture doc (04), informed by the eval
   harness and the Floor Coverage metric.
2. **Embedding model choice and chunking policy** — ADR-011 fixes the mechanism (local
   ONNX, BLOB storage, brute-force cosine); the specific model, dimensionality, and
   chunking strategy materially affect Graph Connectivity and must be benchmarked in doc 04.
3. **AGR gaming by self** — a user who reflexively accepts recommendations inflates AGR
   without real value. Candidate correction: weight acceptance by subsequent completion of
   the accepted action. Decide when metric instrumentation is designed (doc 03/08).
4. **PDF import timing** — excluded from v1 (section 8), but persona B's corpus is heavily
   PDF. If early usage shows import friction dominating cold start, promote a
   text-extraction-only PDF importer (still fully local) to fast-follow. Revisit in the
   roadmap doc (08).

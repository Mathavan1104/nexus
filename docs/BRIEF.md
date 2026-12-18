# NEXUS — Product Brief (Canonical)

> This is the canonical statement of intent for NEXUS. Every design document in this
> directory must be consistent with this brief and with `00-foundational-decisions.md`.

## What NEXUS is

**NEXUS is an AI Operating System for thinking, learning, executing, and building businesses.**

It is not a chatbot, not an AI wrapper, not a productivity app, and not a note-taking app.
It is an operating system that continuously understands the user, reasons about everything
happening in their life and business, predicts future outcomes, and proactively recommends
the highest-leverage actions.

Reference points for feel and quality (while becoming something new):
Jarvis · Linear · Notion · Cursor · Bloomberg Terminal · Superhuman · GitHub Copilot ·
Perplexity · Arc Browser · Raycast.

## Binding constraints (supersede everything else in this brief on conflict)

- **No external APIs except the LLM used for chat.** That is the single network dependency.
- No MCP. No LangGraph. No third-party integrations of any kind — no Google services, no
  Notion, no GitHub integration, no calendar integration, no email integration, no Stripe.
- No Redis. No Docker requirement. No Kubernetes. No microservices.
- No dedicated vector database. No cloud dependencies.
- **Everything works locally**, fully offline except for LLM calls (and degrades
  gracefully when offline).
- The complexity must come from software architecture, intelligence, algorithms,
  reasoning, UI, and data relationships — never from wiring external services.

## Core philosophy

The AI does not wait for prompts. It continuously answers: **"What should the user do next?"**

Every decision maximizes: learning, business growth, wealth, health, execution, leverage,
focus, and long-term goals.

The system detects: opportunities, bottlenecks, hidden risks, wasted effort, decision
fatigue, energy crashes, business weaknesses, customer opportunities, learning gaps,
forgotten knowledge, and patterns invisible to humans.

**The software becomes more intelligent every day.**

## Product vision

Everything the user does becomes connected: goals, projects, tasks, calendar, books,
articles, ideas, notes, meetings, clients, emails, research, businesses, finances, health,
habits, knowledge, learning. Everything forms one intelligent graph. Nothing exists in
isolation.

## The ten major modules

1. **Cognitive Operating System** — continuously estimate executive function, attention,
   working memory, long-term memory, decision fatigue, stress, deep-work capacity, mental
   energy, creativity, learning speed, focus, motivation, confidence, burnout risk, sleep
   recovery, knowledge retention, pattern recognition, and goal alignment. Models update
   automatically.

2. **Business Brain** — the AI acts as an executive team (CEO, COO, CMO, CTO, CFO, PM,
   Sales Director, Marketing Strategist, Growth Engineer, Business Analyst). Tracks
   revenue, expenses, profit, cash flow, runway, KPIs, funnels, marketing, SEO, ads,
   content, sales, leads, clients, retention, churn, pricing, competitors, market trends,
   risks, and opportunities. Every day it recommends the highest-ROI action, the
   highest-leverage decision, the highest-priority task, the biggest bottleneck, and the
   biggest opportunity.

3. **Execution Engine** — goals automatically become projects, milestones, tasks,
   dependencies, deadlines, priorities, estimated effort, risk scores, expected impact,
   and progress tracking.

4. **Knowledge Graph** — every object is a node (books, videos, notes, research, emails,
   people, projects, companies, ideas, tasks, habits, documents, articles). Everything
   links. Semantic search, relationship visualization, knowledge discovery, automatic
   summaries, context awareness.

5. **Learning Engine** — track what the user knows, what they forget, weak/strong
   concepts, learning velocity. Auto-generate flashcards, quizzes, review schedules,
   reading recommendations, learning paths.

6. **Health Optimization** — track sleep, exercise, nutrition, recovery, mood, stress,
   productivity, supplements, biomarkers, energy. Generate predictions and optimization
   suggestions.

7. **Decision Intelligence** — every decision carries expected value, opportunity cost,
   risk score, confidence score, ROI, time cost, financial impact, probability of success,
   and long-term effect.

8. **AI Memory** — the AI remembers projects, business context, goals, ideas, preferences,
   past decisions, previous conversations, documents, research, failures, and successes.
   Everything is searchable memory.

9. **AI Agent System** — specialized agents: Planner, Researcher, Writer, Developer, CEO,
   Marketing Advisor, Financial Analyst, Health Coach, Learning Coach, Strategy Consultant,
   Automation Engineer, Knowledge Curator. Agents reason independently, collaborate, share
   memory and context, and delegate work.

10. **Autonomous Intelligence** — proactively generate: Morning Briefing, Evening Review,
    Weekly/Monthly/Quarterly/Annual Reviews, Business Review, Learning Report, Health
    Report, Financial Report, Risk Report, Opportunity Report.

## AI requirements

Every entity automatically receives: summary, relationships, importance score, priority
score, confidence score, risk score, embeddings, semantic search, predictions,
recommendations, suggested actions, historical timeline, and future forecast. The
application feels intelligent everywhere.

## Technical requirements (local-first stack)

Next.js · React · TypeScript · TailwindCSS · shadcn/ui · Motion · Prisma · **SQLite** ·
custom persistent job system · custom agent runtime · Anthropic/OpenAI **chat API as the
single external dependency** · Turborepo · local authentication · background jobs ·
streaming · realtime updates · structured logging · built-in observability · caching ·
rate limiting · testing.

An earlier stack draft named PostgreSQL, Redis, a vector database, LangGraph, Docker, and
cloud deployment. The binding constraints above supersede it — see
`00-foundational-decisions.md` for what replaces each piece and why.

## Architecture mandates

Design for a 10+ year lifespan. Domain-Driven Design, feature-first architecture, CQRS,
repository pattern, dependency injection, service layer, event bus, plugin architecture,
workflow engine, state machines, background workers, message queue, scalable APIs, strict
typing, reusable UI system. Microservice-ready boundaries **without premature
decomposition**. Every module independently extensible.

## Database mandates

Normalized relational database, plus: vector indexes, knowledge graph, embeddings, event
store, audit logs, analytics warehouse, memory storage, recommendation engine.

## UX mandates

Design inspired by Apple, Linear, Notion, Arc Browser, Vercel, Raycast, Bloomberg
Terminal. Dark mode, glassmorphism, beautiful animations, keyboard-first, command palette,
dock, sidebar, responsive, fast, minimal, professional, accessible, premium quality.

## Development process

1. Product vision → 2. Architecture → 3. Database design → 4. AI architecture →
5. Agent architecture → 6. API design → 7. UI system → 8. Roadmap →
9. Implement one feature at a time.

Never skip planning. Never sacrifice architecture for speed. Explain trade-offs on every
architectural decision. Prefer maintainability, extensibility, and clarity over
cleverness. Assume millions of users eventually. Production-quality code only. This is a
20-year company, not a weekend hackathon.

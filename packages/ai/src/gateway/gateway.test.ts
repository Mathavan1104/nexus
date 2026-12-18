import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { createDb, type NexusDb } from '@nexus/db'
import { ModelGateway, type GatewayConfig } from './gateway.ts'
import type { AdapterCall, AdapterResult, AdapterStreamEvent, ProviderAdapter } from './types.ts'

/**
 * ModelGateway tests (CONTRACTS C7, doc 04 §2).
 *
 * This is the single place NEXUS touches the network and the single place money is
 * spent, so it gets a real database and a fake provider — never the reverse. A mocked
 * database would prove nothing about the reservation protocol, which is entirely a
 * statement about what is committed and when.
 */

const DB_PATH = 'test-gateway.db'
const WS = 'ws_gateway'
const dbPackage = resolve(import.meta.dirname, '../../../db')

let db: NexusDb

/** Records every call so tests can assert the gateway did (or did not) reach a provider. */
class FakeAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const
  readonly supportsNativeStructuredOutput = true
  readonly calls: AdapterCall[] = []

  #replies: string[]
  #failWith: Error | null = null

  constructor(replies: string[] = ['ok']) {
    this.#replies = replies
  }

  failNext(error: Error): void {
    this.#failWith = error
  }

  async complete(call: AdapterCall): Promise<AdapterResult> {
    this.calls.push(call)
    if (this.#failWith) {
      const error = this.#failWith
      this.#failWith = null
      throw error
    }
    const text = this.#replies.length > 1 ? (this.#replies.shift() ?? 'ok') : (this.#replies[0] ?? 'ok')
    return { text, inputTokens: 100, outputTokens: 50, stopReason: 'end_turn' }
  }

  // eslint-disable-next-line require-yield -- streaming is not under test here
  async *stream(): AsyncIterable<AdapterStreamEvent> {
    throw new Error('streaming not used in these tests')
  }
}

const tier = (model: string) => ({
  providerId: 'anthropic' as const,
  model,
  maxOutputTokens: 1024,
  endpoint: 'https://fake.invalid',
  local: false,
})

const config = (overrides: Partial<GatewayConfig> = {}): GatewayConfig => ({
  tiers: { reasoning: tier('big'), standard: tier('mid'), fast: tier('small') },
  defaultCapMicroUsd: 1_000_000, // $1.00
  persistPayloads: false,
  ...overrides,
})

const request = (feature = 'enrich.summary', inputs: Record<string, string> = { topic: 'runway' }) => ({
  workspaceId: WS,
  feature: feature as never,
  prompt: {
    // promptKey + version are part of the cache key by design: shipping a new prompt
    // version invalidates its cache automatically, with no manual flush to forget.
    promptKey: 'test.prompt',
    version: 1,
    system: null,
    messages: [{ role: 'user' as const, content: 'hello' }],
    inputs,
  },
})

const modelCalls = () =>
  db.sqlite
    .prepare('SELECT status, estMicroUsd, costMicroUsd, feature, day FROM model_call ORDER BY createdAt')
    .all() as { status: string; estMicroUsd: number; costMicroUsd: number; feature: string; day: string }[]

beforeEach(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${DB_PATH}${suffix}`
    if (existsSync(f)) rmSync(f)
  }
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: dbPackage,
    env: { ...process.env, NEXUS_DB_PATH: resolve(DB_PATH) },
    stdio: 'pipe',
  })
  db = createDb({ filename: DB_PATH })
})

afterEach(async () => {
  await db.close()
})

// ---------------------------------------------------------------------------
describe('the reservation protocol (CONTRACTS C7)', () => {
  it('reserves before calling the provider and reconciles the actual cost after', async () => {
    const adapter = new FakeAdapter()
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const result = await g.complete(request())
    expect(result.ok).toBe(true)

    const calls = modelCalls()
    expect(calls).toHaveLength(1)
    // Reconciled: the row is no longer 'reserved', and the actual cost replaced the
    // estimate. A row stuck at 'reserved' would mean budget burned for nothing.
    expect(calls[0]?.status).toBe('ok')
    expect(calls[0]?.estMicroUsd).toBeGreaterThan(0)
    expect(adapter.calls).toHaveLength(1)
  })

  it('partitions spend by day and feature, so one feature cannot starve another', async () => {
    const g = new ModelGateway({ db, adapters: { anthropic: new FakeAdapter() }, config: config() })
    await g.complete(request('enrich.summary'))

    const calls = modelCalls()
    expect(calls[0]?.feature).toBe('enrich.summary')
    // A stored day key, not one derived at read time: deriving it makes the hot budget
    // index non-sargable and breaks across DST boundaries.
    expect(calls[0]?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    const budget = db.sqlite
      .prepare('SELECT day, feature, spentMicroUsd FROM model_budget')
      .all() as { day: string; feature: string; spentMicroUsd: number }[]
    expect(budget.length).toBeGreaterThan(0)
    expect(budget[0]?.spentMicroUsd).toBeGreaterThan(0)
  })

  it('refuses the call once the cap is exhausted, and never reaches the provider', async () => {
    const adapter = new FakeAdapter()
    // A cap so small the first estimate exceeds it.
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config({ defaultCapMicroUsd: 1 }) })

    const result = await g.complete(request())
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('BUDGET_EXCEEDED')

    // The point of reserving *before* the network call: an over-budget request costs
    // nothing, rather than being discovered after the money is already spent.
    expect(adapter.calls).toHaveLength(0)
  })

  it('does not leave a reservation behind when the provider fails', async () => {
    const adapter = new FakeAdapter()
    adapter.failNext(new Error('connection reset'))
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const result = await g.complete(request())
    expect(result.ok).toBe(false)

    // Reconciled to 'error', not abandoned at 'reserved'. Otherwise a flaky network
    // would silently consume the day's budget without producing a single answer.
    const calls = modelCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.status).not.toBe('reserved')
  })
})

// ---------------------------------------------------------------------------
describe('offline behaviour (ADR-019: the floor must always be reachable)', () => {
  it('fails closed with OFFLINE rather than hanging, and never calls out', async () => {
    const adapter = new FakeAdapter()
    const g = new ModelGateway({
      db,
      adapters: { anthropic: adapter },
      config: config({ offline: true }),
    })

    const result = await g.complete(request())
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.kind).toBe('OFFLINE')
      // Callers switch on the shared taxonomy; the gateway's own kind is the finer detail.
      expect(result.error.code).toBe('OFFLINE_DEGRADED')
    }
    expect(adapter.calls).toHaveLength(0)
  })

  it('reports health honestly so the UI can badge degradation', async () => {
    const g = new ModelGateway({
      db,
      adapters: { anthropic: new FakeAdapter() },
      config: config({ offline: true }),
    })
    const health = await g.health(WS)
    expect(health.online).toBe(false)
    expect(health.budgetRemainingMicroUsd).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
describe('structured output (ADR-003: no unvalidated model output reaches the domain)', () => {
  const schema = z.object({ title: z.string(), score: z.number() })

  it('parses a valid reply', async () => {
    const adapter = new FakeAdapter([JSON.stringify({ title: 'Runway', score: 82 })])
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const result = await g.generateObject(request(), schema)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value.value).toEqual({ title: 'Runway', score: 82 })
  })

  it('repairs a malformed reply by re-prompting, then succeeds', async () => {
    const adapter = new FakeAdapter([
      'not json at all',
      JSON.stringify({ title: 'Runway', score: 82 }),
    ])
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const result = await g.generateObject(request(), schema, { maxRepairAttempts: 2 })
    expect(result.ok).toBe(true)
    expect(adapter.calls.length).toBeGreaterThan(1)
  })

  it('gives up with SCHEMA_MISMATCH rather than handing the domain a bad shape', async () => {
    const adapter = new FakeAdapter(['still not json'])
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const result = await g.generateObject(request(), schema, { maxRepairAttempts: 1 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.kind).toBe('SCHEMA_MISMATCH')
    // The caller falls back to its algorithmic floor — strictly better than a shape that
    // gets misread three layers later.
  })
})

// ---------------------------------------------------------------------------
describe('response cache', () => {
  it('serves an identical request without a second provider call', async () => {
    const adapter = new FakeAdapter()
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    const first = await g.complete(request())
    const second = await g.complete(request())

    expect(first.ok && second.ok).toBe(true)
    if (second.ok) expect(second.value.meta.cached).toBe(true)
    // Identical enrichment of an unchanged entity must never pay twice.
    expect(adapter.calls).toHaveLength(1)
  })

  it('bypasses the cache when asked', async () => {
    const adapter = new FakeAdapter()
    const g = new ModelGateway({ db, adapters: { anthropic: adapter }, config: config() })

    await g.complete(request())
    await g.complete({ ...request(), cache: { mode: 'bypass' } })
    expect(adapter.calls).toHaveLength(2)
  })
})

// ---------------------------------------------------------------------------
describe('unknown provider', () => {
  it('fails as a provider error rather than throwing into the caller', async () => {
    const g = new ModelGateway({
      db,
      adapters: {}, // nothing registered
      config: config(),
    })
    const result = await g.complete(request())
    expect(result.ok).toBe(false)
  })
})

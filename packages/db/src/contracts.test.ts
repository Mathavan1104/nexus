import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { newId } from '@nexus/core/ids'
import { createDb, type NexusDb } from './client.ts'

/**
 * Conformance tests for the CONTRACTS invariants that schema part 2 encodes.
 *
 * Eight bounded contexts were transcribed in parallel, which is fast but makes drift the
 * obvious failure mode: each agent saw its own section of doc 03 and could quietly
 * reintroduce a vocabulary the contracts had already settled. These tests assert the
 * settled answers directly against the built database, so a future edit that regresses
 * one fails here instead of six months into implementation.
 */

const TEST_DB = 'test-contracts.db'
const WS = 'ws_contracts'
let db: NexusDb

beforeAll(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    const f = `${TEST_DB}${suffix}`
    if (existsSync(f)) rmSync(f)
  }
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    env: { ...process.env, NEXUS_DB_PATH: `./${TEST_DB}` },
    stdio: 'pipe',
  })
  db = createDb({ filename: TEST_DB })
})

afterAll(async () => {
  await db.close()
})

const columnsOf = (table: string) =>
  Object.fromEntries(
    (db.sqlite.pragma(`table_info(${table})`) as { name: string; type: string; notnull: number }[]).map(
      (c) => [c.name, c],
    ),
  )

const tableExists = (name: string) =>
  db.sqlite
    .prepare(`SELECT COUNT(*) c FROM sqlite_master WHERE type IN ('table','view') AND name = ?`)
    .get(name) as { c: number }

// ---------------------------------------------------------------------------
describe('C2 · money units', () => {
  it('business money is integer minor units paired with a currency', () => {
    for (const [table, amount] of [
      ['deal', 'valueMinor'],
      ['invoice', 'amountMinor'],
      ['entry', 'amountMinor'],
      ['offer', 'priceMinor'],
    ] as const) {
      const cols = columnsOf(table)
      expect(cols[amount], `${table}.${amount} missing`).toBeDefined()
      expect(cols[amount]!.type, `${table}.${amount} must be INTEGER`).toBe('INTEGER')
      expect(cols['currency'], `${table} needs an explicit currency`).toBeDefined()
    }
  })

  it('has no cents-denominated money columns anywhere', () => {
    // "cents" only works for 2-decimal currencies, and a runway computed across mixed
    // currencies without an explicit code is silently wrong.
    const offenders = (
      db.sqlite
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as { name: string }[]
    ).flatMap((t) =>
      Object.keys(columnsOf(t.name))
        .filter((c) => /cents$/i.test(c))
        .map((c) => `${t.name}.${c}`),
    )
    expect(offenders).toEqual([])
  })

  it('LLM cost is micro-USD integers, never cents or floats', () => {
    const cols = columnsOf('model_call')
    expect(cols['costMicroUsd']?.type).toBe('INTEGER')
    expect(cols['estMicroUsd']?.type).toBe('INTEGER')
    expect(columnsOf('model_budget')['spentMicroUsd']?.type).toBe('INTEGER')
  })
})

// ---------------------------------------------------------------------------
describe('C4 · FSM state vocabularies are unstorable when wrong', () => {
  const cases: { table: string; column: string; valid: string; invalid: string; insert: string }[] = [
    {
      table: 'task',
      column: 'status',
      valid: 'blocked',
      invalid: 'in_progress',
      insert: `INSERT INTO task (id, workspaceId, status, version, priorityScore, createdAt, updatedAt) VALUES (?,?,?,0,0,?,?)`,
    },
    {
      table: 'goal',
      column: 'status',
      valid: 'abandoned',
      invalid: 'dropped',
      insert: `INSERT INTO goal (id, workspaceId, status, version, horizon, createdAt, updatedAt) VALUES (?,?,?,0,'year',?,?)`,
    },
    {
      table: 'project',
      column: 'status',
      valid: 'proposed',
      invalid: 'draft',
      insert: `INSERT INTO project (id, workspaceId, status, version, createdAt, updatedAt) VALUES (?,?,?,0,?,?)`,
    },
  ]

  for (const c of cases) {
    it(`${c.table}.${c.column} accepts '${c.valid}' and rejects '${c.invalid}'`, () => {
      const mk = (status: string) => {
        const nodeId = newId()
        db.sqlite
          .prepare(
            `INSERT INTO node (id, workspaceId, type, title, importance, lastTouchedAt, version, createdAt, updatedAt)
             VALUES (?,?,?,?,0,?,0,?,?)`,
          )
          .run(nodeId, WS, c.table, `probe ${status}`, Date.now(), Date.now(), Date.now())
        return () =>
          db.sqlite.prepare(c.insert).run(nodeId, WS, status, Date.now(), Date.now())
      }
      expect(mk(c.valid)).not.toThrow()
      expect(mk(c.invalid)).toThrow(new RegExp(`invalid ${c.table}.${c.column}`))
    })
  }

  it('job status uses quarantined/cancelled and has no "claimed" state', () => {
    // The atomic claim (UPDATE ... RETURNING) goes pending→running in one statement, so
    // 'claimed' is never observable and must not be storable.
    const insert = (status: string) => () =>
      db.sqlite
        .prepare(
          `INSERT INTO job (id, workspaceId, type, payloadJson, status, priority, runAt, attempts, maxAttempts, timeoutMs, createdAt, updatedAt)
           VALUES (?,?,'t','{}',?,0,?,0,5,120000,?,?)`,
        )
        .run(newId(), WS, status, Date.now(), Date.now(), Date.now())

    expect(insert('quarantined')).not.toThrow()
    expect(insert('cancelled')).not.toThrow()
    expect(insert('claimed')).toThrow(/invalid job.status/)
    expect(insert('dead')).toThrow(/invalid job.status/)
  })

  it('deal is the pipeline entity — there is no lead table', () => {
    expect(tableExists('deal').c).toBe(1)
    expect(tableExists('lead').c).toBe(0)
  })

  it('there is one entry ledger, not split revenue/expense tables', () => {
    expect(tableExists('entry').c).toBe(1)
    expect(tableExists('revenue_entry').c).toBe(0)
    expect(tableExists('expense_entry').c).toBe(0)
  })
})

// ---------------------------------------------------------------------------
describe('C6 · the score contract is reproducible', () => {
  it('insight_score is keyed per (entity, kind) with a NOT NULL input snapshot', () => {
    const cols = columnsOf('insight_score')
    expect(cols['inputSnapshot']).toBeDefined()
    // A hash reproduces nothing. ADR-019 requires the snapshot itself, always present.
    expect(cols['inputSnapshot']!.notnull).toBe(1)
    expect(cols['floorValue']).toBeDefined()
    expect(cols['algorithm']).toBeDefined()

    const idx = db.sqlite.pragma('index_list(insight_score)') as { unique: number; name: string }[]
    const uniques = idx
      .filter((i) => i.unique === 1)
      .map((i) => (db.sqlite.pragma(`index_info(${i.name})`) as { name: string }[]).map((c) => c.name))
    expect(uniques).toContainEqual(['entityId', 'kind'])
  })

  it('rejects an LLM refinement beyond the ±15 ADR-019 bound', () => {
    const write = (delta: number) => () =>
      db.sqlite
        .prepare(
          `INSERT INTO insight_score (id, workspaceId, entityId, entityType, kind, floorValue, refinedValue, delta, algorithm, inputSnapshot, inputsHash, computedAt)
           VALUES (?,?,?,'task','priority',50,?,?, 'priority@1','{"D":1}','h',?)`,
        )
        .run(newId(), WS, newId(), 50 + delta, delta, Date.now())

    expect(write(12)).not.toThrow()
    // A model must not be able to overrule the deterministic floor.
    expect(write(40)).toThrow(/exceeds the \+\/-15 ADR-019 bound/)
    expect(write(-40)).toThrow(/exceeds the \+\/-15 ADR-019 bound/)
  })
})

// ---------------------------------------------------------------------------
describe('C7 · budget reservation protocol', () => {
  it('model_call supports the reserved state and is partitioned by day+feature', () => {
    const cols = columnsOf('model_call')
    expect(cols['day']).toBeDefined()
    expect(cols['feature']).toBeDefined()

    const ok = () =>
      db.sqlite
        .prepare(
          `INSERT INTO model_call (id, workspaceId, day, feature, tier, provider, model, inputTokens, outputTokens, estMicroUsd, costMicroUsd, cacheHit, status, createdAt)
           VALUES (?,?,'2026-07-20','briefing.morning','reasoning','anthropic','m',0,0,2100,0,0,'reserved',?)`,
        )
        .run(newId(), WS, Date.now())
    expect(ok).not.toThrow()

    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO model_call (id, workspaceId, day, feature, tier, provider, model, inputTokens, outputTokens, estMicroUsd, costMicroUsd, cacheHit, status, createdAt)
           VALUES (?,?,'2026-07-20','chat','fast','anthropic','m',0,0,0,0,0,'pending',?)`,
        )
        .run(newId(), WS, Date.now()),
    ).toThrow(/invalid model_call.status/)
  })

  it('has a model_budget counter and no spend_ledger', () => {
    expect(tableExists('model_budget').c).toBe(1)
    // Three mechanisms were specified across docs; C7 settled on the reservation
    // protocol, so the rejected third must not exist.
    expect(tableExists('spend_ledger').c).toBe(0)
  })
})

// ---------------------------------------------------------------------------
describe('C9 · SRS grading is 0-3', () => {
  it('rejects grade 4 and 5 — the scale that would reset every correct card', () => {
    const cardId = newId()
    db.sqlite
      .prepare(
        `INSERT INTO flashcard (id, workspaceId, front, back, status, stability, difficulty,
                                intervalDays, reps, lapses, createdAt, updatedAt)
         VALUES (?,?,'q','a','active',1,0.3,0,0,0,?,?)`,
      )
      .run(cardId, WS, Date.now(), Date.now())

    const write = (grade: number) => () =>
      db.sqlite
        .prepare(
          `INSERT INTO review_log (id, workspaceId, flashcardId, reviewedAt, grade, answerMs,
                                   intervalBeforeDays, intervalAfterDays,
                                   stabilityBefore, stabilityAfter, difficultyBefore, difficultyAfter)
           VALUES (?,?,?,?,?,1000,1,2.5,1,2.5,0.3,0.3)`,
        )
        .run(newId(), WS, cardId, Date.now(), grade)

    expect(write(0)).not.toThrow()
    expect(write(3)).not.toThrow()
    // Under a 0-3 scale, SM-2's `grade >= 3` pass test scores "good" (2) as a lapse.
    expect(write(5)).toThrow(/grade must be 0-3/)
    expect(write(-1)).toThrow(/grade must be 0-3/)
  })

  it('flashcards carry FSRS stability/difficulty, not SM-2 ease', () => {
    const cols = columnsOf('flashcard')
    expect(cols['stability']).toBeDefined()
    expect(cols['difficulty']).toBeDefined()
    expect(cols['easeFactor']).toBeUndefined()
  })

  it('review_log records before/after FSRS state, so a schedule can be reconstructed', () => {
    // The audit trail has to capture what the scheduler actually did. Recording only the
    // grade would make a mis-scheduled card impossible to explain after the fact.
    const cols = columnsOf('review_log')
    for (const c of ['stabilityBefore', 'stabilityAfter', 'difficultyBefore', 'difficultyAfter']) {
      expect(cols[c], `review_log.${c} missing`).toBeDefined()
    }
    expect(cols['easeBefore']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
describe('C10 · notifications carry a monotonic cursor', () => {
  it('notification.id is INTEGER autoincrement with channel and payloadJson', () => {
    const cols = columnsOf('notification')
    expect(cols['id']!.type).toBe('INTEGER')
    expect(cols['channel']).toBeDefined()
    expect(cols['payloadJson']).toBeDefined()
  })

  it('assigns strictly increasing ids so Last-Event-ID replay works', () => {
    const insert = db.sqlite.prepare(
      `INSERT INTO notification (workspaceId, channel, type, payloadJson, createdAt)
       VALUES (?,?,?,?,?) RETURNING id`,
    )
    const a = insert.get(WS, `ws:${WS}:feed`, 'briefing_ready', '{}', Date.now()) as { id: number }
    const b = insert.get(WS, `ws:${WS}:feed`, 'agent_step', '{}', Date.now()) as { id: number }
    expect(b.id).toBeGreaterThan(a.id)

    const replayed = db.sqlite
      .prepare('SELECT id FROM notification WHERE channel = ? AND id > ? ORDER BY id')
      .all(`ws:${WS}:feed`, a.id) as { id: number }[]
    expect(replayed.map((r) => r.id)).toEqual([b.id])
  })
})

// ---------------------------------------------------------------------------
describe('C11 · kernel tables exist', () => {
  it('has every kernel table the runtime depends on', () => {
    for (const t of [
      'secret',
      'secret_grant',
      'engine_heartbeat',
      'app_meta',
      'job_run',
      'agent_step',
      'approval_request',
      'effect_journal',
    ]) {
      expect(tableExists(t).c, `${t} missing`).toBe(1)
    }
  })

  it('enforces the engine_heartbeat singleton', () => {
    expect(() =>
      db.sqlite
        .prepare(
          `INSERT INTO engine_heartbeat (id, pid, bootedAt, beatAt, ephemeralPubKey, version)
           VALUES (2, 1, ?, ?, 'k', '0.0.0')`,
        )
        .run(Date.now(), Date.now()),
    ).toThrow(/single-row table/)
  })
})

// ---------------------------------------------------------------------------
describe('agent runtime storage (doc 05)', () => {
  it('agent_run carries the subagent-tree and resume fields Cortex needs', () => {
    const cols = columnsOf('agent_run')
    for (const c of ['graphName', 'graphVersion', 'parentRunId', 'depth', 'spentJson', 'resumeCount']) {
      expect(cols[c], `agent_run.${c} missing`).toBeDefined()
    }
  })

  it('effect_journal is keyed to dedupe on resume', () => {
    const idx = db.sqlite.pragma('index_list(effect_journal)') as { unique: number; name: string }[]
    const uniques = idx
      .filter((i) => i.unique === 1)
      .map((i) => (db.sqlite.pragma(`index_info(${i.name})`) as { name: string }[]).map((c) => c.name))
    // Without this key, a resumed run replays committed side effects.
    expect(uniques).toContainEqual(['runId', 'stepIndex'])
  })
})

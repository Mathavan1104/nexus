import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  EVENT_CATALOG,
  EVENT_NAMES,
  catalogEntry,
  isEventName,
  schemaFor,
  type CatalogEntry,
  type EventName,
  type PayloadOf,
} from './catalog.ts'
import { EVENT_CONTEXTS, EVENT_NAME_PATTERN, parseEventName } from './name.ts'

// Widened on purpose: `Object.values` of the catalog is a 50-member union of distinct
// `EventSpec` types, and calling a method on a union that wide is a typecheck coin-flip.
const entries: readonly (CatalogEntry & { readonly example: unknown })[] =
  Object.values(EVENT_CATALOG)

describe('event name grammar (CONTRACTS C5)', () => {
  it('every catalog name matches context.entity.verb_past@version', () => {
    // The blocking assertion C5 asks for: one regex, the whole catalog. Doc 02 §7 shipped
    // three two-segment names (`decision.decided`, `memory.written`, `memory.corrected`)
    // that this would have caught; they carry an entity segment here.
    const offenders = EVENT_NAMES.filter((name) => !EVENT_NAME_PATTERN.test(name))
    expect(offenders).toEqual([])
  })

  it('every catalog name uses a context C5 sanctions', () => {
    const contexts = new Set(
      EVENT_NAMES.map((name) => {
        const parsed = parseEventName(name)
        return parsed.ok ? parsed.value.context : '<unparseable>'
      }),
    )
    for (const context of contexts) {
      expect(EVENT_CONTEXTS).toContain(context)
    }
  })

  it('rejects the pre-C5 names doc 06 §8 originally registered', () => {
    // Each dropped the context segment. If the grammar ever loosens enough to accept
    // these again, the two catalogs C5 merged would be free to diverge once more.
    for (const bad of ['capture.created@1', 'review.answered@1', 'recommendation.feedback@1']) {
      expect(EVENT_NAME_PATTERN.test(bad)).toBe(false)
      expect(isEventName(bad)).toBe(false)
    }
  })

  it('rejects a missing, non-integer, or zeroth version', () => {
    expect(EVENT_NAME_PATTERN.test('execution.task.completed')).toBe(false)
    expect(EVENT_NAME_PATTERN.test('execution.task.completed@1.5')).toBe(false)
    expect(EVENT_NAME_PATTERN.test('execution.task.completed@0')).toBe(false)
    expect(EVENT_NAME_PATTERN.test('execution.task.Completed@1')).toBe(false)
  })

  it('parses a name into its parts', () => {
    const parsed = parseEventName('insights.review_cycle.completed@1')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value).toEqual({
      context: 'insights',
      entity: 'review_cycle',
      verb: 'completed',
      version: 1,
    })
  })

  it('reports a bad name as a typed failure rather than throwing', () => {
    const parsed = parseEventName('nonsense')
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.error.code).toBe('VALIDATION_FAILED')
  })
})

describe('catalog integrity', () => {
  it('derives each entry version from its own name, so the two cannot drift', () => {
    for (const entry of entries) {
      const parsed = parseEventName(entry.name)
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) continue
      expect(entry.version).toBe(parsed.value.version)
    }
  })

  it('keys the catalog by the entry name (a copy-paste key would silently misroute)', () => {
    for (const [key, entry] of Object.entries(EVENT_CATALOG)) {
      expect(entry.name).toBe(key)
    }
  })

  it('every entry parses its own example payload', () => {
    for (const entry of entries) {
      const result = entry.schema.safeParse(entry.example)
      expect(result.success, `${entry.name}: ${JSON.stringify(result)}`).toBe(true)
    }
  })

  it('transcribes doc 02 §7 in full plus the two events C5 mandates', () => {
    // 48 from doc 02 §7, plus `capture.item.created@1` and
    // `insights.recommendation.feedback_given@1`, which C5 names explicitly and 02's table
    // omits. A drop in this number means a transcription was lost in an edit.
    expect(EVENT_NAMES).toHaveLength(50)
    expect(isEventName('capture.item.created@1')).toBe(true)
    expect(isEventName('insights.recommendation.feedback_given@1')).toBe(true)
  })

  it('keeps the seven per-verb task events C5 refused to collapse', () => {
    // C5 rejected doc 06 §8's single `task.transitioned@2` carrying {from,to,cause}:
    // consumers subscribe to meaning, and the enrichment job must not wake for every
    // backlog→planned edit.
    for (const verb of [
      'created',
      'planned',
      'started',
      'completed',
      'blocked',
      'unblocked',
      'dropped',
    ]) {
      expect(isEventName(`execution.task.${verb}@1`)).toBe(true)
    }
    expect(isEventName('execution.task.transitioned@2')).toBe(false)
  })

  it('exposes names sorted, so hashes and registries iterate deterministically', () => {
    expect([...EVENT_NAMES]).toEqual([...EVENT_NAMES].sort())
  })
})

describe('payload contracts that CONTRACTS settles', () => {
  it('grades reviews 0-3, not 0-5 (C9)', () => {
    const schema = schemaFor('learning.review.answered@1')
    const base = { cardId: 'aq3m8xk2p9v4t7n1c5j6b0zd', conceptNodeId: 'bq3m8xk2p9v4t7n1c5j6b0zd' }
    // A 0-5 schema would accept 4 and 5, and SM-2's `>= 3` pass rule would then have
    // scored a "good" (2) answer as a lapse — resetting the card and silently destroying
    // the review schedule. This assertion is the guard on that.
    expect(schema.safeParse({ ...base, grade: 3, newIntervalDays: 4 }).success).toBe(true)
    expect(schema.safeParse({ ...base, grade: 4, newIntervalDays: 4 }).success).toBe(false)
    expect(schema.safeParse({ ...base, grade: -1, newIntervalDays: 4 }).success).toBe(false)
  })

  it('prices agent runs in integer micro-USD, never microcents or floats (C2)', () => {
    const schema = schemaFor('agents.run.completed@1')
    const base = {
      runId: 'cq3m8xk2p9v4t7n1c5j6b0zd',
      agentKey: 'planner',
      steps: 3,
      tokens: 100,
      outputRef: null,
    }
    expect(schema.safeParse({ ...base, costMicroUsd: 2100 }).success).toBe(true)
    // A fractional cost is the tell that someone divided by 1_000_000 somewhere.
    expect(schema.safeParse({ ...base, costMicroUsd: 0.0021 }).success).toBe(false)
    expect(schema.safeParse({ ...base, costMicrocents: 21 }).success).toBe(false)
  })

  it('refuses an amount without a currency (C2)', () => {
    const schema = schemaFor('business.invoice.paid@1')
    const base = {
      invoiceId: 'dq3m8xk2p9v4t7n1c5j6b0zd',
      clientId: 'eq3m8xk2p9v4t7n1c5j6b0zd',
      amountMinor: 250_000,
      daysOutstanding: 3,
    }
    expect(schema.safeParse(base).success).toBe(false)
    expect(schema.safeParse({ ...base, currency: 'usd' }).success).toBe(false)
    expect(schema.safeParse({ ...base, currency: 'USD' }).success).toBe(true)
  })

  it('accepts only the nine canonical edge kinds (C3)', () => {
    const schema = schemaFor('knowledge.edge.proposed@1')
    const base = {
      edgeId: 'fq3m8xk2p9v4t7n1c5j6b0zd',
      srcId: 'gq3m8xk2p9v4t7n1c5j6b0zd',
      dstId: 'hq3m8xk2p9v4t7n1c5j6b0zd',
      method: 'similarity',
      score: 0.4,
    }
    expect(schema.safeParse({ ...base, kind: 'similar_to' }).success).toBe(true)
    // The renamed pre-C3 vocabulary must not slip back in through an event payload.
    expect(schema.safeParse({ ...base, kind: 'belongs_to' }).success).toBe(false)
    expect(schema.safeParse({ ...base, kind: 'relates_to' }).success).toBe(false)
  })

  it('rejects a ulid where an id belongs (C1)', () => {
    // The verified defect C1 records: `z.string().ulid()` rejects every live cuid2. The
    // inverse has to hold too, or a producer could write an id nothing can resolve.
    const schema = schemaFor('knowledge.node.archived@1')
    expect(schema.safeParse({ nodeId: '01HQ8Z5J3K4M5N6P7Q8R9S0TAB' }).success).toBe(false)
    expect(schema.safeParse({ nodeId: 'iq3m8xk2p9v4t7n1c5j6b0zd' }).success).toBe(true)
  })

  it('lets a goal be activated on any horizon the schema can store', () => {
    const schema = schemaFor('execution.goal.activated@1')
    const goalId = 'jq3m8xk2p9v4t7n1c5j6b0zd'
    // Doc 02 §7 listed quarter|year only; `Goal.horizon` also stores long_term, and an
    // event that cannot be emitted would roll back the domain write it shares a
    // transaction with (ADR-006).
    for (const horizon of ['quarter', 'year', 'long_term']) {
      expect(schema.safeParse({ goalId, horizon }).success).toBe(true)
    }
    expect(schema.safeParse({ goalId, horizon: 'decade' }).success).toBe(false)
  })

  it('models absent scalars as null, not as a missing key', () => {
    // Payloads round-trip through JSON.stringify into event_store.payload_json, which
    // drops undefined-valued keys. `null` survives; an optional field would not.
    const schema = schemaFor('execution.task.dropped@1')
    const taskId = 'kq3m8xk2p9v4t7n1c5j6b0zd'
    expect(schema.safeParse({ taskId, reason: null }).success).toBe(true)
    expect(schema.safeParse({ taskId }).success).toBe(false)

    const roundTripped: unknown = JSON.parse(JSON.stringify({ taskId, reason: null }))
    expect(schema.safeParse(roundTripped).success).toBe(true)
  })
})

describe('typed access', () => {
  it('gives a subscriber the payload type for the exact name it asked for', () => {
    // The compile-time half of the contract. If `PayloadOf` ever widened to a union of
    // every payload, this assignment would stop typechecking.
    const payload: PayloadOf<'execution.task.completed@1'> = {
      taskId: 'lq3m8xk2p9v4t7n1c5j6b0zd',
      projectId: null,
      goalIds: [],
      completedAt: '2026-01-15T09:30:00.000Z',
      activeSessionId: null,
    }
    expect(payload.goalIds).toEqual([])

    const entry = catalogEntry('execution.task.completed@1')
    expect(entry.schema.safeParse(payload).success).toBe(true)
  })

  it('narrows an unknown string before it can be used as a name', () => {
    const fromDatabase: string = 'execution.task.completed@1'
    expect(isEventName(fromDatabase)).toBe(true)
    if (!isEventName(fromDatabase)) return
    const name: EventName = fromDatabase
    expect(catalogEntry(name).version).toBe(1)
  })

  it('treats a well-formed but unregistered name as unknown', () => {
    // Grammar and membership are different questions. A name from a newer build parses
    // fine and still has no entry here — that is the skew case doc 06 §9.3 handles.
    expect(EVENT_NAME_PATTERN.test('execution.task.postponed@1')).toBe(true)
    expect(isEventName('execution.task.postponed@1')).toBe(false)
  })

  it('holds only Zod schemas, so every payload has a boundary check (ADR-003)', () => {
    for (const entry of entries) {
      expect(entry.schema).toBeInstanceOf(z.ZodType)
    }
  })
})

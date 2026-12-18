import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  CONTRACT_HASH_ALGORITHM,
  catalogDescriptor,
  contractHash,
  describeSchema,
  type HashableCatalog,
} from './contract-hash.ts'
import { EVENT_CATALOG } from './catalog.ts'

/** A miniature catalog, so drift can be simulated without editing the real one. */
function fixture(overrides: Partial<Record<string, { version: number; schema: z.ZodTypeAny }>> = {}) {
  const base: Record<string, { version: number; schema: z.ZodTypeAny }> = {
    'execution.task.completed@1': {
      version: 1,
      schema: z.object({ taskId: z.string(), goalIds: z.array(z.string()) }),
    },
    'learning.review.answered@1': {
      version: 1,
      schema: z.object({ cardId: z.string(), grade: z.number().int().min(0).max(3) }),
    },
  }
  const merged = { ...base, ...overrides }
  const catalog: Record<string, { name: string; version: number; schema: z.ZodTypeAny }> = {}
  for (const [name, entry] of Object.entries(merged)) {
    if (entry === undefined) continue
    catalog[name] = { name, version: entry.version, schema: entry.schema }
  }
  return catalog satisfies HashableCatalog
}

describe('contractHash stability', () => {
  it('is stable across calls on the same catalog', () => {
    expect(contractHash(fixture())).toBe(contractHash(fixture()))
  })

  it('is stable for the shipped catalog', () => {
    // The property doc 06 §9.3 depends on: two processes built from the same source must
    // agree, or every boot shows a spurious "NEXUS was updated — reload".
    expect(contractHash()).toBe(contractHash(EVENT_CATALOG))
    expect(contractHash()).toMatch(/^[0-9a-f]{64}$/)
  })

  it('ignores the declaration order of events and of object fields', () => {
    // Neither is a wire contract. A drift detector that fires on a source reshuffle
    // teaches users to dismiss the reload prompt, which is worse than not having one.
    const a: HashableCatalog = {
      'a.b.created@1': { name: 'a.b.created@1', version: 1, schema: z.object({ x: z.string(), y: z.number() }) },
      'a.b.updated@1': { name: 'a.b.updated@1', version: 1, schema: z.object({ z: z.boolean() }) },
    }
    const b: HashableCatalog = {
      'a.b.updated@1': { name: 'a.b.updated@1', version: 1, schema: z.object({ z: z.boolean() }) },
      'a.b.created@1': { name: 'a.b.created@1', version: 1, schema: z.object({ y: z.number(), x: z.string() }) },
    }
    expect(contractHash(a)).toBe(contractHash(b))
  })

  it('ignores a reworded validation message', () => {
    const a: HashableCatalog = {
      'a.b.created@1': { name: 'a.b.created@1', version: 1, schema: z.object({ x: z.string().min(1) }) },
    }
    const b: HashableCatalog = {
      'a.b.created@1': {
        name: 'a.b.created@1',
        version: 1,
        schema: z.object({ x: z.string().min(1, 'please provide a value') }),
      },
    }
    expect(contractHash(a)).toBe(contractHash(b))
  })

  it('ignores the order two constraints were chained in', () => {
    const a: HashableCatalog = {
      'a.b.created@1': {
        name: 'a.b.created@1',
        version: 1,
        schema: z.object({ grade: z.number().min(0).max(3) }),
      },
    }
    const b: HashableCatalog = {
      'a.b.created@1': {
        name: 'a.b.created@1',
        version: 1,
        schema: z.object({ grade: z.number().max(3).min(0) }),
      },
    }
    expect(contractHash(a)).toBe(contractHash(b))
  })
})

describe('contractHash drift detection', () => {
  it('changes when a version changes', () => {
    const before = contractHash(fixture())
    const after = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 2,
          schema: z.object({ taskId: z.string(), goalIds: z.array(z.string()) }),
        },
      }),
    )
    expect(after).not.toBe(before)
  })

  it('changes when a field is added, removed, or retyped', () => {
    const before = contractHash(fixture())

    const added = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({
            taskId: z.string(),
            goalIds: z.array(z.string()),
            projectId: z.string(),
          }),
        },
      }),
    )
    const removed = contractHash(
      fixture({
        'execution.task.completed@1': { version: 1, schema: z.object({ taskId: z.string() }) },
      }),
    )
    const retyped = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({ taskId: z.number(), goalIds: z.array(z.string()) }),
        },
      }),
    )

    expect(new Set([before, added, removed, retyped]).size).toBe(4)
  })

  it('changes when a numeric range narrows — the C9 defect, caught', () => {
    // Doc 02 §7 graded reviews 0-5; C9 settled on 0-3. Had one build shipped each, a
    // "good" answer would have been scored a lapse on one side of the wire. This is the
    // class of change the hash exists to surface.
    const zeroToThree = contractHash(fixture())
    const zeroToFive = contractHash(
      fixture({
        'learning.review.answered@1': {
          version: 1,
          schema: z.object({ cardId: z.string(), grade: z.number().int().min(0).max(5) }),
        },
      }),
    )
    expect(zeroToFive).not.toBe(zeroToThree)
  })

  it('changes when a field becomes nullable or optional', () => {
    const required = contractHash(fixture())
    const nullable = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({ taskId: z.string().nullable(), goalIds: z.array(z.string()) }),
        },
      }),
    )
    const optional = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({ taskId: z.string().optional(), goalIds: z.array(z.string()) }),
        },
      }),
    )
    expect(new Set([required, nullable, optional]).size).toBe(3)
  })

  it('changes when an enum gains or loses a member', () => {
    const two = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({ cause: z.enum(['user', 'system']) }),
        },
      }),
    )
    const three = contractHash(
      fixture({
        'execution.task.completed@1': {
          version: 1,
          schema: z.object({ cause: z.enum(['user', 'system', 'agent']) }),
        },
      }),
    )
    expect(three).not.toBe(two)
  })

  it('changes when an event is added or removed', () => {
    const base = contractHash(fixture())
    const withExtra = contractHash(
      fixture({ 'health.habit.completed@1': { version: 1, schema: z.object({ habitId: z.string() }) } }),
    )
    expect(withExtra).not.toBe(base)
  })
})

describe('descriptor', () => {
  it('emits one sorted line per event, so a mismatch can be diffed not just detected', () => {
    const lines = catalogDescriptor(fixture()).split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]?.startsWith('execution.task.completed@1\t1\t')).toBe(true)
    expect(lines[1]?.startsWith('learning.review.answered@1\t1\t')).toBe(true)
  })

  it('names the algorithm it hashes with', () => {
    expect(CONTRACT_HASH_ALGORITHM).toBe('sha256')
  })
})

describe('describeSchema', () => {
  it('renders nesting structurally rather than by identity', () => {
    const a = describeSchema(z.object({ refs: z.array(z.object({ id: z.string() })) }))
    const b = describeSchema(z.object({ refs: z.array(z.object({ id: z.string() })) }))
    expect(a).toBe(b)
    expect(a).not.toBe(describeSchema(z.object({ refs: z.array(z.object({ id: z.number() })) })))
  })

  it('throws on a construct it cannot describe, rather than blinding the detector', () => {
    // Silently describing an unrecognised construct as "unknown" would stop detecting
    // drift in exactly the schema someone just changed. Failing here puts the fix in the
    // same commit as the new construct.
    expect(() => describeSchema(z.promise(z.string()))).toThrow(/unsupported Zod construct/)
  })

  it('describes every construct the shipped catalog actually uses', () => {
    // Guards the throw above from ever firing at startup: if a future catalog entry
    // reaches for a construct the walker does not know, this fails at the keyboard.
    expect(() => catalogDescriptor()).not.toThrow()
  })
})

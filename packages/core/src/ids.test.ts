import { describe, expect, it } from 'vitest'
import { id, newId } from './ids.ts'

describe('ids (CONTRACTS C1)', () => {
  it('generates valid cuid2s that the validator accepts', () => {
    for (let i = 0; i < 100; i++) {
      expect(id().safeParse(newId()).success).toBe(true)
    }
  })

  it('generates unique ids', () => {
    const set = new Set(Array.from({ length: 5000 }, () => newId()))
    expect(set.size).toBe(5000)
  })

  it('rejects ULIDs — the doc 06 bug that would have broken every procedure', () => {
    // A ULID validator at the API boundary would have rejected every live cuid2 id.
    // This asserts the inverse holds too, so the two schemes can never be confused.
    expect(id().safeParse('01ARZ3NDEKTSV4RRFFQ69G5FAV').success).toBe(false)
  })

  it('rejects empty strings, uuids, and arbitrary text', () => {
    expect(id().safeParse('').success).toBe(false)
    expect(id().safeParse('123e4567-e89b-12d3-a456-426614174000').success).toBe(false)
    expect(id().safeParse('not an id').success).toBe(false)
  })

  it('does not embed a sortable timestamp', () => {
    // The whole reason cuid2 was chosen over ULID: ids appear in exports and provenance
    // chains and must not leak when something was created. If ids sorted chronologically,
    // generation order would survive sorting — assert it does not.
    const sequential = Array.from({ length: 50 }, () => newId())
    const sorted = [...sequential].sort()
    expect(sorted).not.toEqual(sequential)
  })
})

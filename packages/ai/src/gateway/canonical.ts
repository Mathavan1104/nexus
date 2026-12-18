import { createHash } from 'node:crypto'

/**
 * Canonical JSON and the response-cache key (doc 04 §2.4).
 *
 * The cache is content-addressed, so its correctness rests entirely on two identical
 * questions producing identical bytes. `JSON.stringify` does not give that: object key
 * order follows insertion order, so `{a:1,b:2}` and `{b:2,a:1}` — the same question —
 * would hash differently and the cache would quietly never hit.
 */

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue }

/**
 * Serialise with object keys sorted recursively.
 *
 * Array order is preserved: in an ordered list the order *is* part of the meaning
 * (a re-ranked candidate set is a different input from the original one).
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null'
  // `undefined` is not a JsonValue, but it reaches here whenever a caller builds a prompt
  // without `inputs`. Falling through to Object.entries throws "Cannot convert undefined
  // or null to object" from three frames deep, which says nothing about the real mistake.
  if (value === undefined) {
    throw new TypeError('canonicalJson: received undefined — a cache key input is missing')
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    // NaN and ±Infinity stringify to `null`, silently collapsing distinct inputs into one
    // cache entry. Refusing them is cheaper than debugging the collision later.
    if (!Number.isFinite(value)) throw new Error(`canonicalJson: non-finite number ${String(value)}`)
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }

  const entries = Object.entries(value as { readonly [key: string]: JsonValue })
    .filter((entry): entry is [string, JsonValue] => entry[1] !== undefined)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

export interface CacheKeyParts {
  readonly promptKey: string
  readonly promptVersion: number
  readonly model: string
  readonly inputs: JsonValue
}

/**
 * `promptKey@version:model:canonical(inputs)`.
 *
 * The prompt version is inside the key on purpose: shipping a new prompt version
 * invalidates its cache automatically, so there is no manual flush step for anyone to
 * forget. The model id is in for the same reason — an answer produced by the `fast` model
 * must not be served to a caller that asked for `reasoning`.
 */
export function cacheKey(parts: CacheKeyParts): string {
  return sha256Hex(
    `${parts.promptKey}@${String(parts.promptVersion)}:${parts.model}:${canonicalJson(parts.inputs)}`,
  )
}

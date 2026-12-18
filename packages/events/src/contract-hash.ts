import { createHash } from 'node:crypto'
import type { z } from 'zod'
import { EVENT_CATALOG, type CatalogEntry } from './catalog.ts'

/**
 * Contract-hash drift detection (doc 06 §9.3).
 *
 * A local app ships client and server in one build, but skew is still real: a browser tab
 * cached from yesterday talking to a restarted server, an engine process that kept running
 * through a `pnpm install`, a `./data` directory restored onto a newer binary. Each
 * process embeds a hash of its contracts and compares it with the other's; a mismatch
 * produces "NEXUS was updated — reload" for the browser and a degraded-but-safe drain for
 * the engine, instead of a payload that parses into the wrong shape.
 *
 * `packages/api` folds this digest together with the procedure map and the job registry
 * into the single hash embedded in both bundles — which is why `catalogDescriptor()` is
 * exported alongside `contractHash()`. Hashing a hash loses nothing; hashing a *string*
 * lets the API build step produce one digest over all three surfaces.
 *
 * ## What is and is not covered
 *
 * Covered: names, versions, and structural shape — field names, types, optionality,
 * nullability, enum members, and the declared constraints (`min`, `max`, `int`,
 * `datetime`, `regex`). A grade range narrowing from 0–5 to 0–3 changes the hash, which is
 * exactly the C9 defect that motivated it.
 *
 * Not covered: the body of a `.refine()` predicate. Functions are not hashable, so a
 * refinement is recorded as `refine(<inner>)`. `id()` is a refinement, so every id field
 * describes identically — acceptable, because a change to the *shape* of an id is a C1
 * change that lands in `@nexus/core` and breaks far louder than a hash mismatch.
 */

export const CONTRACT_HASH_ALGORITHM = 'sha256'

/** The minimum a catalog must expose to be hashable. Lets tests hash fixture catalogs. */
export type HashableCatalog = Readonly<Record<string, CatalogEntry>>

/**
 * The `_def` fields this walker reads.
 *
 * Zod does not publish a structural type for its internals, and reading them is the price
 * of not taking a `zod-to-json-schema` dependency for one function. The blast radius is
 * contained: if Zod changes an internal, `describeSchema` throws on an unknown type name
 * (see below) and the catalog test fails immediately — it cannot silently start hashing
 * everything to the same value.
 */
interface ZodDefLike {
  readonly typeName?: unknown
  readonly checks?: unknown
  readonly type?: unknown
  readonly innerType?: unknown
  readonly schema?: unknown
  readonly values?: unknown
  readonly value?: unknown
  readonly options?: unknown
  readonly keyType?: unknown
  readonly valueType?: unknown
  readonly shape?: unknown
  readonly unknownKeys?: unknown
  readonly minLength?: unknown
  readonly maxLength?: unknown
  readonly exactLength?: unknown
}

function defOf(schema: z.ZodTypeAny): ZodDefLike {
  return schema._def as unknown as ZodDefLike
}

function asSchema(value: unknown): z.ZodTypeAny {
  return value as z.ZodTypeAny
}

/**
 * Canonical rendering of a plain value found inside a Zod `_def` (check descriptors,
 * literal values, enum members).
 *
 * Returns `undefined` for anything unhashable — `undefined` itself, and functions (a
 * check's `message` may be either). Dropping them rather than rendering a placeholder is
 * what keeps `.min(1)` and `.min(1, 'too short')` hashing identically: a custom error
 * message is not a contract change, and forcing a "reload NEXUS" prompt over a reworded
 * validation message would train users to ignore the prompt.
 */
function canonical(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (value === null) return 'null'
  if (typeof value === 'function') return undefined
  if (value instanceof RegExp) return `re(${String(value)})`
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  if (Array.isArray(value)) {
    const items: string[] = []
    for (const item of value) {
      const rendered = canonical(item)
      if (rendered !== undefined) items.push(rendered)
    }
    return `[${items.join(',')}]`
  }
  if (typeof value === 'object') {
    const entries: string[] = []
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      // `message` is the only key Zod puts in a check descriptor that is pure display
      // text. Rewording "too short" is not a contract change, and firing a
      // non-dismissable "NEXUS was updated — reload" over one would train users to
      // dismiss the prompt that matters.
      if (key === 'message') continue
      const rendered = canonical((value as Record<string, unknown>)[key])
      if (rendered !== undefined) entries.push(`${key}:${rendered}`)
    }
    return `{${entries.join(',')}}`
  }
  return undefined
}

/**
 * Render a check list.
 *
 * Sorted, because `.min(0).max(3)` and `.max(3).min(0)` are the same contract and only
 * differ in the order Zod happened to push them. An unsorted list would report drift for a
 * pure source reshuffle — a false alarm, and a false alarm in a drift detector is worse
 * than no detector.
 */
function describeChecks(checks: unknown): string {
  if (!Array.isArray(checks) || checks.length === 0) return ''
  const rendered: string[] = []
  for (const check of checks) {
    const text = canonical(check)
    if (text !== undefined) rendered.push(text)
  }
  return rendered.length === 0 ? '' : `|${rendered.sort().join('|')}`
}

/**
 * Structural description of a Zod schema, stable across builds.
 *
 * Object keys are sorted: JSON payload field order is not a contract, so a reordered
 * `z.object({…})` must not read as drift.
 *
 * Unknown constructs **throw** rather than degrading to a placeholder. A drift detector
 * that quietly describes an unrecognised schema as "unknown" stops detecting drift in
 * exactly the schema someone just changed, and nobody finds out until a payload arrives in
 * the wrong shape. Failing loudly means the developer who reached for a new Zod construct
 * extends this walker in the same commit — the catalog test calls `contractHash()`, so the
 * failure lands at the keyboard.
 */
export function describeSchema(schema: z.ZodTypeAny): string {
  const def = defOf(schema)
  const typeName = typeof def.typeName === 'string' ? def.typeName : 'unknown'

  switch (typeName) {
    case 'ZodString':
    case 'ZodNumber':
    case 'ZodBigInt':
    case 'ZodDate':
      return `${typeName.slice(3).toLowerCase()}${describeChecks(def.checks)}`

    case 'ZodBoolean':
      return 'boolean'
    case 'ZodNull':
      return 'null'
    case 'ZodUndefined':
      return 'undefined'
    case 'ZodUnknown':
      return 'unknown'
    case 'ZodAny':
      return 'any'
    case 'ZodVoid':
      return 'void'
    case 'ZodNever':
      return 'never'

    case 'ZodLiteral':
      return `literal(${canonical(def.value) ?? ''})`

    case 'ZodEnum':
    case 'ZodNativeEnum': {
      const values = Array.isArray(def.values)
        ? def.values
        : Object.values((def.values ?? {}) as Record<string, unknown>)
      // Sorted: enum membership is the contract, declaration order is not.
      return `enum(${canonical([...values].sort()) ?? '[]'})`
    }

    case 'ZodOptional':
      return `optional(${describeSchema(asSchema(def.innerType))})`
    case 'ZodNullable':
      return `nullable(${describeSchema(asSchema(def.innerType))})`
    case 'ZodReadonly':
      return `readonly(${describeSchema(asSchema(def.innerType))})`
    case 'ZodDefault':
      return `default(${describeSchema(asSchema(def.innerType))})`

    case 'ZodEffects':
      // See the module comment: refinement bodies are not hashable.
      return `refine(${describeSchema(asSchema(def.schema))})`

    case 'ZodArray': {
      const bounds = canonical({
        min: def.minLength,
        max: def.maxLength,
        exact: def.exactLength,
      })
      return `array(${describeSchema(asSchema(def.type))})${bounds === undefined ? '' : bounds}`
    }

    case 'ZodRecord':
      return `record(${describeSchema(asSchema(def.keyType))},${describeSchema(asSchema(def.valueType))})`

    case 'ZodUnion':
    case 'ZodDiscriminatedUnion': {
      const options = Array.isArray(def.options)
        ? def.options
        : [...((def.options ?? []) as Iterable<unknown>)]
      return `union(${options.map((o) => describeSchema(asSchema(o))).sort().join(',')})`
    }

    case 'ZodObject': {
      const shape =
        typeof def.shape === 'function'
          ? (def.shape as () => Record<string, z.ZodTypeAny>)()
          : ((def.shape ?? {}) as Record<string, z.ZodTypeAny>)
      const fields = Object.keys(shape)
        .sort()
        .map((key) => {
          const field = shape[key]
          return field === undefined ? `${key}:absent` : `${key}:${describeSchema(field)}`
        })
      const unknownKeys = typeof def.unknownKeys === 'string' ? def.unknownKeys : 'strip'
      return `object[${unknownKeys}]{${fields.join(',')}}`
    }

    default:
      throw new Error(
        `describeSchema: unsupported Zod construct "${typeName}". Extend the walker in ` +
          `packages/events/src/contract-hash.ts — silently describing it would blind the ` +
          `drift detector (doc 06 §9.3).`,
      )
  }
}

/**
 * The canonical pre-image: one line per event, sorted by name.
 *
 * Exported so `packages/api` can concatenate it with the procedure map and job registry
 * and hash the three together, and so a hash mismatch can be *diffed* — comparing two
 * 64-character digests tells you that something moved, comparing two descriptors tells you
 * what.
 */
export function catalogDescriptor(catalog: HashableCatalog = EVENT_CATALOG): string {
  return Object.keys(catalog)
    .sort()
    .map((name) => {
      const entry = catalog[name]
      if (entry === undefined) return `${name}\t?\t?`
      return `${entry.name}\t${entry.version}\t${describeSchema(entry.schema)}`
    })
    .join('\n')
}

/** SHA-256 of `catalogDescriptor`, lowercase hex. Stable for a stable catalog. */
export function contractHash(catalog: HashableCatalog = EVENT_CATALOG): string {
  return createHash(CONTRACT_HASH_ALGORITHM).update(catalogDescriptor(catalog), 'utf8').digest('hex')
}

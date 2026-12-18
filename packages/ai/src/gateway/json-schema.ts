import { err, ok, type Result } from '@nexus/core/result'
import { z } from 'zod'

/**
 * Zod → JSON Schema, for the subset structured output actually supports.
 *
 * Why first-party rather than a dependency: this converter sits inside the one component
 * allowed to touch the network, and its output is what pins the model's reply shape. A
 * conversion library that silently emits a constraint the provider rejects turns every
 * structured call into a 400 at runtime. Owning ~150 lines that fail *loudly* on anything
 * unsupported is the cheaper trade — and it is exactly the "capability normally
 * outsourced becomes first-party code" bargain of ADR-000.
 *
 * Unsupported nodes return an `Err` rather than throwing. The gateway degrades to
 * prompt-instructed JSON plus balanced-block extraction, which is strictly worse but
 * still works — a schema we cannot express must not take the feature offline.
 */

export type JsonSchema = { readonly [key: string]: unknown }

const unsupported = (what: string) =>
  err({
    code: 'VALIDATION_FAILED' as const,
    message: `Cannot express ${what} as JSON Schema for structured output`,
  })

type ConversionError = { readonly code: 'VALIDATION_FAILED'; readonly message: string }

/** Strip wrappers that carry no shape information of their own. */
function describe(schema: z.ZodTypeAny, body: JsonSchema): JsonSchema {
  const description = schema.description
  return description === undefined ? body : { ...body, description }
}

function stringSchema(schema: z.ZodString): JsonSchema {
  // Providers accept `format` but reject length/pattern constraints, so we map the
  // formats and drop the rest — Zod still enforces everything on the way back in, which
  // is the check that actually protects the domain layer.
  for (const check of schema._def.checks) {
    switch (check.kind) {
      case 'email':
        return { type: 'string', format: 'email' }
      case 'uuid':
        return { type: 'string', format: 'uuid' }
      case 'url':
        return { type: 'string', format: 'uri' }
      case 'datetime':
        return { type: 'string', format: 'date-time' }
      default:
        break
    }
  }
  return { type: 'string' }
}

function convert(schema: z.ZodTypeAny): Result<JsonSchema, ConversionError> {
  if (schema instanceof z.ZodString) return ok(describe(schema, stringSchema(schema)))

  if (schema instanceof z.ZodNumber) {
    return ok(describe(schema, { type: schema.isInt ? 'integer' : 'number' }))
  }

  if (schema instanceof z.ZodBoolean) return ok(describe(schema, { type: 'boolean' }))
  if (schema instanceof z.ZodNull) return ok(describe(schema, { type: 'null' }))

  if (schema instanceof z.ZodLiteral) {
    return ok(describe(schema, { const: schema.value as unknown }))
  }

  if (schema instanceof z.ZodEnum) {
    return ok(describe(schema, { type: 'string', enum: [...(schema.options as readonly string[])] }))
  }

  if (schema instanceof z.ZodArray) {
    const items = convert(schema.element as z.ZodTypeAny)
    if (!items.ok) return items
    return ok(describe(schema, { type: 'array', items: items.value }))
  }

  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodTypeAny>
    const properties: Record<string, JsonSchema> = {}
    const required: string[] = []

    for (const [key, child] of Object.entries(shape)) {
      const converted = convert(child)
      if (!converted.ok) return converted
      properties[key] = converted.value
      if (!child.isOptional()) required.push(key)
    }

    // `additionalProperties: false` is mandatory for strict/structured modes. It is also
    // what makes the schema honest: without it the model may invent fields that Zod then
    // strips, and the trace shows a shape that never reached the domain.
    return ok(describe(schema, { type: 'object', properties, required, additionalProperties: false }))
  }

  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    const inner = convert(schema.unwrap() as z.ZodTypeAny)
    if (!inner.ok) return inner
    if (schema instanceof z.ZodNullable) {
      return ok({ anyOf: [inner.value, { type: 'null' }] })
    }
    return ok(inner.value)
  }

  if (schema instanceof z.ZodDefault) {
    return convert(schema._def.innerType as z.ZodTypeAny)
  }

  if (schema instanceof z.ZodEffects) {
    // `.refine()` / `.transform()` add a runtime predicate the provider cannot enforce.
    // Convert the underlying shape and let Zod apply the predicate on parse.
    return convert(schema._def.schema as z.ZodTypeAny)
  }

  if (schema instanceof z.ZodUnion) {
    const options = schema.options as readonly z.ZodTypeAny[]
    const converted: JsonSchema[] = []
    for (const option of options) {
      const result = convert(option)
      if (!result.ok) return result
      converted.push(result.value)
    }
    return ok(describe(schema, { anyOf: converted }))
  }

  if (schema instanceof z.ZodDiscriminatedUnion) {
    const options = [...schema.options] as z.ZodTypeAny[]
    const converted: JsonSchema[] = []
    for (const option of options) {
      const result = convert(option)
      if (!result.ok) return result
      converted.push(result.value)
    }
    return ok(describe(schema, { anyOf: converted }))
  }

  if (schema instanceof z.ZodRecord) {
    const values = convert(schema.valueSchema as z.ZodTypeAny)
    if (!values.ok) return values
    return ok(describe(schema, { type: 'object', additionalProperties: values.value }))
  }

  // Everything else — ZodLazy (recursive schemas are not supported by structured output
  // at all), ZodIntersection, ZodMap, ZodSet, ZodPromise, ZodAny.
  return unsupported(schema.constructor.name)
}

/**
 * Convert a Zod schema for use as a provider-side output constraint.
 *
 * The top level must be an object: both forced tool-use (Anthropic) and
 * `response_format: json_schema` (OpenAI-compatible) require it, and a bare array or
 * scalar at the root is rejected by the provider rather than by us.
 */
export function toJsonSchema(schema: z.ZodTypeAny): Result<JsonSchema, ConversionError> {
  const root = convert(schema)
  if (!root.ok) return root
  if (root.value['type'] !== 'object') {
    return unsupported('a non-object root schema (wrap it in z.object({ ... }))')
  }
  return root
}

/**
 * Pull the first balanced JSON object out of prose.
 *
 * The fallback path for servers without native structured output. Models wrap JSON in
 * fenced code blocks and preamble ("Here is the JSON:"), so a naive `JSON.parse` of the
 * whole reply fails on output that is otherwise perfectly good. Brace counting is
 * string-aware because a `}` inside a quoted value must not close the object — getting
 * that wrong truncates every object containing a `}` in its text.
 */
export function extractJsonBlock(text: string): string | null {
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]

    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }

    if (char === '"') {
      inString = true
    } else if (char === '{') {
      if (depth === 0) start = i
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0 && start >= 0) return text.slice(start, i + 1)
      if (depth < 0) return null
    }
  }

  return null
}

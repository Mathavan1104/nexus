import { z } from 'zod'

/**
 * Environment and configuration schema (ADR-003: validated at every boundary).
 *
 * Two properties this file is responsible for:
 *
 *  1. **Failing loudly at boot, not lazily at 06:30.** A missing model key should stop
 *     startup with a readable message, not surface six hours later as a briefing that
 *     silently rendered floor-only.
 *  2. **Keeping the local-first promise auditable.** `NEXUS_LLM_BASE_URL` is the single
 *     place a network destination can be configured. Point it at a local model server
 *     and NEXUS has no external dependency whatsoever.
 */

const bool = (defaultValue: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .transform((v) => v === 'true' || v === '1')
    .default(defaultValue ? 'true' : 'false')

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  /** All runtime state lives under one directory (ADR-018) so backup is a file copy. */
  NEXUS_DATA_DIR: z.string().min(1).default('./data'),
  NEXUS_DB_PATH: z.string().min(1).default('./data/nexus.db'),
  NEXUS_LOG_DIR: z.string().min(1).default('./data/logs'),
  NEXUS_MODEL_DIR: z.string().min(1).default('./data/models'),

  NEXUS_WEB_PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  /**
   * The one and only egress. Anthropic by default; any OpenAI-compatible endpoint works,
   * including a local server such as llama.cpp or Ollama — which makes NEXUS fully
   * offline-capable rather than merely offline-tolerant.
   */
  NEXUS_LLM_PROVIDER: z.enum(['anthropic', 'openai-compatible']).default('anthropic'),
  NEXUS_LLM_BASE_URL: z.string().url().optional(),
  NEXUS_LLM_API_KEY: z.string().min(1).optional(),

  /** Tier → model routing (ADR-009). Overridable so a local-model setup can remap them. */
  NEXUS_MODEL_REASONING: z.string().min(1).default('claude-opus-4-8'),
  NEXUS_MODEL_STANDARD: z.string().min(1).default('claude-sonnet-5'),
  NEXUS_MODEL_FAST: z.string().min(1).default('claude-haiku-4-5-20251001'),

  /**
   * Daily spend cap in micro-USD (CONTRACTS C2 — never cents; a real $0.0021 call
   * rounds to zero in cents and the spend meter reads zero forever). Default $3.00.
   */
  NEXUS_DAILY_BUDGET_MICRO_USD: z.coerce.number().int().nonnegative().default(3_000_000),

  /** Force floor-only behaviour: every feature runs its deterministic baseline (ADR-019). */
  NEXUS_OFFLINE: bool(false),

  /** Optional semantic search. Absent ⇒ retrieval degrades to BM25 + graph (ADR-011). */
  NEXUS_EMBEDDINGS_ENABLED: bool(true),
  NEXUS_EMBEDDING_MODEL: z.string().min(1).default('bge-small-en-v1.5'),

  NEXUS_LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
})

export type Env = z.infer<typeof envSchema>

export class EnvValidationError extends Error {
  // Explicit field rather than a constructor parameter property: Node runs our
  // TypeScript by stripping types, which cannot synthesise the implied assignment.
  readonly issues: z.ZodIssue[]

  constructor(issues: z.ZodIssue[]) {
    const detail = issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')
    super(`Invalid NEXUS environment configuration:\n${detail}\n\nSee .env.example.`)
    this.name = 'EnvValidationError'
    this.issues = issues
  }
}

/**
 * Parse and validate. Call once at process start and pass the result down — reading
 * `process.env` from arbitrary modules is how configuration becomes untraceable.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source)
  if (!result.success) throw new EnvValidationError(result.error.issues)

  // A cross-field rule the schema cannot express: an API key is required unless we are
  // deliberately offline or pointed at a local endpoint that does not authenticate.
  const env = result.data
  const needsKey = !env.NEXUS_OFFLINE && !env.NEXUS_LLM_BASE_URL
  if (needsKey && !env.NEXUS_LLM_API_KEY) {
    throw new EnvValidationError([
      {
        code: z.ZodIssueCode.custom,
        path: ['NEXUS_LLM_API_KEY'],
        message:
          'Required unless NEXUS_OFFLINE=true or NEXUS_LLM_BASE_URL points at a local model server.',
      },
    ])
  }
  return env
}

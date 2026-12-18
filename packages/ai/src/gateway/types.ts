import { domainError, type DomainError, type DomainErrorCode } from '@nexus/core/result'
import type { JsonValue } from './canonical.ts'
import type { JsonSchema } from './json-schema.ts'

/**
 * The ModelGateway vocabulary (doc 04 §2.1, ADR-009).
 *
 * Failures here are **values, not exceptions**. That is the whole point: every caller is
 * forced by the compiler to handle `{ ok: false }`, which is what makes "every AI feature
 * has a designed degradation path" a property the build can check rather than a promise
 * in a document.
 */

export const TASK_TIERS = ['reasoning', 'standard', 'fast'] as const
export type TaskTier = (typeof TASK_TIERS)[number]

export const PROVIDER_IDS = ['anthropic', 'openai-compatible'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export interface PromptMessage {
  readonly role: 'user' | 'assistant'
  readonly content: string
}

/**
 * A prompt that has already been rendered from its versioned template file.
 *
 * `inputs` is the *semantic* identity of the render and is what the cache key hashes —
 * not the rendered text. Two renders of the same template with the same inputs are the
 * same question even if whitespace differs.
 */
export interface RenderedPrompt {
  readonly promptKey: string
  readonly version: number
  readonly system: string | null
  readonly messages: readonly PromptMessage[]
  readonly inputs: JsonValue
  readonly maxOutputTokens?: number
  /**
   * Omit unless the target model genuinely accepts it. Sampling parameters are
   * **rejected with HTTP 400** on the current frontier models (Opus 4.8/4.7, Sonnet 5),
   * so a gateway that helpfully defaulted `temperature: 0` would fail every call.
   * See `AnthropicAdapter` for where this is filtered.
   */
  readonly temperature?: number
}

export interface GatewayRequest {
  readonly workspaceId: string
  readonly feature: FeatureId
  readonly prompt: RenderedPrompt
  /** Overrides the routing table's tier. Still subject to the degradation ladder. */
  readonly tier?: TaskTier
  readonly cache?: { readonly mode: 'read-write' | 'bypass'; readonly ttlSeconds?: number | null }
  readonly correlationId?: string
  readonly agentRunId?: string
  readonly jobId?: string
  readonly signal?: AbortSignal
}

export interface GatewayMeta {
  readonly modelCallId: string
  readonly provider: string
  readonly model: string
  readonly tier: TaskTier
  /** Set when the degradation ladder moved the call down a tier (doc 04 §2.5). */
  readonly degradedFrom: TaskTier | null
  readonly cached: boolean
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicroUsd: number
  readonly latencyMs: number
  /** Model calls actually issued. > 1 means structured-output repair retries happened. */
  readonly attempts: number
}

export interface GatewayResult<TOut> {
  readonly value: TOut
  readonly raw: string
  readonly meta: GatewayMeta
}

export type GatewayFailureKind =
  | 'OFFLINE'
  | 'CIRCUIT_OPEN'
  | 'BUDGET_EXCEEDED'
  | 'SCHEMA_MISMATCH'
  | 'PROVIDER_ERROR'
  | 'CANCELLED'

/**
 * A gateway failure is a `DomainError` with a gateway-specific discriminant bolted on.
 *
 * Two audiences, two fields. Layers above (`api`, `web`) switch on `code` because that is
 * the taxonomy the whole system shares; the gateway's own callers and tests switch on
 * `kind` because "the circuit is open" and "we are offline" are different operational
 * facts even though they demand the same user-facing behaviour.
 */
export interface GatewayFailure extends DomainError {
  readonly kind: GatewayFailureKind
}

/**
 * Collapsing PROVIDER_ERROR and CIRCUIT_OPEN into OFFLINE_DEGRADED is deliberate
 * (doc 04 §2.5): "While open, the gateway reports online: false and callers behave
 * exactly as offline — one degradation path, not two." Giving callers a third code would
 * invite a third fallback path that nobody exercises and therefore nobody maintains.
 */
const FAILURE_CODES: Readonly<Record<GatewayFailureKind, DomainErrorCode>> = {
  OFFLINE: 'OFFLINE_DEGRADED',
  CIRCUIT_OPEN: 'OFFLINE_DEGRADED',
  PROVIDER_ERROR: 'OFFLINE_DEGRADED',
  CANCELLED: 'OFFLINE_DEGRADED',
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  SCHEMA_MISMATCH: 'VALIDATION_FAILED',
}

export function gatewayFailure(
  kind: GatewayFailureKind,
  message: string,
  detail?: Record<string, unknown>,
): GatewayFailure {
  const code = FAILURE_CODES[kind]
  return { ...domainError(code, message, detail), kind }
}

// ---------------------------------------------------------------------------
// Provider adapters (doc 04 §2.2)

export interface AdapterCall {
  readonly model: string
  readonly system: string | null
  readonly messages: readonly PromptMessage[]
  readonly maxOutputTokens: number
  /** `null` means "do not send the parameter at all", which is not the same as 0. */
  readonly temperature: number | null
  /** Present ⇒ the adapter must constrain the model to this shape. */
  readonly jsonSchema: { readonly name: string; readonly schema: JsonSchema } | null
  readonly signal: AbortSignal | null
}

export interface AdapterResult {
  readonly text: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly stopReason: string | null
}

export type AdapterStreamEvent =
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'final'; readonly result: AdapterResult }

export interface ProviderAdapter {
  readonly id: ProviderId
  /**
   * When false the gateway falls back to prompt-instructed JSON plus balanced-block
   * extraction. Some OpenAI-compatible servers (notably older local ones) advertise the
   * endpoint but not `response_format`.
   */
  readonly supportsNativeStructuredOutput: boolean
  complete(call: AdapterCall): Promise<AdapterResult>
  stream(call: AdapterCall): AsyncIterable<AdapterStreamEvent>
}

/**
 * Thrown by adapters for transport and HTTP failures. The gateway converts it into a
 * `GatewayFailure` and feeds it to the circuit breaker — adapters never decide policy.
 */
export class ProviderError extends Error {
  readonly status: number | null
  readonly retryAfterMs: number | null
  readonly timedOut: boolean

  constructor(
    message: string,
    options: { status?: number | null; retryAfterMs?: number | null; timedOut?: boolean } = {},
  ) {
    super(message)
    this.name = 'ProviderError'
    this.status = options.status ?? null
    this.retryAfterMs = options.retryAfterMs ?? null
    this.timedOut = options.timedOut ?? false
  }
}

// ---------------------------------------------------------------------------
// Feature ids (doc 04 §2.6). Kept here rather than in routing.ts so that `types.ts`
// stays the single import for anything describing a request.

export const FEATURE_IDS = [
  'chat.converse',
  'agent.step',
  'briefing.morning.narrate',
  'briefing.review.narrate',
  'decision.redteam',
  'enrich.summary',
  'enrich.score.refine',
  'enrich.extract.concepts',
  'learning.flashcard.generate',
  'learning.quiz.judge',
  'memory.day.summarize',
  'memory.fact.extract',
  'retrieval.rerank',
  'capture.classify',
  'eval.judge',
] as const

export type FeatureId = (typeof FEATURE_IDS)[number]

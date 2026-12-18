import { err, ok, type Result } from '@nexus/core/result'
import { newId } from '@nexus/core/ids'
import type { NexusDb } from '@nexus/db'
import type { z } from 'zod'
import { peekBudget, reconcile, reserve, spendToday } from './budget.ts'
import { cacheKey } from './canonical.ts'
import { readCache, writeCache } from './cache.ts'
import { CircuitRegistry, type CircuitOptions, type CircuitState } from './circuit.ts'
import { toJsonSchema, type JsonSchema } from './json-schema.ts'
import { costMicroUsd, estimateMicroUsd, priceFor, DEFAULT_PRICE_TABLE, FREE_PRICE, type PriceTable } from './pricing.ts'
import { degradeTier, routingFor, type RoutingRow } from './routing.ts'
import {
  gatewayFailure,
  ProviderError,
  type AdapterCall,
  type FeatureId,
  type GatewayFailure,
  type GatewayRequest,
  type GatewayResult,
  type PromptMessage,
  type ProviderAdapter,
  type ProviderId,
  type TaskTier,
} from './types.ts'

/**
 * `ModelGateway` — the single choke point for network egress (ADR-000, ADR-009).
 *
 * One instance per process. The two processes (`web` and `engine`) coordinate spend
 * through the database, never through each other: there is no IPC here, only the
 * reservation protocol in `budget.ts` and the write lock SQLite already gives us.
 *
 * The gateway never names a provider. Tier → endpoint is configuration; endpoint →
 * adapter is a lookup. Swapping Anthropic for a local server is an edit to `ai.json`,
 * which is what makes the offline story real rather than theoretical.
 */

export interface TierEndpoint {
  readonly providerId: ProviderId
  readonly model: string
  readonly maxOutputTokens: number
  /**
   * Circuit-breaker identity. Two tiers pointing at the same host share a breaker, so a
   * dead endpoint trips once rather than once per tier.
   */
  readonly endpoint: string
  /** A local model server. Priced at zero — the meter still counts tokens (doc 04 §2.5). */
  readonly local: boolean
}

export interface GatewayConfig {
  readonly tiers: Readonly<Record<TaskTier, TierEndpoint>>
  readonly defaultCapMicroUsd: number
  /** Per-feature caps, so a runaway agent cannot starve the morning briefing. */
  readonly featureCaps?: Readonly<Partial<Record<FeatureId, number>>>
  readonly prices?: PriceTable
  /** `NEXUS_OFFLINE`: force every feature to its algorithmic floor. */
  readonly offline?: boolean
  /** IANA zone for the `day` partition key. Wrong zone ⇒ caps roll over at the wrong hour. */
  readonly timeZone?: string
  readonly circuit?: CircuitOptions
  /** Persist rendered prompts and raw replies to `model_call_payload` (90-day retention). */
  readonly persistPayloads?: boolean
  readonly now?: () => number
}

export interface GatewayDeps {
  readonly db: NexusDb
  readonly adapters: Readonly<Partial<Record<ProviderId, ProviderAdapter>>>
  readonly config: GatewayConfig
}

export interface GatewayHealth {
  readonly online: boolean
  readonly circuit: CircuitState
  readonly spentTodayMicroUsd: number
  readonly budgetRemainingMicroUsd: number
}

export interface GenerateObjectOptions {
  /** Repair re-prompts after a schema mismatch. Clamped to [0, 2]. */
  readonly maxRepairAttempts?: number
  /** Tool/schema name sent to the provider. Purely cosmetic in traces. */
  readonly schemaName?: string
}

/** Hard ceiling on repair re-prompts, whatever the caller asks for. */
export const MAX_REPAIR_ATTEMPTS = 2

interface AttemptOutcome {
  readonly raw: string
  readonly modelCallId: string
  readonly tier: TaskTier
  readonly degradedFrom: TaskTier | null
  readonly provider: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costMicroUsd: number
  readonly latencyMs: number
}

/** 'YYYY-MM-DD' in the workspace timezone — the budget partition key (CONTRACTS C7). */
export function dayKey(now: number, timeZone: string): string {
  // 'en-CA' is the locale whose short date format *is* ISO 8601, which avoids hand-rolling
  // timezone-correct date maths for the one string the whole budget partitions on.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now))
}

export class ModelGateway {
  #db: NexusDb
  #adapters: Readonly<Partial<Record<ProviderId, ProviderAdapter>>>
  #config: GatewayConfig
  #prices: PriceTable
  #circuits: CircuitRegistry
  #now: () => number

  constructor(deps: GatewayDeps) {
    this.#db = deps.db
    this.#adapters = deps.adapters
    this.#config = deps.config
    this.#prices = deps.config.prices ?? DEFAULT_PRICE_TABLE
    this.#now = deps.config.now ?? Date.now
    this.#circuits = new CircuitRegistry(deps.config.circuit ?? {})
  }

  // -------------------------------------------------------------------------
  // Public surface

  /** Free-form completion. Returns the model's text. */
  async complete(request: GatewayRequest): Promise<Result<GatewayResult<string>, GatewayFailure>> {
    return this.#run(request, null, (raw) => ok(raw))
  }

  /**
   * Schema-validated completion with a bounded repair loop (doc 04 §2.3, ADR-003).
   *
   * No unvalidated model output ever reaches the domain layer. When repair is exhausted
   * the caller gets `SCHEMA_MISMATCH` and falls back to its algorithmic floor — which is
   * strictly better than handing the domain a shape it will misread three layers later.
   */
  async generateObject<TOut>(
    request: GatewayRequest,
    schema: z.ZodType<TOut>,
    options: GenerateObjectOptions = {},
  ): Promise<Result<GatewayResult<TOut>, GatewayFailure>> {
    const converted = toJsonSchema(schema as unknown as z.ZodTypeAny)
    // A schema we cannot express is a degradation, not an outage: fall back to
    // prompt-instructed JSON. Zod still validates the reply, so the safety property holds.
    const jsonSchema: JsonSchema | null = converted.ok ? converted.value : null

    return this.#run(
      request,
      jsonSchema === null ? null : { name: options.schemaName ?? 'result', schema: jsonSchema },
      (raw) => {
        const parsed = parseAndValidate(schema, raw)
        return parsed
      },
      // Conditional spread rather than passing `undefined`: exactOptionalPropertyTypes
      // distinguishes "absent" from "present but undefined", and the callee's default
      // only applies to the former.
      {
        schema,
        ...(options.maxRepairAttempts === undefined
          ? {}
          : { maxRepairAttempts: options.maxRepairAttempts }),
      },
    )
  }

  async health(workspaceId: string): Promise<GatewayHealth> {
    const day = this.#day()
    const spend = await spendToday(this.#db, workspaceId, day)
    const breaker = this.#circuits.for(this.#config.tiers.standard.endpoint)
    const online = this.#config.offline !== true && breaker.state() !== 'open'

    // Budget rows are created lazily by the first reservation of the day, so before any
    // call `capMicroUsd` is 0. Reporting "0 remaining" then would badge the UI as
    // *exhausted* when it actually means *untouched* — the opposite of the truth, every
    // morning until the first model call. Fall back to the configured cap.
    const cap = spend.capMicroUsd > 0 ? spend.capMicroUsd : this.#config.defaultCapMicroUsd

    return {
      online,
      circuit: breaker.state(),
      spentTodayMicroUsd: spend.spentMicroUsd,
      budgetRemainingMicroUsd: Math.max(0, cap - spend.spentMicroUsd),
    }
  }

  /**
   * Token streaming for the chat surface.
   *
   * The reservation is taken *before* the first byte and reconciled after the last, so a
   * stream obeys C7 exactly like a unary call. Deltas are passed through unmodified.
   */
  async *stream(
    request: GatewayRequest,
  ): AsyncGenerator<
    | { type: 'delta'; text: string }
    | { type: 'done'; meta: GatewayResult<string>['meta'] }
    | { type: 'error'; error: GatewayFailure }
  > {
    const row = routingFor(request.feature)
    const requestedTier = request.tier ?? row.tier
    const day = this.#day()

    const gate = this.#gateOffline(requestedTier)
    if (gate !== null) {
      yield { type: 'error', error: gate }
      return
    }

    const reservation = await this.#reserve(request, row, requestedTier, day)
    if (!reservation.ok) {
      yield { type: 'error', error: reservation.error }
      return
    }

    const held = reservation.value
    const endpoint = this.#config.tiers[held.tier]
    const adapter = this.#adapters[endpoint.providerId]
    const startedAt = this.#now()

    if (adapter === undefined) {
      await this.#settle(request, day, held, 'error', 0, 0, 0, 'adapter_missing', null)
      yield {
        type: 'error',
        error: gatewayFailure('PROVIDER_ERROR', `No adapter registered for "${endpoint.providerId}"`),
      }
      return
    }

    let text = ''
    let inputTokens = 0
    let outputTokens = 0

    try {
      for await (const event of adapter.stream(this.#adapterCall(request, endpoint, held.model, null))) {
        if (event.type === 'delta') {
          text += event.text
          yield { type: 'delta', text: event.text }
        } else {
          inputTokens = event.result.inputTokens
          outputTokens = event.result.outputTokens
          text = event.result.text
        }
      }
    } catch (error) {
      const failure = this.#recordProviderFailure(endpoint.endpoint, error)
      await this.#settle(
        request,
        day,
        held,
        failure.kind === 'CANCELLED' ? 'error' : 'error',
        0,
        inputTokens,
        outputTokens,
        failure.kind.toLowerCase(),
        null,
      )
      yield { type: 'error', error: failure }
      return
    }

    this.#circuits.for(endpoint.endpoint).recordSuccess()
    const cost = this.#cost(endpoint, held.model, inputTokens, outputTokens)
    const latencyMs = this.#now() - startedAt
    await this.#settle(request, day, held, 'ok', cost, inputTokens, outputTokens, null, {
      requestJson: JSON.stringify(request.prompt.inputs),
      responseJson: text,
    })

    yield {
      type: 'done',
      meta: {
        modelCallId: held.modelCallId,
        provider: held.provider,
        model: held.model,
        tier: held.tier,
        degradedFrom: held.degradedFrom,
        cached: false,
        inputTokens,
        outputTokens,
        costMicroUsd: cost,
        latencyMs,
        attempts: 1,
      },
    }
  }

  // -------------------------------------------------------------------------
  // Internals

  #day(): string {
    return dayKey(this.#now(), this.#config.timeZone ?? 'UTC')
  }

  #capFor(feature: FeatureId): number {
    return this.#config.featureCaps?.[feature] ?? this.#config.defaultCapMicroUsd
  }

  #cost(endpoint: TierEndpoint, model: string, inputTokens: number, outputTokens: number): number {
    const price = endpoint.local ? FREE_PRICE : priceFor(this.#prices, model)
    return costMicroUsd(price, inputTokens, outputTokens)
  }

  /**
   * Pre-flight offline / circuit check.
   *
   * Runs *before* the reservation so an unreachable provider never takes the write lock
   * or burns a reservation that the janitor would have to clean up.
   */
  #gateOffline(tier: TaskTier): GatewayFailure | null {
    if (this.#config.offline === true) {
      return gatewayFailure('OFFLINE', 'NEXUS is running offline; serving the algorithmic floor')
    }
    const endpoint = this.#config.tiers[tier]
    const breaker = this.#circuits.for(endpoint.endpoint)
    if (!breaker.allow()) {
      return gatewayFailure('CIRCUIT_OPEN', `Circuit open for ${endpoint.endpoint}`, {
        retryAfterMs: breaker.retryAfterMs(),
      })
    }
    return null
  }

  #adapterCall(
    request: GatewayRequest,
    endpoint: TierEndpoint,
    model: string,
    jsonSchema: { name: string; schema: JsonSchema } | null,
    messages?: readonly PromptMessage[],
    system?: string | null,
  ): AdapterCall {
    return {
      model,
      system: system === undefined ? request.prompt.system : system,
      messages: messages ?? request.prompt.messages,
      maxOutputTokens: request.prompt.maxOutputTokens ?? endpoint.maxOutputTokens,
      temperature: request.prompt.temperature ?? null,
      jsonSchema,
      signal: request.signal ?? null,
    }
  }

  async #reserve(
    request: GatewayRequest,
    row: RoutingRow,
    requestedTier: TaskTier,
    day: string,
  ): Promise<Result<Awaited<ReturnType<typeof reserve>> extends Result<infer R, unknown> ? R : never, GatewayFailure>> {
    const promptChars = promptSize(request.prompt.system, request.prompt.messages)

    return reserve(this.#db, {
      workspaceId: request.workspaceId,
      day,
      feature: request.feature,
      requestedTier,
      downgradable: row.downgradable,
      defaultCapMicroUsd: this.#capFor(request.feature),
      plan: (tier) => {
        const endpoint = this.#config.tiers[tier]
        const price = endpoint.local ? FREE_PRICE : priceFor(this.#prices, endpoint.model)
        const maxOut = request.prompt.maxOutputTokens ?? endpoint.maxOutputTokens
        return {
          provider: endpoint.providerId,
          model: endpoint.model,
          estMicroUsd: estimateMicroUsd(price, promptChars, maxOut),
        }
      },
      trace: {
        promptKey: request.prompt.promptKey,
        promptVersion: request.prompt.version,
        correlationId: request.correlationId ?? null,
        agentRunId: request.agentRunId ?? null,
        jobId: request.jobId ?? null,
      },
    })
  }

  async #settle(
    request: GatewayRequest,
    day: string,
    held: { modelCallId: string; estMicroUsd: number },
    status: 'ok' | 'error' | 'timeout',
    cost: number,
    inputTokens: number,
    outputTokens: number,
    errorKind: string | null,
    payload: { requestJson: string; responseJson: string } | null,
  ): Promise<void> {
    await reconcile(this.#db, {
      workspaceId: request.workspaceId,
      day,
      feature: request.feature,
      modelCallId: held.modelCallId,
      estMicroUsd: held.estMicroUsd,
      status,
      costMicroUsd: cost,
      inputTokens,
      outputTokens,
      latencyMs: 0,
      errorKind,
      cacheHit: false,
      payload: this.#config.persistPayloads === true ? payload : null,
    })
  }

  #recordProviderFailure(endpoint: string, error: unknown): GatewayFailure {
    if (error instanceof ProviderError) {
      if (error.message === 'Request cancelled by caller') {
        // Caller cancellation says nothing about endpoint health, so it must not push the
        // breaker towards open — otherwise a user closing three chat tabs looks exactly
        // like an outage and takes every background feature down with it.
        return gatewayFailure('CANCELLED', error.message)
      }
      this.#circuits.for(endpoint).recordFailure({
        timedOut: error.timedOut,
        retryAfterMs: error.retryAfterMs,
      })
      return gatewayFailure('PROVIDER_ERROR', error.message, {
        status: error.status,
        endpoint,
      })
    }

    this.#circuits.for(endpoint).recordFailure()
    return gatewayFailure(
      'PROVIDER_ERROR',
      error instanceof Error ? error.message : String(error),
      { endpoint },
    )
  }

  /**
   * One reserved, executed, reconciled model call.
   *
   * Everything before the `adapter.complete` await holds no lock; everything after
   * reacquires it only long enough to settle. That shape is the whole of C7 step 6–8.
   */
  async #attempt(
    request: GatewayRequest,
    row: RoutingRow,
    requestedTier: TaskTier,
    day: string,
    jsonSchema: { name: string; schema: JsonSchema } | null,
    messages: readonly PromptMessage[],
  ): Promise<Result<AttemptOutcome, GatewayFailure>> {
    const reservation = await this.#reserve(request, row, requestedTier, day)
    if (!reservation.ok) return err(reservation.error)
    const held = reservation.value

    const endpoint = this.#config.tiers[held.tier]
    const adapter = this.#adapters[endpoint.providerId]
    if (adapter === undefined) {
      await this.#settle(request, day, held, 'error', 0, 0, 0, 'adapter_missing', null)
      return err(gatewayFailure('PROVIDER_ERROR', `No adapter registered for "${endpoint.providerId}"`))
    }

    const startedAt = this.#now()
    let result
    try {
      result = await adapter.complete(
        this.#adapterCall(request, endpoint, held.model, jsonSchema, messages),
      )
    } catch (error) {
      const failure = this.#recordProviderFailure(endpoint.endpoint, error)
      const status = failure.kind === 'PROVIDER_ERROR' && isTimeout(error) ? 'timeout' : 'error'
      await this.#settle(request, day, held, status, 0, 0, 0, failure.kind.toLowerCase(), null)
      return err(failure)
    }

    this.#circuits.for(endpoint.endpoint).recordSuccess()
    const cost = this.#cost(endpoint, held.model, result.inputTokens, result.outputTokens)
    const latencyMs = this.#now() - startedAt

    await reconcile(this.#db, {
      workspaceId: request.workspaceId,
      day,
      feature: request.feature,
      modelCallId: held.modelCallId,
      estMicroUsd: held.estMicroUsd,
      status: 'ok',
      costMicroUsd: cost,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      latencyMs,
      errorKind: null,
      cacheHit: false,
      payload:
        this.#config.persistPayloads === true
          ? { requestJson: JSON.stringify({ system: request.prompt.system, messages }), responseJson: result.text }
          : null,
    })

    return ok({
      raw: result.text,
      modelCallId: held.modelCallId,
      tier: held.tier,
      degradedFrom: held.degradedFrom,
      provider: held.provider,
      model: held.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costMicroUsd: cost,
      latencyMs,
    })
  }

  async #run<TOut>(
    request: GatewayRequest,
    jsonSchema: { name: string; schema: JsonSchema } | null,
    validate: (raw: string) => Result<TOut, { message: string; issues: string }>,
    repair?: { schema: z.ZodType<TOut>; maxRepairAttempts?: number },
  ): Promise<Result<GatewayResult<TOut>, GatewayFailure>> {
    const row = routingFor(request.feature)
    const requestedTier = request.tier ?? row.tier
    const day = this.#day()
    const now = this.#now()

    // --- Cache -------------------------------------------------------------
    // The tier used for the key comes from an *advisory* budget read, not the write lock.
    // A cache hit must not serialise behind the budget mutex: enrichment runs thousands of
    // content-addressed lookups and making each one contend for the write lock would make
    // the cache slower than the thing it replaces. If the advisory tier disagrees with the
    // authoritative one the cost is a single missed hit — never a wrong charge.
    const policy = resolveCachePolicy(request, row)
    let key: string | null = null

    if (policy.mode === 'read-write') {
      const peek = await peekBudget(
        this.#db,
        request.workspaceId,
        day,
        request.feature,
        this.#capFor(request.feature),
      )
      const likelyTier = degradeTier(requestedTier, peek.spentMicroUsd, peek.capMicroUsd, row.downgradable)
      key = cacheKey({
        promptKey: request.prompt.promptKey,
        promptVersion: request.prompt.version,
        model: this.#config.tiers[likelyTier].model,
        inputs: request.prompt.inputs,
      })

      const hit = await readCache(this.#db, key, now)
      if (hit !== null) {
        const validated = validate(hit.responseJson)
        if (validated.ok) {
          const modelCallId = await this.#recordCacheHit(request, day, likelyTier)
          return ok({
            value: validated.value,
            raw: hit.responseJson,
            meta: {
              modelCallId,
              provider: this.#config.tiers[likelyTier].providerId,
              model: this.#config.tiers[likelyTier].model,
              tier: likelyTier,
              degradedFrom: likelyTier === requestedTier ? null : requestedTier,
              cached: true,
              inputTokens: 0,
              outputTokens: 0,
              costMicroUsd: 0,
              latencyMs: 0,
              attempts: 0,
            },
          })
        }
        // A cached value that no longer satisfies the schema means the schema changed
        // without a prompt-version bump. Treat it as a miss rather than poisoning the
        // caller, and let the fresh write below overwrite the stale entry.
      }
    }

    // --- Offline / circuit -------------------------------------------------
    // Checked after the cache: a cached answer is a perfectly good answer offline, and
    // refusing to serve one would make NEXUS *less* useful with the cable unplugged.
    const gate = this.#gateOffline(requestedTier)
    if (gate !== null) return err(gate)

    // --- Call, validate, repair -------------------------------------------
    const maxRepairs =
      repair === undefined
        ? 0
        : Math.min(
            MAX_REPAIR_ATTEMPTS,
            Math.max(0, repair.maxRepairAttempts ?? (requestedTier === 'reasoning' ? 2 : 1)),
          )

    let messages: readonly PromptMessage[] = request.prompt.messages
    let attempts = 0
    let totalCost = 0
    let totalIn = 0
    let totalOut = 0
    let totalLatency = 0
    let lastIssues = ''

    for (let attempt = 0; attempt <= maxRepairs; attempt += 1) {
      const outcome = await this.#attempt(request, row, requestedTier, day, jsonSchema, messages)
      if (!outcome.ok) return err(outcome.error)

      attempts += 1
      totalCost += outcome.value.costMicroUsd
      totalIn += outcome.value.inputTokens
      totalOut += outcome.value.outputTokens
      totalLatency += outcome.value.latencyMs

      const validated = validate(outcome.value.raw)
      if (validated.ok) {
        if (key !== null && policy.mode === 'read-write') {
          await writeCache(
            this.#db,
            {
              key,
              workspaceId: request.workspaceId,
              promptKey: request.prompt.promptKey,
              promptVersion: request.prompt.version,
              responseJson: outcome.value.raw,
              tokensSaved: outcome.value.inputTokens + outcome.value.outputTokens,
              ttlSeconds: policy.ttlSeconds,
            },
            now,
          )
        }

        return ok({
          value: validated.value,
          raw: outcome.value.raw,
          meta: {
            modelCallId: outcome.value.modelCallId,
            provider: outcome.value.provider,
            model: outcome.value.model,
            tier: outcome.value.tier,
            degradedFrom: outcome.value.degradedFrom,
            cached: false,
            inputTokens: totalIn,
            outputTokens: totalOut,
            costMicroUsd: totalCost,
            latencyMs: totalLatency,
            attempts,
          },
        })
      }

      lastIssues = validated.error.issues

      // Re-prompt with the actual validation issues. Showing the model *what* failed
      // rather than just "try again" is the difference between a repair that converges and
      // one that produces the same broken shape twice at full price.
      messages = [
        ...request.prompt.messages,
        { role: 'assistant', content: outcome.value.raw },
        {
          role: 'user',
          content:
            `Your previous output failed schema validation:\n${lastIssues}\n\n` +
            'Return only a JSON object that satisfies the schema. No prose, no markdown fences.',
        },
      ]
    }

    return err(
      gatewayFailure('SCHEMA_MISMATCH', 'Model output failed schema validation after repair', {
        attempts,
        issues: lastIssues,
        costMicroUsd: totalCost,
      }),
    )
  }

  /** A cache hit is still a recorded call — that is how the Inspector proves the cache's worth. */
  async #recordCacheHit(request: GatewayRequest, day: string, tier: TaskTier): Promise<string> {
    const endpoint = this.#config.tiers[tier]
    const id = newId()
    await this.#db.prisma.modelCall.create({
      data: {
        id,
        workspaceId: request.workspaceId,
        day,
        feature: request.feature,
        tier,
        provider: endpoint.providerId,
        model: endpoint.model,
        promptKey: request.prompt.promptKey,
        promptVersion: request.prompt.version,
        estMicroUsd: 0,
        costMicroUsd: 0,
        status: 'ok',
        cacheHit: true,
        correlationId: request.correlationId ?? null,
        agentRunId: request.agentRunId ?? null,
        jobId: request.jobId ?? null,
      },
    })
    return id
  }
}

// ---------------------------------------------------------------------------
// Helpers

function promptSize(system: string | null, messages: readonly PromptMessage[]): number {
  return (system?.length ?? 0) + messages.reduce((total, message) => total + message.content.length, 0)
}

function resolveCachePolicy(
  request: GatewayRequest,
  row: RoutingRow,
): { mode: 'bypass' } | { mode: 'read-write'; ttlSeconds: number | null } {
  if (request.cache?.mode === 'bypass') return { mode: 'bypass' }
  if (request.cache?.mode === 'read-write') {
    return { mode: 'read-write', ttlSeconds: request.cache.ttlSeconds ?? null }
  }
  return row.cache.mode === 'bypass' ? { mode: 'bypass' } : { mode: 'read-write', ttlSeconds: row.cache.ttlSeconds }
}

function isTimeout(error: unknown): boolean {
  return error instanceof ProviderError && error.timedOut
}

/**
 * Parse then validate, keeping the two failure modes distinguishable in the repair prompt.
 *
 * "Not JSON at all" and "JSON with the wrong shape" need different corrections from the
 * model, and collapsing them into one message makes the repair attempt guess.
 */
function parseAndValidate<TOut>(
  schema: z.ZodType<TOut>,
  raw: string,
): Result<TOut, { message: string; issues: string }> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return err({ message: 'Response was not valid JSON', issues: 'The response was not valid JSON.' })
  }

  const result = schema.safeParse(parsed)
  if (result.success) return ok(result.data)

  const issues = result.error.issues
    .map((issue) => `- ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n')
  return err({ message: 'Response failed schema validation', issues })
}

import { z } from 'zod'
import { extractJsonBlock } from '../json-schema.ts'
import {
  ProviderError,
  type AdapterCall,
  type AdapterResult,
  type AdapterStreamEvent,
  type ProviderAdapter,
} from '../types.ts'
import { postJson, postStream, sseData } from './http.ts'

/**
 * OpenAI-compatible `/v1/chat/completions` adapter.
 *
 * This is the adapter that makes ADR-000's "local-first" claim literally true rather than
 * aspirational. llama.cpp's server, Ollama, LM Studio, and vLLM all speak this shape, so
 * pointing `baseUrl` at `http://localhost:11434/v1` gives NEXUS a complete intelligence
 * stack with **no external network dependency at all** — no code change, no second code
 * path, no feature loss. It is the same adapter a hosted provider would use.
 *
 * Structured output degrades in two steps: `response_format: json_schema` when the server
 * advertises it, otherwise a schema appended to the system prompt plus balanced-block
 * extraction. Local servers vary wildly in what they support, and the difference between
 * "works" and "silently returns prose" has to be handled here rather than surprising the
 * caller.
 */

export interface OpenAiCompatibleOptions {
  readonly baseUrl: string
  readonly apiKey?: string | null
  readonly timeoutMs?: number
  /** Server advertises `response_format: { type: 'json_schema' }`. */
  readonly supportsResponseFormat?: boolean
  readonly temperatureSupported?: boolean
}

const usageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative().default(0),
    completion_tokens: z.number().int().nonnegative().default(0),
  })
  // Local servers frequently omit usage entirely. Zero tokens then means zero cost, which
  // is correct for a local model and merely under-reports load for a remote one.
  .default({ prompt_tokens: 0, completion_tokens: 0 })

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().default(null) }),
        finish_reason: z.string().nullable().default(null),
      }),
    )
    .min(1),
  usage: usageSchema,
})

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  readonly id = 'openai-compatible' as const
  readonly supportsNativeStructuredOutput: boolean

  #baseUrl: string
  #apiKey: string | null
  #timeoutMs: number
  #temperatureSupported: boolean

  constructor(options: OpenAiCompatibleOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.#apiKey = options.apiKey ?? null
    this.#timeoutMs = options.timeoutMs ?? 120_000
    this.#temperatureSupported = options.temperatureSupported ?? true
    this.supportsNativeStructuredOutput = options.supportsResponseFormat ?? false
  }

  #headers(): Record<string, string> {
    // A local server usually needs no credential at all — and sending an empty bearer
    // token makes some of them 401, so omit the header rather than send a blank one.
    return this.#apiKey === null ? {} : { authorization: `Bearer ${this.#apiKey}` }
  }

  #body(call: AdapterCall, stream: boolean): Record<string, unknown> {
    const messages: { role: string; content: string }[] = []

    let system = call.system
    if (call.jsonSchema !== null && !this.supportsNativeStructuredOutput) {
      const instruction =
        'Reply with a single JSON object matching this JSON Schema and nothing else. ' +
        'No prose, no markdown fences.\n' +
        JSON.stringify(call.jsonSchema.schema)
      system = system === null ? instruction : `${system}\n\n${instruction}`
    }
    if (system !== null) messages.push({ role: 'system', content: system })
    for (const message of call.messages) messages.push({ role: message.role, content: message.content })

    const body: Record<string, unknown> = {
      model: call.model,
      messages,
      max_tokens: call.maxOutputTokens,
    }
    if (stream) {
      body['stream'] = true
      // Without this most servers omit usage on the final chunk, and a stream with no
      // token counts reconciles to zero cost — a silent hole in the spend meter.
      body['stream_options'] = { include_usage: true }
    }
    if (this.#temperatureSupported && call.temperature !== null) body['temperature'] = call.temperature

    if (call.jsonSchema !== null && this.supportsNativeStructuredOutput) {
      body['response_format'] = {
        type: 'json_schema',
        json_schema: { name: call.jsonSchema.name, schema: call.jsonSchema.schema, strict: true },
      }
    }

    return body
  }

  async complete(call: AdapterCall): Promise<AdapterResult> {
    const raw = await postJson({
      url: `${this.#baseUrl}/chat/completions`,
      headers: this.#headers(),
      body: this.#body(call, false),
      signal: call.signal,
      timeoutMs: this.#timeoutMs,
    })

    const parsed = completionSchema.safeParse(raw)
    if (!parsed.success) {
      throw new ProviderError(`Unrecognised chat-completions response: ${parsed.error.message}`)
    }

    const choice = parsed.data.choices[0]
    if (choice === undefined) throw new ProviderError('chat-completions response had no choices')

    const content = choice.message.content ?? ''

    return {
      text: call.jsonSchema === null ? content : (extractJsonBlock(content) ?? content),
      inputTokens: parsed.data.usage.prompt_tokens,
      outputTokens: parsed.data.usage.completion_tokens,
      stopReason: choice.finish_reason,
    }
  }

  async *stream(call: AdapterCall): AsyncIterable<AdapterStreamEvent> {
    const response = await postStream({
      url: `${this.#baseUrl}/chat/completions`,
      headers: this.#headers(),
      body: this.#body(call, true),
      signal: call.signal,
      timeoutMs: this.#timeoutMs,
    })

    let text = ''
    let inputTokens = 0
    let outputTokens = 0
    let stopReason: string | null = null

    for await (const data of sseData(response)) {
      if (data === '[DONE]' || data === '') continue

      let event: unknown
      try {
        event = JSON.parse(data)
      } catch {
        continue
      }
      if (typeof event !== 'object' || event === null) continue

      const record = event as Record<string, unknown>
      const usage = record['usage']
      if (typeof usage === 'object' && usage !== null) {
        const usageRecord = usage as Record<string, unknown>
        const prompt = usageRecord['prompt_tokens']
        const completion = usageRecord['completion_tokens']
        if (typeof prompt === 'number') inputTokens = prompt
        if (typeof completion === 'number') outputTokens = completion
      }

      const choices = record['choices']
      if (!Array.isArray(choices)) continue
      const first: unknown = choices[0]
      if (typeof first !== 'object' || first === null) continue

      const choice = first as Record<string, unknown>
      const finish = choice['finish_reason']
      if (typeof finish === 'string') stopReason = finish

      const delta = choice['delta']
      if (typeof delta !== 'object' || delta === null) continue
      const chunk = (delta as Record<string, unknown>)['content']
      if (typeof chunk === 'string' && chunk !== '') {
        text += chunk
        yield { type: 'delta', text: chunk }
      }
    }

    const final = call.jsonSchema === null ? text : (extractJsonBlock(text) ?? text)
    yield { type: 'final', result: { text: final, inputTokens, outputTokens, stopReason } }
  }
}

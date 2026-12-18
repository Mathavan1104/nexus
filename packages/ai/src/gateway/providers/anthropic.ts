import { z } from 'zod'
import {
  ProviderError,
  type AdapterCall,
  type AdapterResult,
  type AdapterStreamEvent,
  type ProviderAdapter,
} from '../types.ts'
import { postJson, postStream, sseData } from './http.ts'

/**
 * Anthropic Messages API adapter (doc 04 §2.2, primary provider).
 *
 * Structured output uses **forced tool use**: the JSON Schema becomes a tool definition
 * and `tool_choice` pins it, so the model physically cannot answer in prose. That is
 * stronger than asking politely for JSON and is why the repair loop in the gateway is a
 * safety net rather than the primary mechanism.
 */

export const ANTHROPIC_VERSION = '2023-06-01'
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com'

/**
 * Models that reject sampling parameters with HTTP 400.
 *
 * `temperature`, `top_p`, and `top_k` were **removed** on the current frontier models —
 * sending any of them fails the request outright. This bit us conceptually in doc 04
 * §2.3, which specifies re-prompting the repair attempt "at temperature 0": on
 * `claude-opus-4-8` that turns every schema repair into a 400, so the repair path would
 * have failed 100% of the time in production while passing any test with a fake adapter.
 *
 * Rather than enumerate an ever-growing deny list, the adapter drops `temperature` unless
 * the tier config opts in via `temperatureSupported`. Silence is the safe default here:
 * omitting the parameter is valid on every model, sending it is not.
 */
export interface AnthropicOptions {
  readonly apiKey: string
  readonly baseUrl?: string
  readonly timeoutMs?: number
  /** Send `temperature` when the caller supplies one. Off by default — see above. */
  readonly temperatureSupported?: boolean
  /**
   * Adaptive thinking (`thinking: {type:'adaptive'}`). The fixed `budget_tokens` form is
   * removed on current models and 400s; adaptive is the supported replacement. Thinking
   * tokens bill as output, which the reservation already covers because the estimate
   * prices output at the full `maxOutputTokens`.
   */
  readonly adaptiveThinking?: boolean
}

const usageSchema = z.object({
  input_tokens: z.number().int().nonnegative().default(0),
  output_tokens: z.number().int().nonnegative().default(0),
})

const contentBlockSchema = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), name: z.string(), input: z.unknown() }),
  z.object({ type: z.string() }).passthrough(),
])

const messageSchema = z.object({
  content: z.array(contentBlockSchema),
  stop_reason: z.string().nullable().default(null),
  usage: usageSchema,
})

const STRUCTURED_TOOL_DESCRIPTION =
  'Record the result. You must call this tool exactly once with the required fields.'

export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const
  readonly supportsNativeStructuredOutput = true

  #apiKey: string
  #baseUrl: string
  #timeoutMs: number
  #temperatureSupported: boolean
  #adaptiveThinking: boolean

  constructor(options: AnthropicOptions) {
    this.#apiKey = options.apiKey
    this.#baseUrl = (options.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '')
    this.#timeoutMs = options.timeoutMs ?? 120_000
    this.#temperatureSupported = options.temperatureSupported ?? false
    this.#adaptiveThinking = options.adaptiveThinking ?? false
  }

  #headers(): Record<string, string> {
    return {
      'x-api-key': this.#apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
    }
  }

  #body(call: AdapterCall, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: call.model,
      max_tokens: call.maxOutputTokens,
      messages: call.messages.map((message) => ({ role: message.role, content: message.content })),
    }

    if (call.system !== null) body['system'] = call.system
    if (stream) body['stream'] = true
    if (this.#temperatureSupported && call.temperature !== null) body['temperature'] = call.temperature

    if (call.jsonSchema !== null) {
      body['tools'] = [
        {
          name: call.jsonSchema.name,
          description: STRUCTURED_TOOL_DESCRIPTION,
          input_schema: call.jsonSchema.schema,
        },
      ]
      body['tool_choice'] = { type: 'tool', name: call.jsonSchema.name }
    } else if (this.#adaptiveThinking) {
      // Thinking and a forced `tool_choice` are an awkward pair, and structured calls are
      // extraction work where reasoning depth buys little. Enable it only for free-form
      // generation, where it is what the reasoning tier is for.
      body['thinking'] = { type: 'adaptive' }
    }

    return body
  }

  async complete(call: AdapterCall): Promise<AdapterResult> {
    const raw = await postJson({
      url: `${this.#baseUrl}/v1/messages`,
      headers: this.#headers(),
      body: this.#body(call, false),
      signal: call.signal,
      timeoutMs: this.#timeoutMs,
    })

    const parsed = messageSchema.safeParse(raw)
    if (!parsed.success) {
      throw new ProviderError(`Unrecognised Anthropic response shape: ${parsed.error.message}`)
    }

    const message = parsed.data
    const text = extractText(message.content, call.jsonSchema !== null)

    return {
      text,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      stopReason: message.stop_reason,
    }
  }

  async *stream(call: AdapterCall): AsyncIterable<AdapterStreamEvent> {
    const response = await postStream({
      url: `${this.#baseUrl}/v1/messages`,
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
      const event = safeJson(data)
      if (event === null) continue

      const type = readString(event, 'type')
      if (type === 'message_start') {
        const message = readRecord(event, 'message')
        const usage = message === null ? null : readRecord(message, 'usage')
        if (usage !== null) inputTokens = readNumber(usage, 'input_tokens') ?? 0
      } else if (type === 'content_block_delta') {
        const delta = readRecord(event, 'delta')
        if (delta === null) continue
        // `text_delta` for prose, `input_json_delta` for a forced-tool structured reply.
        const chunk = readString(delta, 'text') ?? readString(delta, 'partial_json')
        if (chunk !== undefined) {
          text += chunk
          yield { type: 'delta', text: chunk }
        }
      } else if (type === 'message_delta') {
        const usage = readRecord(event, 'usage')
        if (usage !== null) outputTokens = readNumber(usage, 'output_tokens') ?? outputTokens
        const delta = readRecord(event, 'delta')
        if (delta !== null) stopReason = readString(delta, 'stop_reason') ?? stopReason
      } else if (type === 'error') {
        throw new ProviderError(`Anthropic stream error: ${data.slice(0, 300)}`)
      }
    }

    yield { type: 'final', result: { text, inputTokens, outputTokens, stopReason } }
  }
}

type Block = z.infer<typeof contentBlockSchema>

/**
 * Structured calls return the object in `tool_use.input`, free-form calls in `text`.
 *
 * Serialising the tool input back to JSON keeps one contract for the gateway: it always
 * receives a string and always runs the same Zod validation over it, whether the shape
 * came from forced tool use, `response_format`, or a prose reply we had to dig JSON out
 * of. Three producers, one validation path.
 */
function extractText(blocks: readonly Block[], structured: boolean): string {
  if (structured) {
    for (const block of blocks) {
      if ('type' in block && block.type === 'tool_use' && 'input' in block) {
        return JSON.stringify(block.input)
      }
    }
    // Fall through: a model that ignored `tool_choice` still produced *something*, and
    // letting the gateway's schema validation reject it gives a far better trace than an
    // empty string would.
  }

  return blocks
    .filter((block): block is { type: 'text'; text: string } => 'text' in block && block.type === 'text')
    .map((block) => block.text)
    .join('')
}

function safeJson(text: string): Record<string, unknown> | null {
  if (text === '' || text === '[DONE]') return null
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' ? value : undefined
}

function readNumber(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' ? value : undefined
}

function readRecord(source: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = source[key]
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

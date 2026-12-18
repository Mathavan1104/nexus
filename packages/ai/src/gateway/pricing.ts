/**
 * Model pricing in integer micro-USD (CONTRACTS C2).
 *
 * Cents were the original draft and were a verified defect: a real $0.0021 call rounds to
 * **zero** cents, so the Inspector's spend meter reads zero forever while the money leaves
 * anyway. Micro-USD (1 USD = 1_000_000) holds every price we care about as an integer.
 *
 * Prices live in data, not in code paths (doc 04 §2.5) — they change on the provider's
 * schedule, and a price change should be a config edit, not a release.
 */

export interface ModelPrice {
  /** Micro-USD per one million input tokens. */
  readonly inputMicroUsdPerMTok: number
  /** Micro-USD per one million output tokens. */
  readonly outputMicroUsdPerMTok: number
}

export type PriceTable = Readonly<Record<string, ModelPrice>>

/** A model served by a local server (llama.cpp, Ollama, LM Studio, vLLM) costs nothing. */
export const FREE_PRICE: ModelPrice = { inputMicroUsdPerMTok: 0, outputMicroUsdPerMTok: 0 }

/**
 * Published list prices as of 2026-07, in micro-USD per million tokens.
 * `$5.00 / MTok` ⇒ `5_000_000`.
 */
export const DEFAULT_PRICE_TABLE: PriceTable = {
  'claude-opus-4-8': { inputMicroUsdPerMTok: 5_000_000, outputMicroUsdPerMTok: 25_000_000 },
  'claude-opus-4-7': { inputMicroUsdPerMTok: 5_000_000, outputMicroUsdPerMTok: 25_000_000 },
  'claude-sonnet-5': { inputMicroUsdPerMTok: 3_000_000, outputMicroUsdPerMTok: 15_000_000 },
  'claude-sonnet-4-6': { inputMicroUsdPerMTok: 3_000_000, outputMicroUsdPerMTok: 15_000_000 },
  'claude-haiku-4-5': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 },
  'claude-haiku-4-5-20251001': { inputMicroUsdPerMTok: 1_000_000, outputMicroUsdPerMTok: 5_000_000 },
}

/**
 * Price for an unknown model.
 *
 * Deliberately the most expensive row in the table rather than zero. An unpriced model
 * that costs nothing is a model that spends without ever tripping the cap — the exact
 * failure the reservation protocol exists to prevent. Over-charging an unknown model
 * makes the budget conservative and the misconfiguration visible in the Inspector;
 * under-charging makes it invisible until the bill arrives.
 */
export const UNKNOWN_MODEL_PRICE: ModelPrice = {
  inputMicroUsdPerMTok: 5_000_000,
  outputMicroUsdPerMTok: 25_000_000,
}

export function priceFor(table: PriceTable, model: string): ModelPrice {
  return table[model] ?? UNKNOWN_MODEL_PRICE
}

/** Actual cost of a completed call. Rounded up so a long tail of sub-micro calls cannot sum to less than it cost. */
export function costMicroUsd(price: ModelPrice, inputTokens: number, outputTokens: number): number {
  const input = Math.ceil((inputTokens * price.inputMicroUsdPerMTok) / 1_000_000)
  const output = Math.ceil((outputTokens * price.outputMicroUsdPerMTok) / 1_000_000)
  return input + output
}

/**
 * Rough token count from character length.
 *
 * 3 chars/token is deliberately pessimistic — real English runs nearer 4, code nearer 3.5.
 * The asymmetry is the point: this number only ever feeds a *reservation*, which is
 * reconciled against actual usage milliseconds later. Over-reserving costs a caller a
 * momentarily tighter budget; under-reserving lets a call slip past the cap, which is the
 * one outcome the protocol exists to make impossible.
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 3)
}

/**
 * Pre-call estimate. Output is charged at the full `maxOutputTokens` the request permits,
 * because that is genuinely the worst case and the surplus is refunded on reconcile.
 */
export function estimateMicroUsd(
  price: ModelPrice,
  promptChars: number,
  maxOutputTokens: number,
): number {
  return costMicroUsd(price, estimateTokens(promptChars), maxOutputTokens)
}

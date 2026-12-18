/**
 * @nexus/ai — the ModelGateway (ADR-009) and everything that guards it.
 *
 * This package owns the single socket out of NEXUS. Every other package reaches models
 * through `ModelGateway`; nothing else in the codebase may call `fetch` (enforced by
 * lint in packages/config/eslint.base.js), so provider access, budget enforcement,
 * caching, and the offline story all have exactly one place to live.
 */

export * from './gateway/types.ts'
export * from './gateway/routing.ts'
export * from './gateway/pricing.ts'
export * from './gateway/canonical.ts'
export * from './gateway/cache.ts'
export * from './gateway/budget.ts'
export * from './gateway/circuit.ts'
export * from './gateway/json-schema.ts'
export * from './gateway/gateway.ts'

export { AnthropicAdapter, type AnthropicOptions } from './gateway/providers/anthropic.ts'
export {
  OpenAiCompatibleAdapter,
  type OpenAiCompatibleOptions,
} from './gateway/providers/openai-compatible.ts'

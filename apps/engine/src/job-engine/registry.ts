import type { JobHandlerSpec } from '@nexus/core'

/**
 * The JobHandlerRegistry (doc 02 §9's plugin pattern).
 *
 * Modules register their handlers here at boot rather than the engine importing every
 * module — that inversion is what lets a new bounded context add background work without
 * touching the kernel.
 */
export class JobHandlerRegistry {
  readonly #handlers = new Map<string, JobHandlerSpec<never>>()

  register<T>(spec: JobHandlerSpec<T>): this {
    if (this.#handlers.has(spec.type)) {
      throw new Error(`Duplicate job handler for type "${spec.type}"`)
    }
    this.#handlers.set(spec.type, spec as unknown as JobHandlerSpec<never>)
    return this
  }

  get(type: string): JobHandlerSpec<never> | undefined {
    return this.#handlers.get(type)
  }

  has(type: string): boolean {
    return this.#handlers.has(type)
  }

  types(): string[] {
    return [...this.#handlers.keys()]
  }

  /**
   * Default per-type concurrency. Types that call the model gateway default to 1 so a
   * burst of background enrichment cannot saturate the LLM budget and starve the
   * interactive path.
   */
  concurrencyFor(type: string): number {
    const spec = this.#handlers.get(type)
    if (spec?.concurrency !== undefined) return spec.concurrency
    return type.startsWith('model.') || type.startsWith('enrich.') ? 1 : 2
  }
}

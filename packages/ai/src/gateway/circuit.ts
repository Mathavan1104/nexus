/**
 * Per-endpoint circuit breaker and offline detection (doc 04 §2.5).
 *
 * Two failure shapes, one policy. A laptop with the lid closed and a provider returning
 * 500s are indistinguishable from the caller's seat, and both demand the same response:
 * fall back to the algorithmic floor. So the breaker reports a single `online` bit, and
 * `ModelGateway` maps an open circuit onto the same `OFFLINE_DEGRADED` error as a genuine
 * disconnect. One degradation path, exercised constantly, instead of two where the second
 * is only exercised during an incident.
 */

export const CIRCUIT_STATES = ['closed', 'open', 'half-open'] as const
export type CircuitState = (typeof CIRCUIT_STATES)[number]

export interface CircuitOptions {
  /** Failures inside `rollingWindowMs` that trip the breaker. */
  readonly failureThreshold?: number
  /** Consecutive timeouts that trip it regardless of the rolling window. */
  readonly timeoutThreshold?: number
  readonly rollingWindowMs?: number
  readonly initialOpenMs?: number
  readonly maxOpenMs?: number
  /** Injectable clock. Tests must not sleep for thirty seconds to observe a state change. */
  readonly now?: () => number
}

const DEFAULTS = {
  failureThreshold: 5,
  timeoutThreshold: 3,
  rollingWindowMs: 60_000,
  initialOpenMs: 30_000,
  maxOpenMs: 600_000,
}

export class CircuitBreaker {
  readonly endpoint: string

  #failureThreshold: number
  #timeoutThreshold: number
  #rollingWindowMs: number
  #initialOpenMs: number
  #maxOpenMs: number
  #now: () => number

  #failuresAt: number[]
  #consecutiveTimeouts: number
  #openUntil: number
  #openMs: number
  #probeInFlight: boolean

  constructor(endpoint: string, options: CircuitOptions = {}) {
    this.endpoint = endpoint
    this.#failureThreshold = options.failureThreshold ?? DEFAULTS.failureThreshold
    this.#timeoutThreshold = options.timeoutThreshold ?? DEFAULTS.timeoutThreshold
    this.#rollingWindowMs = options.rollingWindowMs ?? DEFAULTS.rollingWindowMs
    this.#initialOpenMs = options.initialOpenMs ?? DEFAULTS.initialOpenMs
    this.#maxOpenMs = options.maxOpenMs ?? DEFAULTS.maxOpenMs
    this.#now = options.now ?? Date.now

    this.#failuresAt = []
    this.#consecutiveTimeouts = 0
    this.#openUntil = 0
    this.#openMs = 0
    this.#probeInFlight = false
  }

  state(): CircuitState {
    if (this.#openUntil === 0) return 'closed'
    return this.#now() < this.#openUntil ? 'open' : 'half-open'
  }

  /** Milliseconds until the breaker will admit a probe. 0 when it already will. */
  retryAfterMs(): number {
    return Math.max(0, this.#openUntil - this.#now())
  }

  /**
   * Whether this call may proceed.
   *
   * Half-open admits exactly one probe. Without the in-flight guard, a burst of queued
   * enrichment jobs would all see `half-open` at the same instant and stampede the
   * endpoint we just decided was unhealthy.
   */
  allow(): boolean {
    const state = this.state()
    if (state === 'closed') return true
    if (state === 'open') return false
    if (this.#probeInFlight) return false
    this.#probeInFlight = true
    return true
  }

  recordSuccess(): void {
    this.#failuresAt = []
    this.#consecutiveTimeouts = 0
    this.#openUntil = 0
    this.#openMs = 0
    this.#probeInFlight = false
  }

  /**
   * @param retryAfterMs honoured verbatim when the provider sends it (HTTP 429). The
   *   server knows its own recovery window better than our doubling heuristic does.
   */
  recordFailure(options: { timedOut?: boolean; retryAfterMs?: number | null } = {}): void {
    const now = this.#now()
    this.#probeInFlight = false

    this.#consecutiveTimeouts = options.timedOut === true ? this.#consecutiveTimeouts + 1 : 0

    this.#failuresAt = this.#failuresAt.filter((at) => now - at < this.#rollingWindowMs)
    this.#failuresAt.push(now)

    const retryAfter = options.retryAfterMs ?? null
    if (retryAfter !== null && retryAfter > 0) {
      this.#openMs = Math.min(retryAfter, this.#maxOpenMs)
      this.#openUntil = now + this.#openMs
      return
    }

    const tripped =
      this.#failuresAt.length >= this.#failureThreshold ||
      this.#consecutiveTimeouts >= this.#timeoutThreshold

    if (!tripped) return

    // A failure while half-open means the probe failed: back off harder rather than
    // resetting to the initial window, or a persistently dead endpoint gets probed every
    // 30 seconds forever.
    this.#openMs = this.#openMs === 0 ? this.#initialOpenMs : Math.min(this.#openMs * 2, this.#maxOpenMs)
    this.#openUntil = now + this.#openMs
    this.#failuresAt = []
  }
}

/** Registry of breakers, one per provider endpoint. */
export class CircuitRegistry {
  #breakers: Map<string, CircuitBreaker>
  #options: CircuitOptions

  constructor(options: CircuitOptions = {}) {
    this.#breakers = new Map()
    this.#options = options
  }

  for(endpoint: string): CircuitBreaker {
    const existing = this.#breakers.get(endpoint)
    if (existing !== undefined) return existing
    const created = new CircuitBreaker(endpoint, this.#options)
    this.#breakers.set(endpoint, created)
    return created
  }

  /** True when every known endpoint is open — the closest thing to "we are offline". */
  allOpen(): boolean {
    if (this.#breakers.size === 0) return false
    for (const breaker of this.#breakers.values()) {
      if (breaker.state() !== 'open') return false
    }
    return true
  }
}

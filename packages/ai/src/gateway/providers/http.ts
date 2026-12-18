import { ProviderError } from '../types.ts'

/**
 * Shared HTTP and SSE plumbing for provider adapters.
 *
 * This module and its two adapters are the **only** place in NEXUS where `fetch` is
 * permitted (ADR-000, ADR-009). The lint rule banning it is disabled on exactly one line
 * below, with the reason attached, so the audit question "what can this app talk to?"
 * has a one-line answer a reviewer can check.
 */

export interface HttpRequest {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
  readonly signal: AbortSignal | null
  readonly timeoutMs: number
}

function retryAfterMs(response: Response): number | null {
  const header = response.headers.get('retry-after')
  if (header === null) return null
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds) * 1000
  const at = Date.parse(header)
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now())
}

/**
 * POST JSON and return the parsed body, or throw `ProviderError`.
 *
 * Timeouts are enforced here rather than left to the platform default. A hung socket that
 * never resolves would hold a `reserved` row open until the ten-minute janitor sweep, so
 * a request that will never finish must fail fast enough to be reconciled normally.
 */
export async function postJson(request: HttpRequest): Promise<unknown> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), request.timeoutMs)

  // Chain the caller's cancellation into ours so an abandoned chat stream does not keep
  // the socket alive behind an already-returned request.
  const onCallerAbort = () => timeout.abort()
  request.signal?.addEventListener('abort', onCallerAbort, { once: true })

  try {
    /*
     * ADR-000 / ADR-009: the LLM chat API is the ONLY permitted network egress in NEXUS,
     * and the ModelGateway is the only component allowed to reach it. Every other package
     * is denied `fetch` by lint. These two call sites — here and in `postStream` below —
     * are the entire sanctioned exception, which is why the ban is worth having: the
     * surface it protects is two lines wide and both are visible in one file.
     */
    // eslint-disable-next-line no-restricted-globals -- the single sanctioned egress; see above
    const response = await fetch(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...request.headers },
      body: JSON.stringify(request.body),
      signal: timeout.signal,
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new ProviderError(`HTTP ${String(response.status)}: ${text.slice(0, 500)}`, {
        status: response.status,
        retryAfterMs: retryAfterMs(response),
      })
    }

    return (await response.json()) as unknown
  } catch (error) {
    throw asProviderError(error, request.signal)
  } finally {
    clearTimeout(timer)
    request.signal?.removeEventListener('abort', onCallerAbort)
  }
}

/** POST and hand back the raw response for SSE consumption. */
export async function postStream(request: HttpRequest): Promise<Response> {
  try {
    /*
     * The streaming half of the same single egress point (see `postJson`). Split out only
     * because SSE needs the raw body rather than a parsed one.
     */
    // eslint-disable-next-line no-restricted-globals -- the single sanctioned egress; see above
    const response = await fetch(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...request.headers },
      body: JSON.stringify(request.body),
      ...(request.signal === null ? {} : { signal: request.signal }),
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new ProviderError(`HTTP ${String(response.status)}: ${text.slice(0, 500)}`, {
        status: response.status,
        retryAfterMs: retryAfterMs(response),
      })
    }
    return response
  } catch (error) {
    throw asProviderError(error, request.signal)
  }
}

function asProviderError(error: unknown, callerSignal: AbortSignal | null): ProviderError {
  if (error instanceof ProviderError) return error

  if (error instanceof Error && error.name === 'AbortError') {
    // Distinguish "the user navigated away" from "the provider stopped responding".
    // Only the latter should count against the circuit breaker — cancelling a chat must
    // not push the endpoint towards open.
    const cancelled = callerSignal?.aborted === true
    return new ProviderError(cancelled ? 'Request cancelled by caller' : 'Request timed out', {
      timedOut: !cancelled,
    })
  }

  return new ProviderError(error instanceof Error ? error.message : String(error))
}

/**
 * Parse an SSE byte stream into `data:` payloads.
 *
 * Both providers speak the same wire format here, so the split-on-blank-line logic lives
 * once. Chunks arrive on arbitrary boundaries, so the trailing partial event has to be
 * carried across reads — dropping it truncates the last token of most responses.
 */
export async function* sseData(response: Response): AsyncGenerator<string> {
  const body = response.body
  if (body === null) throw new ProviderError('Streaming response had no body')

  const decoder = new TextDecoder()
  const reader = body.getReader()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of frame.split('\n')) {
          if (line.startsWith('data:')) yield line.slice(5).trim()
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } finally {
    reader.releaseLock()
  }
}

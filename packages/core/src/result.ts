/**
 * Typed results for expected failures.
 *
 * Exceptions stay for genuinely exceptional things (a corrupt database, a bug). Outcomes
 * a caller must handle — a version conflict, a state machine refusing a transition, a
 * budget exhausted — are values, so the compiler can insist they be dealt with. An AI
 * system that swallows "the model refused" as a generic Error is one that silently
 * degrades; making failure a type is how that stays visible.
 */

export type Ok<T> = { readonly ok: true; readonly value: T }
export type Err<E> = { readonly ok: false; readonly error: E }
export type Result<T, E> = Ok<T> | Err<E>

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value })
export const err = <E>(error: E): Err<E> => ({ ok: false, error })

export const isOk = <T, E>(r: Result<T, E>): r is Ok<T> => r.ok
export const isErr = <T, E>(r: Result<T, E>): r is Err<E> => !r.ok

/** Unwrap or throw. For call sites that have already proven the result is Ok. */
export function unwrap<T, E>(r: Result<T, E>): T {
  if (r.ok) return r.value
  throw new Error(`unwrap() on an Err: ${JSON.stringify(r.error)}`)
}

/** The error taxonomy shared across layers (doc 06 §4). */
export type DomainErrorCode =
  | 'NOT_FOUND'
  | 'CONFLICT_VERSION'
  | 'INVALID_TRANSITION'
  | 'VALIDATION_FAILED'
  | 'BUDGET_EXCEEDED'
  | 'OFFLINE_DEGRADED'
  | 'APPROVAL_REQUIRED'
  | 'FORBIDDEN'

export interface DomainError {
  readonly code: DomainErrorCode
  readonly message: string
  readonly detail?: Record<string, unknown>
}

export const domainError = (
  code: DomainErrorCode,
  message: string,
  detail?: Record<string, unknown>,
): DomainError => (detail === undefined ? { code, message } : { code, message, detail })

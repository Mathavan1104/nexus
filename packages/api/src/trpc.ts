import { initTRPC, TRPCError } from '@trpc/server'
import superjson from 'superjson'
import type { DomainError } from '@nexus/core'
import type { NexusContext } from './context.ts'

/**
 * tRPC setup (ADR-007, doc 06).
 *
 * superjson is the transformer because the domain is full of `Date`s — scores computed
 * at a time, jobs due at a time, events that occurred at a time. JSON would flatten every
 * one to a string and push the parsing back onto each call site.
 */
const t = initTRPC.context<NexusContext>().create({
  transformer: superjson,
  errorFormatter({ shape, error }) {
    const cause = error.cause as DomainError | undefined
    return {
      ...shape,
      data: {
        ...shape.data,
        // Surface our typed taxonomy alongside tRPC's own code, so the client can branch
        // on CONFLICT_VERSION or BUDGET_EXCEEDED without string-matching a message.
        domainCode: cause && typeof cause === 'object' && 'code' in cause ? cause.code : null,
      },
    }
  },
})

export const router = t.router
export const createCallerFactory = t.createCallerFactory

/** Maps a typed DomainError onto the closest tRPC code (doc 06 §4). */
export function toTRPCError(error: DomainError): TRPCError {
  const code = (
    {
      NOT_FOUND: 'NOT_FOUND',
      CONFLICT_VERSION: 'CONFLICT',
      INVALID_TRANSITION: 'BAD_REQUEST',
      VALIDATION_FAILED: 'BAD_REQUEST',
      BUDGET_EXCEEDED: 'TOO_MANY_REQUESTS',
      OFFLINE_DEGRADED: 'PRECONDITION_FAILED',
      APPROVAL_REQUIRED: 'FORBIDDEN',
      FORBIDDEN: 'FORBIDDEN',
    } as const
  )[error.code]

  return new TRPCError({ code, message: error.message, cause: error })
}

const timing = t.middleware(async ({ next, path }) => {
  const started = Date.now()
  const result = await next()
  const durationMs = Date.now() - started
  // Every procedure is timed. The UI budgets in doc 07 (palette < 50 ms, search < 150 ms)
  // are only meaningful if the numbers are actually observable.
  if (durationMs > 200) {
    console.warn(`[api] slow procedure ${path} took ${durationMs}ms`)
  }
  return result
})

/** Open: reachable before the vault is unlocked. Only identity/system procedures. */
export const publicProcedure = t.procedure.use(timing)

/**
 * Requires an unlocked vault and a session. Workspace scoping is applied by narrowing
 * the context type, so a procedure body cannot forget to check it — `ctx.session` is
 * non-null past this point and its `workspaceId` is what repositories receive.
 */
export const protectedProcedure = t.procedure.use(timing).use(({ ctx, next }) => {
  if (!ctx.unlocked) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'NEXUS is locked.' })
  }
  if (!ctx.session) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'No active session.' })
  }
  return next({ ctx: { ...ctx, session: ctx.session } })
})

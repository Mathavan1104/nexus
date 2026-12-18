import type { NexusDb } from '@nexus/db'

/**
 * Request context (doc 06 §3).
 *
 * `workspaceId` is resolved once, here, and every procedure reads it from context rather
 * than accepting it as input. A workspace id that arrives from the client is a workspace
 * id the client can change — carrying it in context is what makes ADR-017's scoping an
 * invariant rather than a convention, even while there is only one local user.
 */
export interface Session {
  readonly userId: string
  readonly workspaceId: string
  readonly expiresAt: Date
}

export interface NexusContext {
  readonly db: NexusDb
  readonly session: Session | null
  /** True when the local vault is unlocked; false means only `identity.*` is reachable. */
  readonly unlocked: boolean
  readonly requestId: string
}

export interface CreateContextOptions {
  readonly db: NexusDb
  readonly session: Session | null
  readonly unlocked: boolean
  readonly requestId: string
}

export function createContext(options: CreateContextOptions): NexusContext {
  return {
    db: options.db,
    session: options.session,
    unlocked: options.unlocked,
    requestId: options.requestId,
  }
}

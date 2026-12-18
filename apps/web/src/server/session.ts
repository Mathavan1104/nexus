import 'server-only'
import { createContext, type NexusContext, type Session } from '@nexus/api'
import { db } from './db.ts'

/**
 * Session resolution for M0.
 *
 * There is no login yet: ADR-008 specifies a local vault lock, and until the passphrase
 * flow lands (M1) the single local user is implicitly present. What matters is that the
 * *shape* is already right — `workspaceId` is resolved server-side and carried in
 * context, never accepted from the client. When the lock arrives, only this function
 * changes; no procedure does.
 */
export async function resolveContext(requestId: string): Promise<NexusContext> {
  const user = await db.prisma.user.findFirst({ select: { id: true } })
  const workspace = await db.prisma.workspace.findFirst({
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  })

  const session: Session | null =
    user && workspace
      ? {
          userId: user.id,
          workspaceId: workspace.id,
          expiresAt: new Date(Date.now() + 86_400_000),
        }
      : null

  return createContext({
    db,
    session,
    // A fresh install with no workspace is "locked" in the only sense that matters: there
    // is nothing to scope a query to, so protected procedures must not run.
    unlocked: session !== null,
    requestId,
  })
}

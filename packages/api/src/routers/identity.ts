import { z } from 'zod'
import { publicProcedure, router } from '../trpc.ts'

/**
 * Identity (ADR-008) — a local vault lock, not an identity provider.
 *
 * There is no OAuth and no external IdP by constraint (ADR-000). The passphrase gates
 * access to this machine's NEXUS; the schema still models User and Workspace so that
 * "multi-user someday" stays a migration rather than a rewrite.
 *
 * Note this router is entirely `publicProcedure`: it must be reachable *while locked*,
 * since it is what performs the unlocking.
 */
export const identityRouter = router({
  status: publicProcedure.query(async ({ ctx }) => {
    const user = await ctx.db.prisma.user.findFirst({ select: { id: true, displayName: true, passphraseHash: true } })
    const workspaces = await ctx.db.prisma.workspace.findMany({
      select: { id: true, name: true, kind: true },
      orderBy: { createdAt: 'asc' },
    })

    return {
      initialised: user !== null,
      // Whether a lock is configured at all — a fresh install has none, and forcing one
      // before first use would be friction for zero benefit on a single-user machine.
      lockConfigured: user?.passphraseHash != null,
      unlocked: ctx.unlocked,
      displayName: user?.displayName ?? null,
      workspaces,
    }
  }),

  settings: publicProcedure
    .input(z.object({ workspaceId: z.string() }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.prisma.setting.findMany({
        where: { workspaceId: input.workspaceId },
        select: { key: true, valueJson: true, version: true },
      })
      return {
        settings: rows.map((r) => ({
          key: r.key,
          value: JSON.parse(r.valueJson) as unknown,
          version: r.version,
        })),
      }
    }),
})

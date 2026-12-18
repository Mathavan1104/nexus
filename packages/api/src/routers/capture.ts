import { z } from 'zod'
import { id, newId } from '@nexus/core'
import { appendEvent, createNodeBacked } from '@nexus/db'
import { protectedProcedure, router } from '../trpc.ts'

/**
 * Capture (doc 06 §5.2) — the inlet everything else depends on.
 *
 * With no integrations by constraint (ADR-000), data enters NEXUS three ways: this, file
 * import, and NEXUS's own telemetry. That makes capture latency a product-defining
 * number rather than a nicety — if it is not instant, the graph stays empty and every
 * downstream feature has nothing to reason about.
 */
export const captureRouter = router({
  quickCapture: protectedProcedure
    .input(
      z.object({
        text: z.string().min(1).max(50_000),
        title: z.string().max(300).optional(),
        contextNodeId: id().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.session.workspaceId

      // The title is the first line, trimmed of markdown heading syntax — a good-enough
      // heuristic that never blocks on a model call. The enrichment pipeline may improve
      // it later; capture must never wait for that.
      const firstLine = input.text.split('\n')[0] ?? ''
      const derived = firstLine.replace(/^#+\s*/, '').trim().slice(0, 120)
      const title = input.title ?? (derived.length > 0 ? derived : 'Untitled note')

      return ctx.db.withTransaction(async (tx) => {
        const note = await createNodeBacked(
          tx,
          { workspaceId },
          { type: 'note', title },
          (nodeId) => tx.note.create({ data: { id: nodeId, workspaceId, body: input.text } }),
        )

        if (input.contextNodeId) {
          // A capture made while looking at something is about that thing. Recording the
          // link at capture time costs nothing and is context no later inference can
          // reconstruct.
          await tx.edge.create({
            data: {
              id: newId(),
              workspaceId,
              sourceId: note.id,
              targetId: input.contextNodeId,
              kind: 'references',
              origin: 'user',
              weight: 0.7,
            },
          })
        }

        const eventId = await appendEvent(
          tx,
          { workspaceId },
          {
            type: 'capture.item.created@1',
            payload: { nodeId: note.id, kindHint: 'note' },
            actorType: 'user',
          },
        )

        return { nodeId: note.id, title, eventId }
      })
    }),

  inbox: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(100).default(25) }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db.prisma.node.findMany({
        where: { workspaceId: ctx.session.workspaceId, type: 'note', deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: input.limit,
        select: { id: true, title: true, createdAt: true, importance: true },
      })
      return { items: rows }
    }),
})

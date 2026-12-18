import { z } from 'zod'
import { id } from '@nexus/core'
import { protectedProcedure, router } from '../trpc.ts'

/**
 * Knowledge (doc 06 §5.3) — search and graph traversal.
 *
 * Both procedures run entirely on the algorithmic floor (ADR-019): BM25 over FTS5 and
 * spreading activation over the edge graph, with no model call anywhere. That is what
 * makes them work with the network unplugged, and why they are fast enough to sit behind
 * a command palette.
 */
export const knowledgeRouter = router({
  search: protectedProcedure
    .input(
      z.object({
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    )
    .query(({ ctx, input }) => {
      // FTS5 MATCH syntax would throw on stray punctuation from a user typing freely, so
      // quote each term and let the tokenizer do the work. Losing operator syntax is a
      // fair trade for never showing a syntax error in a search box.
      const safe = input.query
        .split(/\s+/)
        .filter((term) => term.length > 0)
        .map((term) => `"${term.replace(/"/g, '')}"`)
        .join(' OR ')

      if (safe.length === 0) return { hits: [] }

      const hits = ctx.db.sqlite
        .prepare(
          `WITH matched AS (
             SELECT ch.nodeId, ch.id AS chunkId, bm25(chunk_fts) AS rank
               FROM chunk_fts
               JOIN chunk ch ON ch.rowid = chunk_fts.rowid
               JOIN node n   ON n.id = ch.nodeId
              WHERE chunk_fts MATCH ? AND n.workspaceId = ? AND n.deletedAt IS NULL
              ORDER BY rank LIMIT 200
           )
           SELECT n.id, n.title, n.type, n.importance,
                  0.7 * MIN(m.rank) + 0.3 * AVG(m.rank) AS score,
                  json_group_array(m.chunkId) AS chunkIds
             FROM matched m JOIN node n ON n.id = m.nodeId
            GROUP BY n.id
            ORDER BY score
            LIMIT ?`,
        )
        .all(safe, ctx.session.workspaceId, input.limit) as {
        id: string
        title: string
        type: string
        importance: number
        score: number
        chunkIds: string
      }[]

      return {
        hits: hits.map((h) => ({
          nodeId: h.id,
          title: h.title,
          type: h.type,
          importance: h.importance,
          // bm25 returns lower-is-better; invert so the client can rank naively.
          score: -h.score,
          chunkIds: JSON.parse(h.chunkIds) as string[],
        })),
      }
    }),

  neighbourhood: protectedProcedure
    .input(
      z.object({
        nodeId: id(),
        maxHops: z.number().int().min(1).max(3).default(2),
        threshold: z.number().min(0).max(1).default(0.05),
      }),
    )
    .query(({ ctx, input }) => {
      const rows = ctx.db.sqlite
        .prepare(
          `WITH RECURSIVE act(nodeId, energy, hop) AS (
             SELECT ?, 1.0, 0
             UNION
             SELECT e.targetId, act.energy * w.factor * 0.5, act.hop + 1
               FROM act
               JOIN edge_bidir e ON e.sourceId = act.nodeId AND e.status = 'confirmed'
               JOIN edge_kind_weight w ON w.kind = e.kind
              WHERE act.hop < ? AND act.energy * w.factor * 0.5 >= ?
           )
           SELECT n.id, n.title, n.type, MAX(act.energy) AS energy, MIN(act.hop) AS hop
             FROM act JOIN node n ON n.id = act.nodeId
            WHERE n.workspaceId = ? AND n.deletedAt IS NULL
            GROUP BY n.id
            ORDER BY energy DESC
            LIMIT 50`,
        )
        .all(input.nodeId, input.maxHops, input.threshold, ctx.session.workspaceId) as {
        id: string
        title: string
        type: string
        energy: number
        hop: number
      }[]

      return { nodes: rows }
    }),

  node: protectedProcedure.input(z.object({ nodeId: id() })).query(async ({ ctx, input }) => {
    const node = await ctx.db.prisma.node.findFirst({
      where: { id: input.nodeId, workspaceId: ctx.session.workspaceId, deletedAt: null },
    })
    if (!node) return null

    const note = await ctx.db.prisma.note.findUnique({ where: { id: input.nodeId } })
    return { node, body: note?.body ?? null }
  }),
})

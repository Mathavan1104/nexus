import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { appRouter } from '@nexus/api'
import { newId } from '@nexus/core'
import { resolveContext } from '../../../../server/session.ts'

/**
 * The single HTTP surface (ADR-007). Everything the UI does goes through here; there is
 * no REST API because there are no external consumers by constraint (ADR-000).
 */
const handler = (request: Request) =>
  fetchRequestHandler({
    endpoint: '/api/trpc',
    req: request,
    router: appRouter,
    createContext: () => resolveContext(newId()),
    onError({ error, path }) {
      // Server-side visibility for anything the client will only see as a code. The
      // Inspector will surface these properly once the trace store is wired (M3).
      console.error(`[trpc] ${path ?? '<no path>'}: ${error.message}`)
    },
  })

export { handler as GET, handler as POST }

// better-sqlite3 is a native module; it cannot run on the edge runtime.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

import { router } from './trpc.ts'
import { captureRouter } from './routers/capture.ts'
import { identityRouter } from './routers/identity.ts'
import { inspectorRouter } from './routers/inspector.ts'
import { knowledgeRouter } from './routers/knowledge.ts'

/**
 * The root router (doc 06 §1), organised by bounded context so the API surface mirrors
 * the architecture rather than cutting across it.
 *
 * M0 ships the four contexts the shell needs to be usable and honest: identity (unlock),
 * capture (the only real inlet), knowledge (search and traversal), and inspector (show
 * your work). Execution, learning, health, business, decisions, memory, and agents land
 * with their milestones — the shape is here, not the whole surface.
 */
export const appRouter = router({
  identity: identityRouter,
  capture: captureRouter,
  knowledge: knowledgeRouter,
  inspector: inspectorRouter,
})

export type AppRouter = typeof appRouter

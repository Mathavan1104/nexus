import { newId, type Id } from '@nexus/core/ids'
import { domainError, err, ok, type DomainError, type Result } from '@nexus/core/result'
import type { PrismaTx } from './client.ts'

/**
 * Repository primitives.
 *
 * Three invariants live here rather than in every call site, because each of them fails
 * silently and expensively when someone forgets:
 *
 *  1. **Workspace scoping** (ADR-017). Every domain read and write is scoped. Carrying
 *     this for a single local user costs one column and a query-builder rule, and keeps
 *     "multi-user someday" a migration instead of a rewrite.
 *  2. **Optimistic concurrency** (CONTRACTS C1, doc 06 §3). A user edit and a background
 *     enrichment job race constantly in this product — the enrichment pipeline is
 *     *designed* to write while the user works. Without a version check the slower writer
 *     silently wins and the user's edit disappears.
 *  3. **The node-backed two-row invariant** (doc 03 §2). Every content and domain entity
 *     is also a graph node; the entity row and its Node row must be created in the same
 *     transaction or the graph develops holes that nothing detects until a traversal
 *     returns nonsense.
 */

export interface WorkspaceScope {
  readonly workspaceId: string
}

/** Node types that may appear in `node.type` (doc 03 §2). */
export const NODE_TYPES = [
  'note',
  'document',
  'book',
  'article',
  'idea',
  'person',
  'company',
  'meeting_note',
  'goal',
  'project',
  'milestone',
  'task',
  'concept',
  'client',
  'deal',
  'offer',
  'invoice',
  'decision',
  'semantic_memory',
  'habit',
  'learning_path',
  'collection',
  'conversation',
] as const

export type NodeType = (typeof NODE_TYPES)[number]

/** The nine canonical edge kinds (CONTRACTS C3). */
export const EDGE_KINDS = [
  'part_of',
  'blocks',
  'derived_from',
  'references',
  'about',
  'mentions',
  'supports',
  'contradicts',
  'similar_to',
] as const

export type EdgeKind = (typeof EDGE_KINDS)[number]

export interface CreateNodeInput {
  readonly type: NodeType
  readonly title: string
  /** Supply to keep the entity id and Node id identical; omit to generate one. */
  readonly id?: string
  readonly importance?: number
}

/**
 * Create a Node row and return its id, for use as the backing entity's primary key.
 *
 * Always call this inside `withTransaction` together with the entity insert — that
 * pairing IS the invariant. `createNodeBacked` below makes the correct usage the
 * convenient one.
 */
export async function insertNode(
  tx: PrismaTx,
  scope: WorkspaceScope,
  input: CreateNodeInput,
): Promise<string> {
  const nodeId = input.id ?? newId()
  await tx.node.create({
    data: {
      id: nodeId,
      workspaceId: scope.workspaceId,
      type: input.type,
      title: input.title,
      importance: input.importance ?? 0,
    },
  })
  return nodeId
}

/**
 * Create a node-backed entity: the Node row and the typed entity row, in one transaction,
 * sharing one id.
 *
 * `insertEntity` receives the id that has just been written to `node`, so the two rows
 * cannot diverge — the only way to get a half-created entity is to not use this function.
 */
export async function createNodeBacked<T>(
  tx: PrismaTx,
  scope: WorkspaceScope,
  node: CreateNodeInput,
  insertEntity: (id: string) => Promise<T>,
): Promise<T> {
  const nodeId = await insertNode(tx, scope, node)
  return insertEntity(nodeId)
}

/**
 * Apply an optimistic-concurrency update.
 *
 * Returns `CONFLICT_VERSION` rather than throwing: a losing race is an expected outcome
 * the caller must handle (refetch and retry, or show the user a conflict), not an
 * exceptional condition.
 */
export async function updateWithVersion(
  tx: PrismaTx,
  table: 'node' | 'setting',
  id: string,
  scope: WorkspaceScope,
  expectedVersion: number,
  data: Record<string, unknown>,
): Promise<Result<{ version: number }, DomainError>> {
  // Prisma's generated delegates are precisely typed per model, so a union of two of
  // them has no common callable signature. The structural shape below is the part we
  // actually use, and `table` is a closed union so no arbitrary delegate can be passed.
  interface VersionedDelegate {
    updateMany(args: {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }): Promise<{ count: number }>
  }
  const delegate = tx[table] as unknown as VersionedDelegate

  const result = await delegate.updateMany({
    where: { id, workspaceId: scope.workspaceId, version: expectedVersion },
    data: { ...data, version: expectedVersion + 1 },
  })

  if (result.count === 0) {
    return err(
      domainError(
        'CONFLICT_VERSION',
        `${table} ${id} was modified by someone else (expected version ${expectedVersion}).`,
        { table, id, expectedVersion },
      ),
    )
  }
  return ok({ version: expectedVersion + 1 })
}

/** Soft delete (doc 03 §1.4): node-backed types are deleted by stamping `Node.deletedAt`. */
export async function softDeleteNode(
  tx: PrismaTx,
  scope: WorkspaceScope,
  nodeId: string,
): Promise<Result<true, DomainError>> {
  const result = await tx.node.updateMany({
    where: { id: nodeId, workspaceId: scope.workspaceId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) {
    return err(domainError('NOT_FOUND', `node ${nodeId} not found in workspace`, { nodeId }))
  }
  return ok(true)
}

/**
 * Append a domain event to the outbox.
 *
 * Must be called inside the same `withTransaction` as the state change it describes
 * (ADR-006). An event describing a change that did not commit is the worst failure an
 * outbox can have: consumers act on a fiction, and nothing downstream can detect it.
 */
export interface AppendEventInput {
  readonly type: string
  readonly payload: unknown
  readonly actorType: 'user' | 'system' | 'agent'
  readonly correlationId?: string
  readonly causationId?: string
  readonly version?: number
}

export async function appendEvent(
  tx: PrismaTx,
  scope: WorkspaceScope,
  input: AppendEventInput,
): Promise<Id<'Event'>> {
  const eventId = newId<'Event'>()
  await tx.eventStore.create({
    data: {
      id: eventId,
      workspaceId: scope.workspaceId,
      type: input.type,
      version: input.version ?? 1,
      payloadJson: JSON.stringify(input.payload),
      actorType: input.actorType,
      correlationId: input.correlationId ?? null,
      causationId: input.causationId ?? null,
    },
  })
  return eventId
}

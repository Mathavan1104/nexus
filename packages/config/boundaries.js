/**
 * The NEXUS package dependency graph, as data.
 *
 * ADR-002 chose a modular monolith over microservices. The whole bet is that module
 * boundaries can be kept crisp by discipline rather than by network calls — and
 * "discipline" that is not mechanically enforced decays into a big ball of mud within a
 * year. This file is the enforcement.
 *
 * Rules:
 *   1. A package may import only the packages listed in its `mayImport`.
 *   2. Dependencies flow strictly downward through the layers. No cycles, ever.
 *   3. Nothing may deep-import another package's internals (`@nexus/db/src/...`) —
 *      the public entry point is the contract.
 *
 * When a new package is added, it goes here first. If a change to this file makes an
 * existing import illegal, that is the design telling you something: either the import
 * is wrong, or the layering is. Resolve it deliberately; do not widen `mayImport`
 * reflexively.
 */

/** @typedef {'config'|'core'|'events'|'db'|'ai'|'api'|'ui'|'web'|'engine'} PackageName */

/**
 * Layer 0 is the foundation; each higher layer may depend only on lower ones.
 * @type {Record<PackageName, { layer: number, dir: string, mayImport: PackageName[], why: string }>}
 */
export const PACKAGES = {
  config: {
    layer: 0,
    dir: 'packages/config',
    mayImport: [],
    why: 'Build configuration and the env schema. Depends on nothing so every package can depend on it.',
  },
  core: {
    layer: 1,
    dir: 'packages/core',
    mayImport: ['config'],
    why: 'The domain layer: entities, value objects, FSMs, ids, Result types. Pure. Knows nothing about storage, transport, or models — which is what makes it testable without any of them.',
  },
  events: {
    layer: 2,
    dir: 'packages/events',
    mayImport: ['config', 'core'],
    why: 'The typed event catalog and outbox contracts. Needs domain types; must not know how they are persisted.',
  },
  db: {
    layer: 3,
    dir: 'packages/db',
    mayImport: ['config', 'core', 'events'],
    why: 'Prisma schema, repositories, raw SQL. Writes events to the outbox, so it needs the catalog.',
  },
  ai: {
    layer: 4,
    dir: 'packages/ai',
    mayImport: ['config', 'core', 'events', 'db'],
    why: 'ModelGateway, retrieval, scoring, memory, the Cortex runtime. Reads and writes through repositories.',
  },
  api: {
    layer: 5,
    dir: 'packages/api',
    mayImport: ['config', 'core', 'events', 'db', 'ai'],
    why: 'tRPC routers, command handlers, query services. The composition point for everything below.',
  },
  ui: {
    layer: 5,
    dir: 'packages/ui',
    mayImport: ['config', 'core'],
    why: 'Design system and components. May use domain TYPES for props, but must never reach a database or a model — a component that can query is a component that can be slow in a way no one can see.',
  },
  web: {
    layer: 6,
    dir: 'apps/web',
    mayImport: ['config', 'core', 'events', 'db', 'ai', 'api', 'ui'],
    why: 'Next.js app: UI, tRPC server, SSE. Composes everything.',
  },
  engine: {
    layer: 6,
    dir: 'apps/engine',
    mayImport: ['config', 'core', 'events', 'db', 'ai', 'api'],
    why: 'Jobs, schedulers, agents. Deliberately cannot import `ui`: the engine has no interface, and an accidental React import would drag a DOM dependency into a headless process.',
  },
}

/** Every package name, for iteration. @type {PackageName[]} */
export const PACKAGE_NAMES = /** @type {PackageName[]} */ (Object.keys(PACKAGES))

/**
 * Build the `no-restricted-imports` patterns for one package: everything it may NOT
 * import, plus a blanket ban on deep-importing any package's internals.
 *
 * @param {PackageName} self
 * @returns {{ group: string[], message: string }[]}
 */
export function restrictedZonesFor(self) {
  const spec = PACKAGES[self]
  if (!spec) throw new Error(`Unknown package "${self}" — add it to PACKAGES in boundaries.js`)

  const forbidden = PACKAGE_NAMES.filter(
    (name) => name !== self && !spec.mayImport.includes(name),
  )

  /** @type {{ group: string[], message: string }[]} */
  const zones = []

  if (forbidden.length > 0) {
    zones.push({
      group: forbidden.map((name) => `@nexus/${name}`),
      message:
        `@nexus/${self} (layer ${spec.layer}) may only import: ` +
        `${spec.mayImport.map((d) => `@nexus/${d}`).join(', ') || '(nothing)'}. ` +
        `Importing ${forbidden.map((f) => `@nexus/${f}`).join(', ')} would invert or ` +
        `short-circuit the layering from ADR-002. If you genuinely need this, change ` +
        `boundaries.js deliberately — and write down why.`,
    })
    zones.push({
      group: forbidden.map((name) => `@nexus/${name}/*`),
      message: `Same rule as above, via a subpath. @nexus/${self} may not reach into these packages at all.`,
    })
  }

  // Deep imports bypass the public entry point, which is where a package states what it
  // is willing to support. Reaching past it couples you to internals that will move.
  zones.push({
    group: PACKAGE_NAMES.filter((n) => n !== self).map((name) => `@nexus/${name}/src/*`),
    message:
      'Deep import. Use the package public entry point (its `exports` map) — internals are not API and will move without notice.',
  })

  // Relative escapes out of a package are the same violation wearing a disguise.
  zones.push({
    group: ['../../*/src/*', '../../../*/src/*'],
    message:
      'Relative path escaping this package. Import via the `@nexus/*` alias so the boundary rule can see it.',
  })

  return zones
}

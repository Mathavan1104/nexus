/**
 * One-shot assembly of schema part 2 (M0 item 4).
 *
 * The eight bounded contexts were transcribed in parallel, one agent per section of
 * doc 03. This script concatenates the fragments onto the existing schema and adds the
 * Node back-relation fields that Prisma requires for every node-backed entity — the one
 * piece a per-context fan-out structurally cannot produce, since each agent only sees
 * its own side of the 1:1.
 */

import { readFileSync, writeFileSync } from 'node:fs'

const OUTPUT = process.argv[2]
const SCHEMA = 'prisma/schema.prisma'

const payload = JSON.parse(readFileSync(OUTPUT, 'utf8'))
const { contexts, allNodeBacked, allConflicts } = payload.result

// --- report what needs human judgment ------------------------------------------------
console.log(`contexts: ${contexts.length}`)
for (const c of contexts) {
  const models = (c.models.match(/^model /gm) ?? []).length
  console.log(`  ${c.key.padEnd(10)} ${String(models).padStart(2)} models  node-backed: ${c.nodeBackedModels.join(', ') || '(none)'}`)
}
console.log(`\nnode-backed total: ${allNodeBacked.length}`)
console.log(`\nCONFLICTS REPORTED (${allConflicts.length}):`)
for (const c of allConflicts) console.log(`  - ${c.replace(/\s+/g, ' ').slice(0, 300)}`)

// --- assemble ------------------------------------------------------------------------
let schema = readFileSync(SCHEMA, 'utf8')

// Back-relations on Node, inserted after the existing `note Note?` line.
const backRelations = allNodeBacked
  .filter((m, i) => allNodeBacked.indexOf(m) === i)
  .sort()
  .map((m) => {
    const field = m.charAt(0).toLowerCase() + m.slice(1)
    return `  ${field.padEnd(11)} ${m}?`
  })
  .join('\n')

const anchor = '  note        Note?\n'
if (!schema.includes(anchor)) {
  console.error('Could not find the Node back-relation anchor. Aborting.')
  process.exit(1)
}
schema = schema.replace(anchor, `${anchor}${backRelations}\n`)

const order = ['execution', 'cognitive', 'business', 'learning', 'health', 'decision', 'memory', 'aiops']
const body = order
  .map((key) => contexts.find((c) => c.key === key))
  .filter(Boolean)
  .map((c) => c.models.trim())
  .join('\n\n')

writeFileSync(SCHEMA, `${schema.trimEnd()}\n\n${body}\n`)
console.log(`\n✓ wrote ${SCHEMA} (${schema.length + body.length} chars, +${allNodeBacked.length} Node back-relations)`)

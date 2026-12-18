/**
 * Rewrite relative import specifiers from `.js` to `.ts`.
 *
 * See the note on `allowImportingTsExtensions` in packages/config/tsconfig.base.json for
 * why: Node runs our TypeScript directly and resolves the filename you actually wrote.
 * Only *relative* specifiers are touched — package imports (`@nexus/core/ids`) resolve
 * through the exports map and must not change.
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['packages/core/src', 'packages/db/src', 'apps/engine/src']
const RELATIVE_JS = /(from\s+['"])(\.\.?\/[^'"]*?)\.js(['"])/g

let changed = 0

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'generated') continue
      walk(full)
      continue
    }
    if (!full.endsWith('.ts')) continue

    const before = readFileSync(full, 'utf8')
    const after = before.replace(RELATIVE_JS, '$1$2.ts$3')
    if (after !== before) {
      writeFileSync(full, after)
      changed++
      console.log(`  rewrote ${full}`)
    }
  }
}

for (const root of ROOTS) walk(root)
console.log(`\n✓ ${changed} file(s) updated`)

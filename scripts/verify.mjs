/**
 * The quality gate: lint → typecheck → test (ADR-017).
 *
 * Why this is a script and not `"verify": "pnpm lint && pnpm typecheck && pnpm test"`:
 * when pnpm is provisioned by corepack (the documented setup — it needs no global
 * install and no admin rights on Windows), the `pnpm` binary is not on PATH inside a
 * script's shell, so nested `pnpm` calls fail with "not recognized as an internal or
 * external command". `npm_execpath` is set by the package manager to its own entry
 * point, so spawning through it works no matter how pnpm was invoked.
 *
 * Runs phases in order and stops at the first failure — a typecheck error usually
 * explains the ten test failures that would follow it.
 */

import { spawnSync } from 'node:child_process'

const execPath = process.env.npm_execpath
if (!execPath) {
  console.error('npm_execpath is not set. Run this via `pnpm verify`, not directly.')
  process.exit(1)
}

/** @type {{ name: string, args: string[] }[]} */
const phases = [
  { name: 'lint', args: ['-r', '--stream', 'run', 'lint'] },
  { name: 'typecheck', args: ['-r', '--stream', 'run', 'typecheck'] },
  { name: 'test', args: ['-r', '--stream', 'run', 'test'] },
]

const started = Date.now()

for (const phase of phases) {
  console.log(`\n[36m▶ ${phase.name}[0m`)
  const result = spawnSync(process.execPath, [execPath, ...phase.args], {
    stdio: 'inherit',
    shell: false,
  })
  if (result.status !== 0) {
    console.error(`\n[31m✗ verify failed at: ${phase.name}[0m`)
    process.exit(result.status ?? 1)
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(`\n[32m✓ verify passed[0m (${seconds}s)`)

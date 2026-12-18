/**
 * Post-install guard: make the toolchain obey ADR-000 (nothing talks to the network
 * except the LLM chat API).
 *
 * Turborepo enables anonymous usage telemetry by default and announces it on first run.
 * For an ordinary project that is a shrug. For NEXUS it is a constraint violation: this
 * is a product whose entire promise is that your data and your activity stay on your
 * machine, and a build tool quietly reporting usage undermines that promise in the one
 * place a user cannot see it. We disable it at install time so no contributor has to
 * remember to.
 *
 * Written as a script rather than an env var because env vars are per-shell and get lost;
 * this writes turbo's own config once and it stays disabled.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'

/** @param {string[]} args */
function tryTurbo(args) {
  const result = spawnSync('node', ['node_modules/turbo/bin/turbo', ...args], {
    stdio: 'ignore',
    shell: false,
  })
  return result.status === 0
}

// ./data is where every byte of NEXUS state lives (ADR-018). Create it early so a fresh
// clone can boot without a "directory not found" on first write.
try {
  mkdirSync('data', { recursive: true })
  mkdirSync('data/logs', { recursive: true })
} catch {
  // Non-fatal: the engine creates these on demand too.
}

if (tryTurbo(['telemetry', 'disable'])) {
  console.log('✓ turbo telemetry disabled (ADR-000: no network egress but the LLM API)')
} else {
  console.warn(
    '! Could not disable turbo telemetry automatically.\n' +
      '  Run `npx turbo telemetry disable` manually, or set TURBO_TELEMETRY_DISABLED=1.',
  )
}

// Next.js collects anonymous telemetry too. Same reasoning as turbo: for a product whose
// promise is that nothing leaves the machine, a build tool quietly reporting usage
// undermines it in the one place the user cannot see.
const nextBin = 'apps/web/node_modules/next/dist/bin/next'
if (existsSync(nextBin)) {
  const result = spawnSync('node', [nextBin, 'telemetry', 'disable'], { stdio: 'ignore' })
  console.log(
    result.status === 0
      ? '✓ next telemetry disabled'
      : '! Could not disable next telemetry — run `npx next telemetry disable` in apps/web.',
  )
}

/**
 * `pnpm nexus` — start NEXUS.
 *
 * ADR-002 defines two long-lived processes: `engine` (jobs, schedulers, agents) and
 * `web` (UI, tRPC, SSE). This launcher starts whichever exist and supervises them
 * together, so Ctrl-C stops everything and a crash in one is visible rather than silent.
 *
 * Processes are spawned directly with `node`, not through `pnpm -r`: when pnpm is
 * provisioned by corepack it is not on PATH inside a script's shell, so nested `pnpm`
 * calls fail. Spawning node directly also means one less layer between you and a stack
 * trace.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const PROCESSES = [
  {
    name: 'engine',
    entry: 'apps/engine/src/main.ts',
    args: ['start'],
    colour: '[36m',
    cwd: '.',
  },
  {
    // Next has its own CLI, so `web` starts through it rather than as a bare entry
    // point. `cwd` matters: Next resolves its config, the app directory, and
    // node_modules relative to where it is launched.
    name: 'web',
    entry: 'apps/web/node_modules/next/dist/bin/next',
    args: ['dev', '--port', process.env.NEXUS_WEB_PORT ?? '3000'],
    colour: '[35m',
    cwd: 'apps/web',
  },
]

const RESET = '[0m'
const DIM = '[2m'

const available = PROCESSES.filter((p) => existsSync(resolve(p.entry)))
const missing = PROCESSES.filter((p) => !existsSync(resolve(p.entry)))

if (available.length === 0) {
  console.error('No NEXUS processes found. Has anything been built yet?')
  process.exit(1)
}

console.log(`${DIM}  starting: ${available.map((p) => p.name).join(', ')}${RESET}`)
if (missing.length > 0) {
  console.log(`${DIM}  not built yet: ${missing.map((p) => p.name).join(', ')} — see docs/08-roadmap.md${RESET}`)
}
console.log('')

const children = []
let shuttingDown = false

for (const proc of available) {
  const child = spawn(process.execPath, [resolve(proc.entry), ...proc.args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: resolve(proc.cwd ?? '.'),
    env: {
      ...process.env,
      // Both processes must open the SAME file — that is the whole coordination
      // mechanism (ADR-002). Resolving it here rather than letting each default
      // relative to its own cwd is what stops `web` and `engine` from silently
      // running against two different databases.
      NEXUS_DB_PATH: process.env.NEXUS_DB_PATH ?? resolve('data/nexus.db'),
    },
  })
  children.push(child)

  const prefix = `${proc.colour}[${proc.name}]${RESET} `
  const pipe = (stream, target) => {
    let buffer = ''
    stream.on('data', (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) target.write(`${prefix}${line}\n`)
    })
  }
  pipe(child.stdout, process.stdout)
  pipe(child.stderr, process.stderr)

  child.on('exit', (code, signal) => {
    if (shuttingDown) return
    console.log(`${prefix}exited (${signal ?? code}) — stopping the rest`)
    shutdown()
  })
}

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM')
  }
  setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL')
    process.exit(0)
  }, 3000).unref()
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

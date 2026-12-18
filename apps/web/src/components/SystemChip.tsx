'use client'

import { useQuery } from '@tanstack/react-query'
import { useTRPC } from '../lib/trpc.tsx'

/**
 * Engine health, always visible (doc 07 §3.1).
 *
 * NEXUS's value comes from work that happens while you are not looking. If the engine
 * dies, nothing errors — briefings simply stop appearing, and a user would reasonably
 * conclude the product is useless rather than broken. This chip is the difference
 * between silent failure and an honest one, which is why it is in the chrome and not
 * buried in a settings page.
 */
export function SystemChip() {
  const trpc = useTRPC()
  const { data } = useQuery({
    ...trpc.inspector.systemInfo.queryOptions(),
    refetchInterval: 10_000,
  })

  const running = data?.engine.running ?? false
  const label = data === undefined ? 'checking' : running ? 'engine live' : 'engine down'

  return (
    <div
      className="flex items-center gap-2 px-2 py-1.5 text-[11px]"
      title={
        running
          ? `Engine responding. Last heartbeat ${data?.engine.staleMs ?? 0}ms ago.`
          : 'The engine is not running. Background work — briefings, enrichment, scoring — is paused. Start it with `pnpm nexus`.'
      }
    >
      <span
        aria-hidden
        className="size-1.5 rounded-full"
        style={{
          background: running
            ? 'var(--color-success, oklch(70% 0.15 150))'
            : 'var(--color-danger, oklch(64% 0.19 25))',
          // A live pulse only when there is something live to convey. Animating a dead
          // indicator is how a dashboard lies.
          animation: running ? 'nx-pulse 2.4s ease-in-out infinite' : 'none',
        }}
      />
      <span style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>{label}</span>
      <style>{`@keyframes nx-pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }`}</style>
    </div>
  )
}

'use client'

import { useQuery } from '@tanstack/react-query'
import { useTRPC } from '../lib/trpc.tsx'

/**
 * Today (doc 07 §5.1) — the home surface.
 *
 * At M0 this is the briefing's placeholder plus the capture inbox. The empty state is
 * the important part: with no integrations by constraint, a new install genuinely has
 * nothing, so this screen's job is to teach capture rather than to look populated.
 */
export default function TodayPage() {
  const trpc = useTRPC()
  const inbox = useQuery(trpc.capture.inbox.queryOptions({ limit: 25 }))

  return (
    <div className="mx-auto max-w-3xl px-8 py-10">
      <header className="mb-8">
        <h1 className="text-[22px] font-semibold tracking-tight">Today</h1>
        <p className="mt-1 text-[13px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
          {new Date().toLocaleDateString(undefined, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}
        </p>
      </header>

      <section
        className="mb-8 rounded-lg border p-5"
        style={{
          borderColor: 'var(--color-border, oklch(26% 0.012 265))',
          background: 'var(--color-bg-1, oklch(18% 0.011 265))',
        }}
      >
        <h2 className="text-[13px] font-medium">Morning briefing</h2>
        <p className="mt-2 text-[13px]" style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}>
          The engine schedules this for 06:30 daily. Assembly lands in M1 — it will rank
          what you captured against your goals and deadlines, entirely offline, before any
          model is asked to narrate it.
        </p>
      </section>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-[13px] font-medium">Inbox</h2>
          <span className="text-[11px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
            {inbox.data?.items.length ?? 0} captured
          </span>
        </div>

        {inbox.isLoading && <Muted>Loading…</Muted>}

        {inbox.data?.items.length === 0 && (
          <div
            className="rounded-lg border border-dashed px-5 py-10 text-center"
            style={{ borderColor: 'var(--color-border-strong, oklch(32% 0.015 265))' }}
          >
            <p className="text-[13px]">Nothing captured yet.</p>
            <p className="mt-1.5 text-[12px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
              Press <Kbd>⌘⇧N</Kbd> to capture a thought, or <Kbd>⌘K</Kbd> then <Kbd>+</Kbd>.
              Everything you capture becomes a node in the graph.
            </p>
          </div>
        )}

        <ul className="flex flex-col gap-1.5">
          {inbox.data?.items.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-3 rounded-md border px-3.5 py-2.5"
              style={{
                borderColor: 'var(--color-border, oklch(26% 0.012 265))',
                background: 'var(--color-bg-1, oklch(18% 0.011 265))',
              }}
            >
              <span className="flex-1 truncate text-[13px]">{item.title}</span>
              <time
                className="shrink-0 font-mono text-[10px]"
                style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
                dateTime={new Date(item.createdAt).toISOString()}
              >
                {new Date(item.createdAt).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[12px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
      {children}
    </p>
  )
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="rounded px-1 py-0.5 font-mono text-[10px]"
      style={{
        background: 'var(--color-bg-3, oklch(25% 0.014 265))',
        color: 'var(--color-text-secondary, oklch(76% 0.008 265))',
      }}
    >
      {children}
    </kbd>
  )
}

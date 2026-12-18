'use client'

import { useQuery } from '@tanstack/react-query'
import { useTRPC } from '../../lib/trpc.tsx'

/**
 * The Inspector (ADR-016) — NEXUS showing its work.
 *
 * Most products hide this. For an AI OS it is a feature: the user is being asked to act
 * on recommendations produced by background reasoning they never saw. If they cannot
 * check what ran, what it cost, and what is stuck, the only rational response to a
 * surprising suggestion is to stop trusting the product.
 */
export default function InspectorPage() {
  const trpc = useTRPC()
  const jobs = useQuery({ ...trpc.inspector.jobs.queryOptions({ limit: 25 }), refetchInterval: 4000 })
  const outbox = useQuery({ ...trpc.inspector.outbox.queryOptions(), refetchInterval: 4000 })
  const spend = useQuery(trpc.inspector.spend.queryOptions({ days: 7 }))

  const counts = jobs.data?.counts ?? {}

  return (
    <div className="mx-auto max-w-4xl px-8 py-10">
      <header className="mb-8">
        <h1 className="text-[22px] font-semibold tracking-tight">Inspector</h1>
        <p className="mt-1 text-[13px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
          Every job, event, and model call NEXUS has run.
        </p>
      </header>

      <section className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="succeeded" value={counts['succeeded'] ?? 0} tone="success" />
        <Tile label="pending" value={counts['pending'] ?? 0} />
        <Tile label="quarantined" value={counts['quarantined'] ?? 0} tone="danger" />
        <Tile label="outbox lag" value={outbox.data?.lag.undispatched ?? 0} tone="warn" />
      </section>

      <Panel title="Jobs" hint="live, refreshed every 4s">
        {jobs.data?.jobs.length === 0 && <Muted>No jobs yet. Capture something, or run `pnpm demo`.</Muted>}
        <ul className="flex flex-col gap-1">
          {jobs.data?.jobs.map((job) => (
            <li key={job.id} className="flex items-center gap-3 py-1.5 text-[12px]">
              <StatusDot status={job.status} />
              <span className="w-44 shrink-0 truncate font-mono text-[11px]">{job.type}</span>
              <span style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
                attempt {job.attempts}/{job.maxAttempts}
              </span>
              {job.lastError && (
                <span className="flex-1 truncate" style={{ color: 'var(--color-danger, oklch(64% 0.19 25))' }}>
                  {job.lastError}
                </span>
              )}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Event store" hint="the outbox, the timeline, and the audit log at once">
        <ul className="flex flex-col gap-1">
          {(outbox.data?.recent ?? []).slice(0, 12).map((event) => {
            const e = event as { seq: number; type: string; dispatchedAt: string | null }
            return (
              <li key={e.seq} className="flex items-center gap-3 py-1 text-[12px]">
                <span
                  className="w-10 shrink-0 font-mono text-[10px]"
                  style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
                >
                  #{e.seq}
                </span>
                <span className="flex-1 truncate font-mono text-[11px]">{e.type}</span>
                <span
                  className="text-[10px]"
                  style={{
                    color: e.dispatchedAt
                      ? 'var(--color-success, oklch(70% 0.15 150))'
                      : 'var(--color-warn, oklch(78% 0.15 80))',
                  }}
                >
                  {e.dispatchedAt ? 'dispatched' : 'pending'}
                </span>
              </li>
            )
          })}
        </ul>
      </Panel>

      <Panel title="Model spend" hint="micro-USD — cents would round every call to zero">
        {(spend.data?.byDay ?? []).length === 0 ? (
          <Muted>No model calls yet. NEXUS has not spent anything.</Muted>
        ) : (
          <ul className="flex flex-col gap-1">
            {(spend.data?.byDay ?? []).map((row) => {
              const r = row as { day: string; spentMicroUsd: number; calls: number }
              return (
                <li key={r.day} className="flex items-center gap-3 py-1 text-[12px]">
                  <span className="w-24 font-mono text-[11px]">{r.day}</span>
                  <span style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
                    {r.calls} calls
                  </span>
                  <span className="ml-auto font-mono">
                    ${(r.spentMicroUsd / 1_000_000).toFixed(4)}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}

function Tile({ label, value, tone }: { label: string; value: number; tone?: 'success' | 'danger' | 'warn' }) {
  const colour =
    tone === 'success'
      ? 'var(--color-success, oklch(70% 0.15 150))'
      : tone === 'danger'
        ? 'var(--color-danger, oklch(64% 0.19 25))'
        : tone === 'warn'
          ? 'var(--color-warn, oklch(78% 0.15 80))'
          : 'var(--color-text-primary, oklch(96% 0.005 265))'

  return (
    <div
      className="rounded-lg border px-3.5 py-3"
      style={{
        borderColor: 'var(--color-border, oklch(26% 0.012 265))',
        background: 'var(--color-bg-1, oklch(18% 0.011 265))',
      }}
    >
      {/* Zero is shown in neutral, not alarm red: an empty quarantine is good news. */}
      <div className="font-mono text-[20px]" style={{ color: value > 0 ? colour : undefined }}>
        {value}
      </div>
      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
        {label}
      </div>
    </div>
  )
}

function StatusDot({ status }: { status: string }) {
  const colour = {
    succeeded: 'var(--color-success, oklch(70% 0.15 150))',
    running: 'var(--color-accent, oklch(62% 0.19 275))',
    pending: 'var(--color-text-tertiary, oklch(62% 0.01 265))',
    failed: 'var(--color-warn, oklch(78% 0.15 80))',
    quarantined: 'var(--color-danger, oklch(64% 0.19 25))',
    cancelled: 'var(--color-text-tertiary, oklch(62% 0.01 265))',
  }[status]

  return <span aria-label={status} className="size-1.5 shrink-0 rounded-full" style={{ background: colour }} />
}

function Panel({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-[13px] font-medium">{title}</h2>
        <span className="text-[11px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
          {hint}
        </span>
      </div>
      <div
        className="rounded-lg border px-4 py-3"
        style={{
          borderColor: 'var(--color-border, oklch(26% 0.012 265))',
          background: 'var(--color-bg-1, oklch(18% 0.011 265))',
        }}
      >
        {children}
      </div>
    </section>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return (
    <p className="py-1 text-[12px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
      {children}
    </p>
  )
}

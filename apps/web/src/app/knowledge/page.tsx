'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTRPC } from '../../lib/trpc.tsx'

/**
 * Knowledge (doc 07 §5.3) — search plus the graph neighbourhood.
 *
 * Both halves run on the algorithmic floor (ADR-019): BM25 and spreading activation, no
 * model call. Showing the activation energy alongside each neighbour is deliberate —
 * "why is this related?" should be answerable by looking, not by trusting.
 */
export default function KnowledgePage() {
  const trpc = useTRPC()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)

  const results = useQuery({
    ...trpc.knowledge.search.queryOptions({ query, limit: 20 }),
    enabled: query.trim().length > 0,
  })

  const neighbourhood = useQuery({
    ...trpc.knowledge.neighbourhood.queryOptions({ nodeId: selected ?? '', maxHops: 2 }),
    enabled: selected !== null,
  })

  const node = useQuery({
    ...trpc.knowledge.node.queryOptions({ nodeId: selected ?? '' }),
    enabled: selected !== null,
  })

  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold tracking-tight">Knowledge</h1>
        <p className="mt-1 text-[13px]" style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
          Full-text and graph search — no model call, works offline.
        </p>
      </header>

      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search everything…"
        className="mb-6 w-full rounded-md border px-3.5 py-2.5 text-[13px] outline-none"
        style={{
          borderColor: 'var(--color-border-strong, oklch(32% 0.015 265))',
          background: 'var(--color-bg-1, oklch(18% 0.011 265))',
          color: 'var(--color-text-primary, oklch(96% 0.005 265))',
        }}
      />

      <div className="grid gap-6 md:grid-cols-[1fr_1fr]">
        <section>
          <h2 className="mb-2 text-[12px] font-medium" style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}>
            Results
          </h2>

          {query.trim().length === 0 && (
            <Muted>
              Nothing indexed is nothing found. Capture with ⌘⇧N, then search here — chunks
              are indexed by the enrichment pipeline as it lands in M2.
            </Muted>
          )}
          {results.data?.hits.length === 0 && query.trim().length > 0 && <Muted>No matches.</Muted>}

          <ul className="flex flex-col gap-1">
            {results.data?.hits.map((hit) => (
              <li key={hit.nodeId}>
                <button
                  onClick={() => setSelected(hit.nodeId)}
                  className="flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-[13px]"
                  style={{
                    borderColor:
                      selected === hit.nodeId
                        ? 'var(--color-accent, oklch(62% 0.19 275))'
                        : 'var(--color-border, oklch(26% 0.012 265))',
                    background: 'var(--color-bg-1, oklch(18% 0.011 265))',
                  }}
                >
                  <span className="flex-1 truncate">{hit.title}</span>
                  <span
                    className="font-mono text-[10px]"
                    style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
                  >
                    {hit.type}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2 className="mb-2 text-[12px] font-medium" style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}>
            Neighbourhood
          </h2>

          {selected === null && <Muted>Select a result to walk its graph.</Muted>}

          {node.data && (
            <div
              className="mb-3 rounded-md border px-3.5 py-3"
              style={{
                borderColor: 'var(--color-border, oklch(26% 0.012 265))',
                background: 'var(--color-bg-1, oklch(18% 0.011 265))',
              }}
            >
              <div className="text-[13px] font-medium">{node.data.node.title}</div>
              {node.data.body && (
                <p
                  className="mt-1.5 whitespace-pre-wrap text-[12px]"
                  style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}
                >
                  {node.data.body.slice(0, 400)}
                </p>
              )}
            </div>
          )}

          <ul className="flex flex-col gap-1">
            {neighbourhood.data?.nodes.map((n) => (
              <li key={n.id} className="flex items-center gap-2 py-1 text-[12px]">
                <span aria-hidden style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
                  {n.hop === 0 ? '◉' : '◌'}
                </span>
                <button onClick={() => setSelected(n.id)} className="flex-1 truncate text-left">
                  {n.title}
                </button>
                {/* The activation energy is shown, not hidden: it is the reason this node
                    is on screen, and a relationship you cannot inspect is one you cannot
                    disagree with. */}
                <span
                  className="font-mono text-[10px]"
                  style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
                >
                  {n.energy.toFixed(2)} · hop {n.hop}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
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

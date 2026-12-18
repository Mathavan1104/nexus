'use client'

import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTRPC } from '../lib/trpc.tsx'

/**
 * The command palette — the primary interface (doc 07 §3.3), not a shortcut for one.
 *
 * Five modes, distinguished by a leading sigil rather than a mode switcher, because a
 * keyboard-first surface should never require a round trip to a menu to change what you
 * are doing:
 *
 *   (none)  navigate        `>` command
 *   `/`     search          `+` capture
 *   `?`     ask AI (M2)
 *
 * Capture lives here on purpose. With no integrations by constraint (ADR-000), capture
 * latency decides whether the graph ever fills up — so the fastest path in the product
 * has to be the one that puts something into it.
 */
type Mode = 'navigate' | 'search' | 'command' | 'capture' | 'ask'

function modeOf(input: string): Mode {
  if (input.startsWith('/')) return 'search'
  if (input.startsWith('>')) return 'command'
  if (input.startsWith('+')) return 'capture'
  if (input.startsWith('?')) return 'ask'
  return 'navigate'
}

const MODE_HINT: Record<Mode, string> = {
  navigate: 'Jump to a surface · / search · + capture · > command · ? ask',
  search: 'Searching your knowledge — BM25, no model call',
  command: 'Run a command',
  capture: 'Capture a thought — Enter to save',
  ask: 'Ask NEXUS (lands with the model pipeline in M2)',
}

export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const router = useRouter()
  const trpc = useTRPC()
  const queryClient = useQueryClient()

  const mode = modeOf(input)
  const term = mode === 'navigate' ? input : input.slice(1).trim()

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setOpen((v) => !v)
      }
      // A dedicated capture chord, so the highest-frequency action does not require
      // opening the palette and then typing a sigil.
      if (event.key === 'n' && (event.metaKey || event.ctrlKey) && event.shiftKey) {
        event.preventDefault()
        setInput('+')
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const search = useQuery({
    ...trpc.knowledge.search.queryOptions({ query: term, limit: 8 }),
    enabled: open && mode === 'search' && term.length > 0,
  })

  const capture = useMutation(
    trpc.capture.quickCapture.mutationOptions({
      onSuccess: () => {
        // Invalidate rather than optimistically insert: the server derives the title and
        // may enrich it, so guessing the row would show something the server disagrees
        // with a moment later.
        void queryClient.invalidateQueries({ queryKey: trpc.capture.inbox.queryKey() })
        setInput('')
        setOpen(false)
      },
    }),
  )

  const close = useCallback(() => {
    setOpen(false)
    setInput('')
  }, [])

  const go = useCallback(
    (href: string) => {
      router.push(href)
      close()
    },
    [router, close],
  )

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command palette"
      className="fixed inset-0 z-50 flex items-start justify-center pt-[18vh]"
    >
      <div
        aria-hidden
        onClick={close}
        className="absolute inset-0"
        style={{ background: 'oklch(8% 0.01 265 / 0.6)' }}
      />

      <div
        className="nx-glass relative w-full max-w-xl overflow-hidden rounded-xl shadow-2xl"
        style={{ boxShadow: '0 24px 60px oklch(6% 0.01 265 / 0.55)' }}
      >
        <Command shouldFilter={mode === 'navigate' || mode === 'command'} loop>
          <div
            className="flex items-center gap-2 border-b px-3"
            style={{ borderColor: 'var(--color-border, oklch(26% 0.012 265))' }}
          >
            <Command.Input
              autoFocus
              value={input}
              onValueChange={setInput}
              placeholder="Type to navigate, or / + > ?"
              className="w-full bg-transparent py-3 text-[14px] outline-none"
              style={{ color: 'var(--color-text-primary, oklch(96% 0.005 265))' }}
              onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>) => {
                if (event.key === 'Enter' && mode === 'capture' && term.length > 0) {
                  event.preventDefault()
                  capture.mutate({ text: term })
                }
              }}
            />
          </div>

          <Command.List className="nx-scrollbar max-h-80 overflow-y-auto p-1.5">
            {mode === 'navigate' && (
              <Command.Group heading="Go to">
                <Item onSelect={() => go('/')}>Today</Item>
                <Item onSelect={() => go('/knowledge')}>Knowledge</Item>
                <Item onSelect={() => go('/inspector')}>Inspector</Item>
              </Command.Group>
            )}

            {mode === 'command' && (
              <Command.Group heading="Commands">
                <Item onSelect={() => go('/inspector')}>Inspector: jobs and outbox</Item>
                <Item onSelect={() => setInput('+')}>Capture a thought</Item>
                <Item onSelect={() => setInput('/')}>Search knowledge</Item>
              </Command.Group>
            )}

            {mode === 'capture' && (
              <div className="px-3 py-6 text-center text-[12px]">
                {term.length === 0 ? (
                  <span style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}>
                    Start typing. Enter saves and closes.
                  </span>
                ) : (
                  <span style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}>
                    {capture.isPending ? 'Saving…' : `Enter to capture "${term.slice(0, 60)}"`}
                  </span>
                )}
              </div>
            )}

            {mode === 'search' && (
              <>
                {term.length === 0 && <Empty>Type to search everything you have captured.</Empty>}
                {term.length > 0 && search.isLoading && <Empty>Searching…</Empty>}
                {search.data?.hits.length === 0 && <Empty>No matches.</Empty>}
                {search.data?.hits.map((hit) => (
                  <Item key={hit.nodeId} onSelect={() => go(`/knowledge?node=${hit.nodeId}`)}>
                    <span className="truncate">{hit.title}</span>
                    <span
                      className="ml-auto font-mono text-[10px]"
                      style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
                    >
                      {hit.type}
                    </span>
                  </Item>
                ))}
              </>
            )}

            {mode === 'ask' && (
              <Empty>
                Asking NEXUS needs the model pipeline, which lands in M2. Until then, search
                (/) runs entirely offline.
              </Empty>
            )}
          </Command.List>

          <div
            className="flex items-center justify-between border-t px-3 py-1.5 text-[11px]"
            style={{
              borderColor: 'var(--color-border, oklch(26% 0.012 265))',
              color: 'var(--color-text-tertiary, oklch(62% 0.01 265))',
            }}
          >
            <span>{MODE_HINT[mode]}</span>
            <kbd className="font-mono">esc</kbd>
          </div>
        </Command>
      </div>
    </Command.Dialog>
  )
}

function Item({ children, onSelect }: { children: React.ReactNode; onSelect: () => void }) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-[13px] data-[selected=true]:bg-[var(--color-bg-3,oklch(25%_0.014_265))]"
      style={{ color: 'var(--color-text-secondary, oklch(76% 0.008 265))' }}
    >
      {children}
    </Command.Item>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="px-3 py-6 text-center text-[12px]"
      style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
    >
      {children}
    </div>
  )
}

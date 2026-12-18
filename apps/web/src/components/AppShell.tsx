'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import { Sidebar } from './Sidebar.tsx'
import { CommandPalette } from './CommandPalette.tsx'

/**
 * The operating shell (doc 07 §3): persistent chrome, the palette, and the global
 * keyboard map.
 *
 * `g`-prefixed chords navigate. They are handled here rather than per-page so the map is
 * one thing you can read, and so a chord cannot mean different things on different
 * screens — which is the fastest way to make a keyboard product feel unreliable.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter()

  useEffect(() => {
    let awaitingChord = false
    let chordTimer: ReturnType<typeof setTimeout> | undefined

    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false
      return (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        // cmdk's input lives inside the dialog; chords must not fire while typing there.
        target.closest('[cmdk-root]') !== null
      )
    }

    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return

      if (awaitingChord) {
        awaitingChord = false
        clearTimeout(chordTimer)
        const destination = { t: '/', k: '/knowledge', i: '/inspector' }[event.key]
        if (destination) {
          event.preventDefault()
          router.push(destination)
        }
        return
      }

      if (event.key === 'g') {
        awaitingChord = true
        // A chord that never expires means a stray `g` silently swallows the next
        // keystroke, which reads as the app dropping input.
        chordTimer = setTimeout(() => {
          awaitingChord = false
        }, 1200)
      }
    }

    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      clearTimeout(chordTimer)
    }
  }, [router])

  return (
    <div className="flex h-dvh overflow-hidden">
      <Sidebar />
      <main className="nx-scrollbar flex-1 overflow-y-auto">{children}</main>
      <CommandPalette />
      <Dock />
    </div>
  )
}

/**
 * The dock (doc 07 §3.2). Minimal at M0: it exists to hold live surfaces — running agent
 * runs, due reviews, the focus timer — as those milestones land. For now it carries the
 * one affordance a new user needs to discover, which is the palette itself.
 */
function Dock() {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center">
      <div
        className="nx-glass pointer-events-auto flex items-center gap-3 rounded-full px-3.5 py-1.5 text-[11px]"
        style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
      >
        <span>
          <kbd className="font-mono">⌘K</kbd> palette
        </span>
        <span aria-hidden style={{ color: 'var(--color-border-strong, oklch(32% 0.015 265))' }}>
          ·
        </span>
        <span>
          <kbd className="font-mono">⌘⇧N</kbd> capture
        </span>
      </div>
    </div>
  )
}

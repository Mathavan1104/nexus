import type { ReactElement } from 'react'
import { cn } from '../cn.ts'

/**
 * Kbd — keycap rendering for the keyboard-first shell (doc 07 §1.4, §3.3, §3.4).
 *
 * "The keyboard is the primary pointer" is only true if the bindings are *visible*: the
 * palette right-aligns them on every command row, empty states teach them, and the
 * keyboard-map overlay is built from them. So this component is used hundreds of times per
 * session and has one job it must not get wrong — the glyphs are for the eye, and the
 * spoken form is for the ear.
 *
 * A screen reader announcing "⌘ ⇧ C" is announcing nothing. Each cap therefore carries a
 * visual glyph marked `aria-hidden`, while the wrapper carries a spelled-out
 * `aria-label` ("Command Shift C"). The glyph is decoration over an accessible name, not
 * a substitute for one.
 */

/**
 * Glyph and spoken name per key token. Keys not listed render verbatim, which is right for
 * letters, digits, and words like `Home`.
 */
const KEY_GLYPHS: Readonly<Record<string, { readonly glyph: string; readonly spoken: string }>> = {
  cmd: { glyph: '⌘', spoken: 'Command' },
  meta: { glyph: '⌘', spoken: 'Command' },
  mod: { glyph: '⌘', spoken: 'Command' },
  ctrl: { glyph: '⌃', spoken: 'Control' },
  control: { glyph: '⌃', spoken: 'Control' },
  alt: { glyph: '⌥', spoken: 'Alt' },
  option: { glyph: '⌥', spoken: 'Option' },
  shift: { glyph: '⇧', spoken: 'Shift' },
  enter: { glyph: '↵', spoken: 'Enter' },
  return: { glyph: '↵', spoken: 'Return' },
  esc: { glyph: 'Esc', spoken: 'Escape' },
  escape: { glyph: 'Esc', spoken: 'Escape' },
  tab: { glyph: '⇥', spoken: 'Tab' },
  backspace: { glyph: '⌫', spoken: 'Backspace' },
  delete: { glyph: '⌦', spoken: 'Delete' },
  space: { glyph: '␣', spoken: 'Space' },
  up: { glyph: '↑', spoken: 'Up arrow' },
  down: { glyph: '↓', spoken: 'Down arrow' },
  left: { glyph: '←', spoken: 'Left arrow' },
  right: { glyph: '→', spoken: 'Right arrow' },
  arrowup: { glyph: '↑', spoken: 'Up arrow' },
  arrowdown: { glyph: '↓', spoken: 'Down arrow' },
  arrowleft: { glyph: '←', spoken: 'Left arrow' },
  arrowright: { glyph: '→', spoken: 'Right arrow' },
}

export interface KeyCap {
  readonly glyph: string
  readonly spoken: string
}

/** Resolve one key token to its cap. Exported because the keyboard-map overlay and the
 *  Settings remapper need the same mapping without rendering anything. */
export function keyCap(token: string): KeyCap {
  const known = KEY_GLYPHS[token.trim().toLowerCase()]
  if (known !== undefined) return known
  const literal = token.trim()
  // Single letters read better capitalised on the cap and spoken as themselves.
  const glyph = literal.length === 1 ? literal.toUpperCase() : literal
  return { glyph, spoken: glyph }
}

/**
 * Split a combo. `+` joins simultaneous keys (`Cmd+K`); a space separates a chord
 * (`G T` — press G, then T), which §3.4 uses for every navigation binding.
 */
export function parseCombo(combo: string): readonly string[][] {
  return combo
    .split(' ')
    .map((chord) => chord.trim())
    .filter((chord) => chord.length > 0)
    .map((chord) => chord.split('+').filter((key) => key.length > 0))
}

export const KBD_SIZES = ['sm', 'md'] as const
export type KbdSize = (typeof KBD_SIZES)[number]

export interface KbdProps {
  /** `"Cmd+K"`, or a chord like `"G T"`. */
  readonly combo: string
  readonly size?: KbdSize
  readonly className?: string
}

export function Kbd(props: KbdProps): ReactElement {
  const { combo, size = 'sm', className } = props
  const chords = parseCombo(combo)

  const spoken = chords
    .map((chord) => chord.map((key) => keyCap(key).spoken).join(' '))
    .join(', then ')

  return (
    <span
      className={cn('inline-flex items-center gap-0.5 align-middle', className)}
      aria-label={spoken}
      role="img"
      data-part="kbd"
    >
      {chords.map((chord, chordIndex) => (
        // Index keys are correct here: a combo is a positional list of tokens with no
        // identity of its own, and it re-renders wholesale when the binding changes.
        <span key={`chord-${String(chordIndex)}`} className="inline-flex items-center gap-0.5">
          {chordIndex > 0 ? (
            <span aria-hidden="true" className="px-0.5 text-text-tertiary">
              then
            </span>
          ) : null}
          {chord.map((key, keyIndex) => (
            <kbd
              key={`key-${String(keyIndex)}`}
              aria-hidden="true"
              data-part="cap"
              className={cn(
                'inline-flex items-center justify-center rounded-xs border border-border',
                'bg-bg-2 font-mono text-text-secondary shadow-[var(--shadow-edge-light)]',
                size === 'sm' ? 'h-4 min-w-4 px-1 text-2xs' : 'h-5 min-w-5 px-1.5 text-xs',
              )}
            >
              {keyCap(key).glyph}
            </kbd>
          ))}
        </span>
      ))}
    </span>
  )
}

'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { SystemChip } from './SystemChip.tsx'

/**
 * Module navigation (doc 07 §3.1).
 *
 * Only the surfaces that exist are listed. A sidebar full of greyed-out modules teaches
 * the user that most of the product does not work; the roadmap belongs in the roadmap.
 */
const NAV = [
  { href: '/', label: 'Today', hint: 'g t' },
  { href: '/knowledge', label: 'Knowledge', hint: 'g k' },
  { href: '/inspector', label: 'Inspector', hint: 'g i' },
] as const

export function Sidebar() {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Modules"
      className="flex h-full w-52 shrink-0 flex-col justify-between border-r"
      style={{
        background: 'var(--color-bg-1, oklch(18% 0.011 265))',
        borderColor: 'var(--color-border, oklch(26% 0.012 265))',
      }}
    >
      <div className="flex flex-col gap-0.5 p-2">
        <div className="flex items-center gap-2 px-2 pb-3 pt-1">
          <span
            className="text-[13px] font-semibold tracking-tight"
            style={{ color: 'var(--color-text-primary, oklch(96% 0.005 265))' }}
          >
            NEXUS
          </span>
        </div>

        {NAV.map((item) => {
          const active = pathname === item.href
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className="flex items-center justify-between rounded px-2 py-1.5 text-[13px] transition-colors"
              style={{
                background: active ? 'var(--color-bg-3, oklch(25% 0.014 265))' : 'transparent',
                color: active
                  ? 'var(--color-text-primary, oklch(96% 0.005 265))'
                  : 'var(--color-text-secondary, oklch(76% 0.008 265))',
              }}
            >
              <span>{item.label}</span>
              <kbd
                className="font-mono text-[10px]"
                style={{ color: 'var(--color-text-tertiary, oklch(62% 0.01 265))' }}
              >
                {item.hint}
              </kbd>
            </Link>
          )
        })}
      </div>

      <div className="border-t p-1" style={{ borderColor: 'var(--color-border, oklch(26% 0.012 265))' }}>
        <SystemChip />
      </div>
    </nav>
  )
}

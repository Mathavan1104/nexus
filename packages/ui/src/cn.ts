import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Conditional class names, with later Tailwind utilities winning over earlier conflicting
 * ones.
 *
 * `clsx` alone would emit `"px-2 px-4"` and leave the outcome to CSS source order — which
 * for utility classes is the order Tailwind generated them, not the order the caller wrote
 * them. That makes a `className` prop unable to reliably override a component's own
 * padding, which is the single most common thing a `className` prop is for. `twMerge`
 * resolves the conflict by intent instead.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}

export type { ClassValue }

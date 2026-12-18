import { defineConfig } from 'vitest/config'

/**
 * jsdom, not happy-dom: we only need a parser and an element API to assert on rendered
 * markup, and jsdom's is the one whose behaviour matches browsers where it matters
 * (attribute casing, `dataset`, SVG element interfaces).
 *
 * Components are rendered with `renderToStaticMarkup` rather than a client root â€” see
 * src/testing/render.ts for why.
 */
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
  esbuild: {
    jsx: 'automatic',
  },
})

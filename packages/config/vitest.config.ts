import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // The fixture is deliberately broken source; it is lint input, not a test file.
    exclude: ['**/node_modules/**', '**/__fixtures__/**'],
  },
})

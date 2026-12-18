import globals from 'globals'
import { nexusConfig } from '@nexus/config/eslint'

/**
 * The base config ships Node globals only, and says so: "Browser globals are added by
 * packages/ui and apps/web on top of this, rather than being assumed everywhere." This is
 * that addition â€” plus the `.tsx` half of the base config's test-file relaxation, whose
 * glob only covers `.test.ts`.
 */
export default [
  ...nexusConfig({ package: 'ui' }),
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
  {
    files: ['**/*.test.tsx', 'src/testing/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-console': 'off',
    },
  },
]

import globals from 'globals'
import { nexusConfig } from '@nexus/config/eslint'

export default [
  ...nexusConfig({ package: 'web', extraIgnores: ['.next/**', 'next-env.d.ts'] }),
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },
]

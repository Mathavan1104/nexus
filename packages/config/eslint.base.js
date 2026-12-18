import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { restrictedZonesFor } from './boundaries.js'

/**
 * Shared flat ESLint config for every NEXUS package.
 *
 * Usage from a package's own eslint.config.js:
 *
 *   import { nexusConfig } from '@nexus/config/eslint'
 *   export default nexusConfig({ package: 'core' })
 *
 * @param {{ package: import('./boundaries.js').PackageName, extraIgnores?: string[] }} options
 */
export function nexusConfig(options) {
  const zones = restrictedZonesFor(options.package)

  return tseslint.config(
    {
      ignores: [
        '**/dist/**',
        '**/.next/**',
        '**/.turbo/**',
        '**/node_modules/**',
        '**/coverage/**',
        '**/*.generated.ts',
        ...(options.extraIgnores ?? []),
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      // Both processes are Node (ADR-002). Browser globals are added by packages/ui and
      // apps/web on top of this, rather than being assumed everywhere.
      languageOptions: {
        globals: { ...globals.node },
        ecmaVersion: 2023,
        sourceType: 'module',
      },
      rules: {
        // ADR-003: `any` is banned outright. An AI product that lets model output flow
        // through untyped is a production-incident generator; the discipline has to be
        // absolute or it erodes at exactly the boundaries that matter most.
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/no-unused-vars': [
          'error',
          { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
        ],
        '@typescript-eslint/consistent-type-imports': [
          'error',
          { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
        ],
        '@typescript-eslint/no-non-null-assertion': 'error',

        // ADR-002 module boundaries, mechanically enforced.
        'no-restricted-imports': ['error', { patterns: zones }],

        // Local-first means local-first. Nothing but the ModelGateway opens a socket
        // (ADR-000/ADR-009), and the gateway re-enables fetch for itself with an inline
        // eslint-disable that a reviewer can actually see.
        'no-restricted-globals': [
          'error',
          {
            name: 'fetch',
            message:
              'Direct network access. The ONLY permitted egress is the LLM chat API via ModelGateway (ADR-000, ADR-009). If you are inside the gateway, disable this rule on the line with a comment explaining why.',
          },
        ],

        /**
         * TypeScript syntax Node cannot run.
         *
         * NEXUS has no build step — Node executes the .ts files directly by stripping
         * type annotations (ADR-018: one command, no toolchain). Stripping can only
         * *erase*; it cannot *synthesise*. So any construct that compiles to runtime code
         * is unusable, and fails at import time rather than at typecheck. Catching these
         * in lint keeps the failure at the keyboard instead of at `pnpm nexus`.
         */
        'no-restricted-syntax': [
          'error',
          {
            selector: 'TSParameterProperty',
            message:
              'Parameter properties emit an assignment Node cannot synthesise in strip-only mode. Declare the field and assign it in the constructor body.',
          },
          {
            selector: 'TSEnumDeclaration[declare=false]',
            message:
              'Enums emit a runtime object Node cannot synthesise in strip-only mode. Use `as const` arrays plus a union type — which is also what the SQLite schema convention expects (doc 03 §1.5).',
          },
          {
            selector: 'TSModuleDeclaration[declare=false]',
            message:
              'Namespaces emit runtime code Node cannot synthesise in strip-only mode. Use modules.',
          },
        ],

        eqeqeq: ['error', 'always', { null: 'ignore' }],
        'no-console': ['warn', { allow: ['warn', 'error'] }],
        'prefer-const': 'error',
        'no-var': 'error',
      },
    },
    // Tests may reach for the sharp tools; they are not shipped.
    {
      files: ['**/*.test.ts', '**/*.spec.ts', '**/test/**', '**/__fixtures__/**'],
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        '@typescript-eslint/no-non-null-assertion': 'off',
        'no-console': 'off',
      },
    },
    // CLI entry points, build scripts, and migration scripts: printing to stdout is the
    // whole point of them, so `no-console` would be noise rather than signal.
    {
      files: ['scripts/**', '**/*.config.{js,mjs,ts}', '**/src/main.ts', '**/src/cli.ts'],
      rules: {
        'no-console': 'off',
      },
    },
  )
}

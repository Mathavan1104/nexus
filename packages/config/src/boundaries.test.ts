import { describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { PACKAGES, PACKAGE_NAMES, restrictedZonesFor } from '../boundaries.js'
import { nexusConfig } from '../eslint.base.js'

const here = dirname(fileURLToPath(import.meta.url))

describe('package dependency graph', () => {
  it('has no cycles: every dependency points strictly downward', () => {
    for (const name of PACKAGE_NAMES) {
      const spec = PACKAGES[name]
      for (const dep of spec.mayImport) {
        expect(
          PACKAGES[dep].layer,
          `${name} (layer ${spec.layer}) may not import ${dep} (layer ${PACKAGES[dep].layer}) — dependencies must flow downward`,
        ).toBeLessThan(spec.layer)
      }
    }
  })

  it('declares every package it references', () => {
    for (const name of PACKAGE_NAMES) {
      for (const dep of PACKAGES[name].mayImport) {
        expect(PACKAGE_NAMES, `${name} lists unknown package ${dep}`).toContain(dep)
      }
    }
  })

  it('keeps the engine free of UI code', () => {
    // A headless process importing React drags a DOM dependency into a worker that has
    // no document. Worth an explicit test because it is easy to do by accident.
    expect(PACKAGES.engine.mayImport).not.toContain('ui')
  })

  it('keeps the domain layer pure', () => {
    expect(PACKAGES.core.mayImport).not.toContain('db')
    expect(PACKAGES.core.mayImport).not.toContain('ai')
  })

  it('forbids deep imports from every package', () => {
    for (const name of PACKAGE_NAMES) {
      const patterns = restrictedZonesFor(name).flatMap((z) => z.group)
      expect(patterns.some((p) => p.endsWith('/src/*'))).toBe(true)
    }
  })
})

describe('the boundary rule actually bites', () => {
  it('reports an error on a deliberate cross-package import', async () => {
    const eslint = new ESLint({
      overrideConfigFile: true,
      // typescript-eslint's ConfigArray and eslint's own Config describe the same flat
      // config with structurally different types (their `languageOptions` index
      // signatures disagree), and exactOptionalPropertyTypes makes the mismatch fatal.
      // The cast is confined to this seam rather than relaxing the compiler for
      // everyone — ADR-003's strictness is worth more than one tidy line here.
      overrideConfig: nexusConfig({ package: 'config' }) as unknown as ESLint.Options['overrideConfig'],
      // The package's own config ignores __fixtures__; here we lint it on purpose.
      ignore: false,
    })

    const results = await eslint.lintFiles([resolve(here, '__fixtures__/illegal-import.ts')])
    const messages = results.flatMap((r) => r.messages)
    const violations = messages.filter((m) => m.ruleId === 'no-restricted-imports')

    expect(
      violations.length,
      `Expected the fixture's illegal imports to be reported. Got: ${JSON.stringify(messages, null, 2)}`,
    ).toBeGreaterThanOrEqual(2)
    expect(violations[0]?.message).toMatch(/may only import/i)
  })
})

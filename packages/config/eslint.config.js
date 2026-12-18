import { nexusConfig } from './eslint.base.js'

export default nexusConfig({
  package: 'config',
  // The fixture below is a deliberate boundary violation used by boundaries.test.ts.
  // It must not be linted as ordinary source — it is expected to fail.
  extraIgnores: ['**/__fixtures__/**'],
})

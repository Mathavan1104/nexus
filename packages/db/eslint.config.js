import { nexusConfig } from '@nexus/config/eslint'

export default nexusConfig({
  package: 'db',
  extraIgnores: ['generated/**'],
})

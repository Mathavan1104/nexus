/** @type {import('prettier').Config} */
export default {
  semi: false,
  singleQuote: true,
  trailingComma: 'all',
  printWidth: 100,
  arrowParens: 'always',
  endOfLine: 'lf',
  overrides: [
    {
      files: '*.md',
      options: { printWidth: 90, proseWrap: 'always' },
    },
    {
      files: '*.prisma',
      options: { printWidth: 120 },
    },
  ],
}

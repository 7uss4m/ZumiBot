// Type-aware promise-safety rules only. Prettier owns formatting, so no preset and no stylistic rule here.
import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

// typescript-eslint needs the classic compiler API, which the root's TypeScript 7 (used by tsc) no longer has, so it
// lives in the zumi-bot-lint workspace with TypeScript 6. npm still hoists some of its deps (ts-api-utils) to the root,
// where `typescript` would mean 7, so inside this lint process every `typescript` import resolves to the workspace's 6.
const require = createRequire(new URL('./zumi-bot-lint/package.json', import.meta.url))
const ts6 = pathToFileURL(require.resolve('typescript')).href
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'typescript' ? { url: ts6, format: 'commonjs', shortCircuit: true } : next(specifier, context)
})
const tseslint = require('typescript-eslint')

const sources = ['zumi-bot-server/backend/src', 'zumi-bot-server/frontend/src', 'zumi-bot-server/shared/src', 'zumi-bot-desktop/src']

// The code already carries `eslint-disable` comments for react-hooks/exhaustive-deps (for editors that run it). ESLint
// fails on a directive naming an unknown rule, so this stub defines it; it is never turned on.
const reactHooksStub = { rules: { 'exhaustive-deps': { create: () => ({}) } } }

export default tseslint.config(
  {
    // ESLint lints every .js/.mjs/.cjs by default; ignoring them leaves only the TypeScript matched by `files` below.
    ignores: [
      '**/*.{js,mjs,cjs,jsx}',
      '**/dist/**',
      '**/node_modules/**',
      '**/tests/**',
      '**/e2e/**',
      '**/fixtures/**',
      '**/*.test.*',
      'zumi-bot-site/**',
      'zumi-bot-docs/**',
      // Worktrees each carry their own eslint.config.mjs, which ESLint 10 would load and fail on without their installs.
      '.claude/**',
      '.worktrees/**'
    ]
  },
  {
    // Old directives for rules that are not on here (no-control-regex) are not this config's business.
    linterOptions: { reportUnusedDisableDirectives: 'off' }
  },
  {
    files: sources.map((dir) => `${dir}/**/*.{ts,tsx,mts,cts}`),
    plugins: { 'react-hooks': reactHooksStub }
  },
  {
    files: sources.map((dir) => `${dir}/**/*.{ts,tsx,mts,cts}`),
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error'
    }
  },
  {
    // The service worker is outside frontend/tsconfig.json (it has WebWorker types, not DOM), so the project service
    // cannot find its tsconfig by name.
    files: ['zumi-bot-server/frontend/src/sw/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: false, project: 'zumi-bot-server/frontend/tsconfig.sw.json', tsconfigRootDir: import.meta.dirname }
    }
  }
)

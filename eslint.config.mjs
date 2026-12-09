import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const routeBoundary = 'Route handlers belong in src/app/api/**. Module api files define schemas.';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    '.next/**',
    '**/.next/**',
    'public/offline-reader.js',
    'public/offline-build.js',
    'public/v2/**',
    'v2/**',
    'v2-mockups/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    'test-results/**',
    'playwright-report/**',
    'docs/**',
    '.worktrees/**',
    '**/.worktrees/**',
  ]),
  {
    rules: {
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    files: ['src/modules/*/api/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'next/server', message: routeBoundary }] },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression[source.value="next/server"]', message: routeBoundary },
        {
          selector: 'CallExpression[callee.name="require"][arguments.0.value="next/server"]',
          message: routeBoundary,
        },
      ],
    },
  },
]);

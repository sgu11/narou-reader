import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    // Bound forks on shared high-core hosts; CPU count is not a memory budget.
    maxWorkers: 4,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    env: {
      // Unit tests never touch a real database; this only satisfies
      // src/lib/env.ts import-time validation in shells without .env.
      DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://test:test@localhost:5432/shosetu_test',
    },
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
});

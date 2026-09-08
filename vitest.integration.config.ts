import { defineConfig } from 'vitest/config'
import path from 'node:path'

/**
 * Integration tests that drive the REAL DuckDB engine through the actual IPC
 * handlers (`*.itest.ts`). Deliberately kept out of `vitest.config.ts`, and so
 * out of `npm test` and CI: they need a compiled `duckdb` binding, and CI has
 * no DuckDB build (CLAUDE.md §34 — the link step alone costs ~9 GB RAM).
 *
 * Run locally, after `npm run rebuild`:  npm run test:integration
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    include: ['electron/**/*.itest.ts'],
  },
})

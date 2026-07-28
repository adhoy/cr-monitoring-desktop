import { defineConfig } from 'vitest/config'
import path from 'node:path'

/**
 * Test config kept separate from `vite.config.ts` on purpose.
 *
 * The app config loads `vite-plugin-electron` and `vite-plugin-electron-renderer`.
 * The latter rewrites Node builtins (`path`, `fs`, …) into renderer-safe shims, so
 * pulling it into the test run breaks any module under test that imports them —
 * `electron/security.ts` fails at import time with "require is not defined".
 * Tests exercise pure logic and need neither plugin: no Electron is spawned, and
 * nothing here is bundled for a renderer.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    // Both halves of the app: renderer utilities and the main-process security
    // boundary. `electron/**` is easy to forget — it holds the code that runs
    // with full Node privileges.
    include: ['src/**/*.test.ts', 'electron/**/*.test.ts'],
  },
})

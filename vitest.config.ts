import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    // Proves the test database and holds a run-wide lock (one `vitest` run at a time).
    globalSetup: ['./tests/global-setup.ts'],
    // Loads .env.test (dedicated Neon test branch) and refuses to fall back to .env.
    setupFiles: ['./vitest.setup.ts'],
    include: ['tests/**/*.test.ts', 'tests/int/**/*.int.spec.ts'],
    // All suites share one test database: run files one at a time so resets don't collide.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})

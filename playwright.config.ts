import { defineConfig, devices } from '@playwright/test'

import { loadTestEnv } from './tests/helpers/load-test-env'

/**
 * E2E runs against the dedicated TEST database (`.env.test`), never the dev database in `.env`.
 *
 * Playwright always starts its own dev server on E2E_PORT with the test env, after
 * `tests/e2e/assert-test-db.ts` proves the database carries the test marker. It never reuses a
 * server that's already running, since that one may be connected to the dev database.
 */
const testEnv = loadTestEnv()
const E2E_PORT = 3100
const baseURL = `http://localhost:${E2E_PORT}`

export default defineConfig({
  testDir: './tests/e2e',
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL,
    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
  ],
  webServer: {
    command: `npx tsx tests/e2e/assert-test-db.ts && npx next dev --port ${E2E_PORT}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
    // Next never overrides variables that are already set, so these beat `.env`.
    env: { ...testEnv, NEXT_DIST_DIR: '.next-e2e', NODE_OPTIONS: '--no-deprecation' },
  },
})

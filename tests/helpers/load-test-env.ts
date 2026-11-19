/**
 * Loads `.env.test` (the dedicated test database) into `process.env`, for Vitest and Playwright.
 *
 * `override: true` so nothing inherited from the shell or `.env` can win. Fails fast instead
 * of silently falling back to `.env`. Sets `TEST_ENV_FILE`, which `assertTestDatabase()`
 * requires before any test code may touch a database.
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

export function loadTestEnv(): Record<string, string> {
  const envTestPath = path.resolve(process.cwd(), '.env.test')
  if (!fs.existsSync(envTestPath)) {
    throw new Error(
      'Missing .env.test: copy .env.test.example and point DATABASE_URL at the TEST database.',
    )
  }
  const { parsed = {} } = dotenv.config({ path: envTestPath, override: true })
  process.env.TEST_ENV_FILE = envTestPath
  return { ...parsed, TEST_ENV_FILE: envTestPath }
}

/**
 * Loads the test env file (the dedicated test database) into `process.env`, for Vitest and
 * Playwright.
 *
 * `.env.test.local` wins over `.env.test` when it exists, so the suite can run against a local
 * Postgres (e.g. offline, see `scripts/offline-db.sh`) without touching the Neon config.
 *
 * `override: true` so nothing inherited from the shell or `.env` can win. Fails fast instead
 * of silently falling back to `.env`. Sets `TEST_ENV_FILE`, which `assertTestDatabase()`
 * requires before any test code may touch a database.
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

/** Test env files in priority order. */
export const TEST_ENV_FILES = ['.env.test.local', '.env.test'] as const

/** Absolute path of the test env file to use: `.env.test.local` if present, else `.env.test`. */
export function resolveTestEnvFile(cwd: string = process.cwd()): string {
  for (const file of TEST_ENV_FILES) {
    const candidate = path.resolve(cwd, file)
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error(
    'Missing .env.test: copy .env.test.example and point DATABASE_URL at the TEST database ' +
      '(or run `npm run offline:setup` for a local Postgres).',
  )
}

export function loadTestEnv(cwd: string = process.cwd()): Record<string, string> {
  const envTestPath = resolveTestEnvFile(cwd)
  const { parsed = {} } = dotenv.config({ path: envTestPath, override: true })
  process.env.TEST_ENV_FILE = envTestPath
  return { ...parsed, TEST_ENV_FILE: envTestPath }
}

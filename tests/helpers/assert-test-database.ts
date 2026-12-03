/**
 * Safety guard: tests may only ever touch the dedicated TEST database.
 *
 * Two layers:
 * 1. `assertTestDatabase()` (sync, cheap): the test env file (`.env.test.local` or
 *    `.env.test`) was loaded, NODE_ENV isn't production, and DATABASE_URL is not the same
 *    database as any other `.env*` file. Neon serves one database under a pooled
 *    (`ep-x-pooler…`) and a direct (`ep-x…`) hostname, so hosts are compared by endpoint id.
 * 2. `assertTestDatabaseMarker()` (async, positive check): the database itself must carry
 *    the marker comment, set once on the test database only (Neon "test" branch, or the
 *    local `onestopevents_test` database created by `scripts/offline-db.sh`):
 *      COMMENT ON DATABASE neondb IS 'onestopevents-test-database'
 *    A blocklist can miss an unknown URL; the marker can't be faked by a misconfigured URL.
 *    (Resetting the test branch from its parent removes the marker: re-run the COMMENT.)
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import pg from 'pg'

export const TEST_DATABASE_MARKER = 'onestopevents-test-database'

const MARKER_SQL = `SELECT shobj_description(oid, 'pg_database') AS marker
  FROM pg_database WHERE datname = current_database()`

/** `endpoint/database`, ignoring Neon's `-pooler` suffix and credentials. */
export const databaseIdentity = (url: string): string => {
  const { hostname, pathname } = new URL(url)
  const [endpoint = hostname] = hostname.split('.')
  return `${endpoint.replace(/-pooler$/, '')}${pathname}`
}

/**
 * DATABASE_URLs from every other `.env*` file in `cwd` (dev, local, production…): everything
 * except the loaded test env file (`TEST_ENV_FILE`) and `*.example` templates.
 */
export const otherDatabaseUrls = (
  cwd: string = process.cwd(),
  testEnvFile: string = process.env.TEST_ENV_FILE ?? '.env.test',
): { file: string; url: string }[] =>
  fs
    .readdirSync(cwd)
    .filter(
      (f) => /^\.env/.test(f) && f !== path.basename(testEnvFile) && !f.endsWith('.example'),
    )
    .flatMap((file) => {
      const url = dotenv.parse(fs.readFileSync(path.resolve(cwd, file))).DATABASE_URL
      return url ? [{ file, url }] : []
    })

/** Synchronous checks; throws unless DATABASE_URL can only be the test database. */
export function assertTestDatabase(
  url: string | undefined = process.env.DATABASE_URL,
  cwd: string = process.cwd(),
): void {
  if (!process.env.TEST_ENV_FILE) {
    throw new Error('Refusing: the test env file was not loaded (run tests through Vitest).')
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing: NODE_ENV is production.')
  }
  if (!url) throw new Error('Refusing: DATABASE_URL is not set.')

  const target = databaseIdentity(url)
  const clash = otherDatabaseUrls(cwd).find((other) => databaseIdentity(other.url) === target)
  if (clash) {
    throw new Error(
      `Refusing: DATABASE_URL (${target}) is the same database as ${clash.file}. Point the test env file at the test database.`,
    )
  }
}

/** Throws unless `marker` (the database comment) is the test-database marker. */
export function assertMarker(marker: unknown, where: string): void {
  if (marker !== TEST_DATABASE_MARKER) {
    throw new Error(
      `Refusing: ${where} is not marked as the test database (comment: ${JSON.stringify(marker)}).`,
    )
  }
}

/**
 * Positive check over a fresh connection to DATABASE_URL, BEFORE Payload connects (connecting
 * runs the dev schema push, which must never hit a non-test database).
 */
export async function assertTestDatabaseMarker(
  url: string | undefined = process.env.DATABASE_URL,
): Promise<void> {
  assertTestDatabase(url)
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    const { rows } = await client.query<{ marker: string | null }>(MARKER_SQL)
    assertMarker(rows[0]?.marker, 'DATABASE_URL')
  } finally {
    await client.end()
  }
}

export { MARKER_SQL }

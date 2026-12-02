/**
 * Vitest global setup (runs once per `vitest` process, before any test file).
 *
 * 1. Proves the test env file (`.env.test.local` or `.env.test`) points at the marked test
 *    database before anything connects.
 * 2. Serializes whole test RUNS: every suite shares one test branch, and `resetTestDatabase`
 *    in one run would delete another run's fixtures (e.g. CI and a developer at once). A
 *    session-level advisory lock is held for the entire run; a second run waits for it.
 *    Session locks need a persistent connection, so this uses Neon's DIRECT endpoint (the
 *    `-pooler` endpoint runs in transaction mode and can't hold session state).
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import pg from 'pg'

import { assertTestDatabaseMarker } from './helpers/assert-test-database'
import { resolveTestEnvFile } from './helpers/load-test-env'

const RUN_LOCK = { namespace: 0x4f534554, key: 1 } // "OSET": one test run at a time

const directUrl = (url: string): string => {
  const parsed = new URL(url)
  parsed.hostname = parsed.hostname.replace(/^([^.]+)-pooler\./, '$1.')
  return parsed.toString()
}

export default async function setup(): Promise<() => Promise<void>> {
  const envTestPath = resolveTestEnvFile()
  const env = dotenv.parse(fs.readFileSync(envTestPath))
  process.env.TEST_ENV_FILE = envTestPath
  const url = env.DATABASE_URL
  await assertTestDatabaseMarker(url)
  if (!url) throw new Error(`${path.basename(envTestPath)} has no DATABASE_URL.`)

  const client = new pg.Client({ connectionString: directUrl(url) })
  await client.connect()
  const lockArgs = [RUN_LOCK.namespace, RUN_LOCK.key]
  const { rows } = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock($1::int, $2::int) AS locked',
    lockArgs,
  )
  if (!rows[0]?.locked) {
    console.log('Another test run is using the test database; waiting for it to finish…')
    await client.query('SELECT pg_advisory_lock($1::int, $2::int)', lockArgs)
  }

  return async () => {
    await client.query('SELECT pg_advisory_unlock($1::int, $2::int)', lockArgs)
    await client.end()
  }
}

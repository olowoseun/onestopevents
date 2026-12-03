import fs from 'node:fs'
import dotenv from 'dotenv'
import { describe, expect, it } from 'vitest'

import {
  assertMarker,
  assertTestDatabase,
  assertTestDatabaseMarker,
  databaseIdentity,
  TEST_DATABASE_MARKER,
} from '../helpers/assert-test-database'

const devUrl = fs.existsSync('.env')
  ? dotenv.parse(fs.readFileSync('.env')).DATABASE_URL
  : undefined

/** The dev URL with Neon's pooled/direct hostname flipped: same database, different host. */
const otherHostname = (url: string): string => {
  const parsed = new URL(url)
  parsed.hostname = parsed.hostname.includes('-pooler.')
    ? parsed.hostname.replace('-pooler.', '.')
    : parsed.hostname.replace(/^([^.]+)\./, '$1-pooler.')
  return parsed.toString()
}

describe('test database isolation', () => {
  it('runs against .env.test (or .env.test.local), and the database carries the test marker', async () => {
    expect(process.env.TEST_ENV_FILE).toMatch(/\.env\.test(\.local)?$/)
    expect(() => assertTestDatabase()).not.toThrow()
    await expect(assertTestDatabaseMarker()).resolves.toBeUndefined()
  })

  it.skipIf(!devUrl)('refuses the dev/production DATABASE_URL from .env', () => {
    expect(() => assertTestDatabase(devUrl)).toThrow(/same database as \.env/)
  })

  it.skipIf(!devUrl)('refuses the same database under its other (pooled/direct) hostname', () => {
    const sibling = otherHostname(devUrl ?? '')
    expect(databaseIdentity(sibling)).toBe(databaseIdentity(devUrl ?? ''))
    expect(() => assertTestDatabase(sibling)).toThrow(/same database as \.env/)
  })

  it('refuses any database without the exact marker comment', () => {
    // Positive check: the dev database has no comment (null); anything else is refused too.
    for (const marker of [null, undefined, '', 'onestopevents', 'some other database']) {
      expect(() => assertMarker(marker, 'db')).toThrow(/not marked as the test database/)
    }
    expect(() => assertMarker(TEST_DATABASE_MARKER, 'db')).not.toThrow()
  })
})

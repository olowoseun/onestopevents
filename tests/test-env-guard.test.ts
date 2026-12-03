/**
 * Test env file selection (`.env.test.local` over `.env.test`, for offline work against a local
 * Postgres) and the synchronous test-database guard. Pure filesystem tests in a temp
 * directory: no database connection.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  assertTestDatabase,
  databaseIdentity,
  otherDatabaseUrls,
} from './helpers/assert-test-database'
import { loadTestEnv, resolveTestEnvFile } from './helpers/load-test-env'

const LOCAL_DEV = 'postgresql://localhost:5432/onestopevents_dev'
const LOCAL_TEST = 'postgresql://localhost:5432/onestopevents_test'
const REMOTE_TEST = 'postgresql://u:p@ep-test-123-pooler.db.example.com/app_test'
const REMOTE_DEV = 'postgresql://u:p@ep-dev-456-pooler.db.example.com/app_dev'

let dir: string
let savedEnv: NodeJS.ProcessEnv

const writeEnv = (file: string, url: string): void =>
  fs.writeFileSync(path.join(dir, file), `DATABASE_URL=${url}\nPAYLOAD_SECRET=s\n`)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ose-test-env-'))
  savedEnv = { ...process.env }
})

afterEach(() => {
  process.env = savedEnv
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('resolveTestEnvFile / loadTestEnv', () => {
  it('prefers .env.test.local over .env.test', () => {
    writeEnv('.env.test', REMOTE_TEST)
    writeEnv('.env.test.local', LOCAL_TEST)

    expect(resolveTestEnvFile(dir)).toBe(path.join(dir, '.env.test.local'))

    const loaded = loadTestEnv(dir)
    expect(loaded.DATABASE_URL).toBe(LOCAL_TEST)
    expect(process.env.DATABASE_URL).toBe(LOCAL_TEST)
    expect(process.env.TEST_ENV_FILE).toBe(path.join(dir, '.env.test.local'))
  })

  it('falls back to .env.test when there is no .env.test.local', () => {
    writeEnv('.env.test', REMOTE_TEST)

    const loaded = loadTestEnv(dir)
    expect(loaded.DATABASE_URL).toBe(REMOTE_TEST)
    expect(process.env.TEST_ENV_FILE).toBe(path.join(dir, '.env.test'))
  })

  it('overrides a DATABASE_URL inherited from the shell', () => {
    process.env.DATABASE_URL = LOCAL_DEV
    writeEnv('.env.test.local', LOCAL_TEST)

    loadTestEnv(dir)
    expect(process.env.DATABASE_URL).toBe(LOCAL_TEST)
  })

  it('throws a clear error when neither file exists', () => {
    expect(() => resolveTestEnvFile(dir)).toThrow(/Missing \.env\.test/)
    expect(() => loadTestEnv(dir)).toThrow(/offline:setup/)
  })
})

describe('otherDatabaseUrls', () => {
  it('excludes only the loaded test env file and *.example templates', () => {
    writeEnv('.env', REMOTE_DEV)
    writeEnv('.env.local', LOCAL_DEV)
    writeEnv('.env.test', REMOTE_TEST)
    writeEnv('.env.test.local', LOCAL_TEST)
    writeEnv('.env.local.example', LOCAL_DEV)

    const others = otherDatabaseUrls(dir, path.join(dir, '.env.test.local'))
      .map((o) => o.file)
      .sort()
    expect(others).toEqual(['.env', '.env.local', '.env.test'])
  })
})

describe('databaseIdentity', () => {
  it('distinguishes local databases by name', () => {
    expect(databaseIdentity(LOCAL_DEV)).toBe('localhost/onestopevents_dev')
    expect(databaseIdentity(LOCAL_TEST)).not.toBe(databaseIdentity(LOCAL_DEV))
  })

  it('treats pooled (-pooler) and direct hostnames as the same database', () => {
    const direct = REMOTE_TEST.replace('-pooler', '')
    expect(databaseIdentity(direct)).toBe(databaseIdentity(REMOTE_TEST))
  })
})

describe('assertTestDatabase', () => {
  beforeEach(() => {
    Object.assign(process.env, { NODE_ENV: 'test' })
    process.env.TEST_ENV_FILE = path.join(dir, '.env.test.local')
  })

  it('accepts a local test database distinct from every other env file', () => {
    writeEnv('.env', REMOTE_DEV)
    writeEnv('.env.local', LOCAL_DEV)
    writeEnv('.env.test', REMOTE_TEST)
    writeEnv('.env.test.local', LOCAL_TEST)

    expect(() => assertTestDatabase(LOCAL_TEST, dir)).not.toThrow()
  })

  it('refuses when .env.test.local points at the same database as .env.local', () => {
    writeEnv('.env.local', LOCAL_DEV)
    writeEnv('.env.test.local', LOCAL_DEV)

    expect(() => assertTestDatabase(LOCAL_DEV, dir)).toThrow(/same database as \.env\.local/)
  })

  it('refuses when no test env file was loaded', () => {
    delete process.env.TEST_ENV_FILE
    expect(() => assertTestDatabase(LOCAL_TEST, dir)).toThrow(/test env file was not loaded/)
  })

  it('refuses in production', () => {
    writeEnv('.env.test.local', LOCAL_TEST)
    Object.assign(process.env, { NODE_ENV: 'production' })
    expect(() => assertTestDatabase(LOCAL_TEST, dir)).toThrow(/NODE_ENV is production/)
  })

  it('refuses when DATABASE_URL is missing', () => {
    delete process.env.DATABASE_URL // `undefined` falls back to process.env.DATABASE_URL
    expect(() => assertTestDatabase(undefined, dir)).toThrow(/DATABASE_URL is not set/)
  })
})

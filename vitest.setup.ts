// Any setup scripts you might need go here

// Tests run against the dedicated test database in `.env.test`, never the dev/production one
// in `.env` (test helpers wipe data). `override: true` so nothing inherited from the shell or
// `.env` can win. Fail fast instead of silently falling back to `.env`.
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

const envTestPath = path.resolve(process.cwd(), '.env.test')
if (!fs.existsSync(envTestPath)) {
  throw new Error(
    'Missing .env.test: copy .env.test.example and point DATABASE_URL at the TEST database.',
  )
}
dotenv.config({ path: envTestPath, override: true })
process.env.TEST_ENV_FILE = envTestPath

/**
 * Runs before Playwright's dev server starts (see playwright.config.ts): refuses to boot the
 * app (which schema-pushes on connect) unless DATABASE_URL is the marked test database.
 */
import { assertTestDatabaseMarker } from '../helpers/assert-test-database'

assertTestDatabaseMarker()
  .then(() => console.log('E2E: DATABASE_URL is the marked test database.'))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })

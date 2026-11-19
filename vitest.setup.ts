// Tests run against the dedicated test database in `.env.test`, never the dev/production one
// in `.env` (test helpers wipe data). See tests/helpers/load-test-env.ts.
import { loadTestEnv } from './tests/helpers/load-test-env'

loadTestEnv()

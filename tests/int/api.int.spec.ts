import type { Payload } from 'payload'
import { beforeAll, describe, expect, it } from 'vitest'

import { getTestPayload } from '../helpers/payload-test-env'

let payload: Payload

describe('API', () => {
  beforeAll(async () => {
    // Guarded: only connects after proving DATABASE_URL is the marked test database.
    payload = await getTestPayload()
  })

  it('fetches users', async () => {
    const users = await payload.find({
      collection: 'users',
    })
    expect(users).toBeDefined()
  })
})

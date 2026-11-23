/**
 * Admin user for the E2E specs, created in the TEST database only (`getTestPayload()` checks
 * `.env.test` and the database marker first). Unique email per worker and a random password
 * per run; the email uses TEST_EMAIL_DOMAIN, so `resetTestDatabase()` also removes it.
 */
import { randomUUID } from 'node:crypto'

import { getTestPayload, getTestRoleId, TEST_EMAIL_DOMAIN } from './payload-test-env'

export const testUser = {
  email: `e2e-admin-${randomUUID().slice(0, 8)}${TEST_EMAIL_DOMAIN}`,
  password: randomUUID(),
  fullName: 'E2E Admin',
}

export async function seedTestUser(): Promise<void> {
  const payload = await getTestPayload()
  await cleanupTestUser()
  await payload.create({
    collection: 'users',
    data: { ...testUser, role: await getTestRoleId('super_admin') },
    overrideAccess: true,
  })
}

export async function cleanupTestUser(): Promise<void> {
  const payload = await getTestPayload()
  await payload.delete({
    collection: 'users',
    where: { email: { equals: testUser.email } },
    overrideAccess: true,
  })
}

/**
 * Shared Payload test environment for integration tests.
 *
 * - `getTestPayload()` initializes Payload once per test file, only after proving DATABASE_URL
 *   is the marked test database (see `assert-test-database.ts`).
 * - `resetTestDatabase()` deletes test data in dependency order so suites are deterministic,
 *   and restores the built-in roles' default permissions.
 * - `createTest*` factories build fixtures with `overrideAccess: true`.
 * - `restRequest()` calls the real REST API (auth, access control and hooks end to end).
 * - `testDay()` gives stable, always-future dates for the scenarios in the specs.
 */
import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { REST_DELETE, REST_PATCH, REST_POST } from '@payloadcms/next/routes'
import { APIError, getPayload, type CollectionSlug, type Payload } from 'payload'

import { getDb } from '@/lib/db'
import { addDays, toDay, toDayNoonISO } from '@/lib/dates'
import {
  buildPermissionMatrix,
  isSystemRoleSlug,
  type PartialPermissionMatrix,
  type SystemRoleSlug,
} from '@/access/permissions'
import type { Booking, Bundle, Category, Customer, Item, Role, User } from '@/payload-types'
import { computeBlockedDates } from '@/services/bookings'
import { ensureSystemRoles } from '@/services/roles'
import {
  assertMarker,
  assertTestDatabase,
  assertTestDatabaseMarker,
  MARKER_SQL,
} from './assert-test-database'

let payloadPromise: Promise<Payload> | undefined

/** Payload instance for the test database (initialized once per test file). */
export function getTestPayload(): Promise<Payload> {
  assertTestDatabase()
  // Prove the database is the marked test database BEFORE connecting: connecting runs the
  // dev schema push against DATABASE_URL.
  payloadPromise ??= assertTestDatabaseMarker()
    .then(() => getPayload({ config }))
    .then(async (payload) => {
      await ensureAnchorUser(payload)
      return payload
    })
  return payloadPromise
}

/**
 * Permanent non-test account (outside `TEST_EMAIL_DOMAIN`, so resets never delete it). The
 * Users bootstrap hook makes the FIRST account in an empty `users` table a Super Admin; without
 * this anchor, a fresh test database (e.g. a new local Postgres) would silently promote the
 * first test user, whatever role the test asked for.
 */
export const ANCHOR_USER_EMAIL = 'anchor@onestopevents-test-anchor.invalid'

async function ensureAnchorUser(payload: Payload): Promise<void> {
  const { totalDocs } = await payload.count({
    collection: 'users',
    where: { email: { equals: ANCHOR_USER_EMAIL } },
    overrideAccess: true,
  })
  if (totalDocs > 0) return
  const roleId = (await ensureSystemRoles(payload)).get('super_admin')
  if (roleId === undefined) throw new Error('ensureAnchorUser: super_admin role missing.')
  await payload.create({
    collection: 'users',
    data: {
      email: ANCHOR_USER_EMAIL,
      // Never used to sign in: a random throwaway password.
      password: crypto.randomUUID(),
      fullName: 'Test anchor (do not delete)',
      role: roleId,
    },
    overrideAccess: true,
  })
}

/* ───────────────────────────── dates ───────────────────────────── */

/**
 * Year for the December scenarios in the specs: 2026 while that's still comfortably in the
 * future, otherwise the next year whose December is, so tests never age into the past.
 */
export const TEST_YEAR = (() => {
  const soon = addDays(toDay(new Date()), 7)
  let year = 2026
  while (`${year}-12-01` < soon) year++
  return year
})()

/** `testDay('12-20')` → `YYYY-12-20` in `TEST_YEAR`. */
export const testDay = (monthDay: string): string => `${TEST_YEAR}-${monthDay}`

/* ───────────────────────────── reset ───────────────────────────── */

/** Email domain for users created by tests; only these users are deleted on reset. */
export const TEST_EMAIL_DOMAIN = '@onestopevents-test.invalid'
export const TEST_PASSWORD = 'test-password-123'

/** Collections wiped on reset, children before parents (bookings → … → customers). */
const RESET_ORDER = [
  'bookings',
  'item-maintenance',
  'bundles',
  'items',
  'categories',
  'customers',
] as const satisfies readonly CollectionSlug[]

async function deleteEach(
  payload: Payload,
  collection: CollectionSlug,
  where: Parameters<Payload['find']>[0]['where'],
): Promise<void> {
  const { docs } = await payload.find({
    collection,
    where,
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  // One document per call: Payload's bulk delete runs documents in parallel on one
  // transaction connection, which pg deprecates.
  for (const doc of docs) {
    await payload.delete({ collection, id: doc.id, overrideAccess: true })
  }
}

/**
 * Deletes all test data in dependency order. Before deleting, re-checks the marker through
 * Payload's OWN connection, so it can never wipe a database other than the marked test one,
 * whatever DATABASE_URL says now.
 */
export async function resetTestDatabase(): Promise<void> {
  assertTestDatabase()
  const payload = await getTestPayload()
  const db = await getDb(payload)
  const { rows } = await db.execute(sql.raw(MARKER_SQL))
  assertMarker(rows[0]?.marker, "Payload's database connection")

  for (const collection of RESET_ORDER) {
    await deleteEach(payload, collection, { id: { greater_than: 0 } })
  }
  await deleteEach(payload, 'users', { email: { like: TEST_EMAIL_DOMAIN } })

  // Custom roles left behind by tests (still-assigned ones can't be deleted; keep those).
  const { docs: customRoles } = await payload.find({
    collection: 'roles',
    where: { isSystemRole: { not_equals: true } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  for (const role of customRoles) {
    const { totalDocs } = await payload.count({ collection: 'users', where: { role: { equals: role.id } } })
    if (totalDocs === 0) await payload.delete({ collection: 'roles', id: role.id, overrideAccess: true })
  }
  // Built-in roles back to their default matrices, in case a test changed them.
  systemRoles = ensureSystemRoles(payload, { resetPermissions: true })
  await systemRoles
}

/* ───────────────────────────── factories ───────────────────────────── */

let sequence = 0
/** Unique suffix so factories never collide on unique fields (sku, email, slug). */
const uid = (): string => `${Date.now().toString(36)}${(sequence++).toString(36)}`

/** A user shaped for the Local API `user` option (needs `collection`). */
export type TestUser = User & { collection: 'users' }

/** System role IDs by slug; created once per test file (and re-synced on every reset). */
let systemRoles: Promise<Map<string, Role['id']>> | undefined

/**
 * Finds or creates the `Roles` document for `roleSlug` and returns its ID.
 * - System slugs use the built-in role (its default matrix; it can't be customised here).
 * - Other slugs get a custom role whose matrix is `customPermissions` (everything else off),
 *   updated to match if the role already exists.
 */
export async function getTestRoleId(
  roleSlug: string,
  customPermissions?: PartialPermissionMatrix,
): Promise<Role['id']> {
  const payload = await getTestPayload()
  if (isSystemRoleSlug(roleSlug)) {
    if (customPermissions) {
      throw new Error(`createTestUser: "${roleSlug}" is a system role; use a custom slug instead.`)
    }
    systemRoles ??= ensureSystemRoles(payload)
    const id = (await systemRoles).get(roleSlug)
    if (id === undefined) throw new Error(`createTestUser: system role "${roleSlug}" missing.`)
    return id
  }

  const permissions = buildPermissionMatrix(customPermissions)
  const { docs } = await payload.find({
    collection: 'roles',
    where: { slug: { equals: roleSlug } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const existing = docs[0]
  if (existing) {
    if (customPermissions) {
      await payload.update({
        collection: 'roles',
        id: existing.id,
        data: { permissions },
        overrideAccess: true,
      })
    }
    return existing.id
  }
  const created = await payload.create({
    collection: 'roles',
    data: { name: `Test ${roleSlug} ${uid()}`, slug: roleSlug, permissions },
    overrideAccess: true,
  })
  return created.id
}

/**
 * Creates a staff user with the given role (see `getTestRoleId`). The returned user has its
 * role populated, like `req.user` on a real request.
 */
export async function createTestUser(
  roleSlug: SystemRoleSlug | (string & {}),
  customPermissions?: PartialPermissionMatrix,
): Promise<TestUser> {
  const payload = await getTestPayload()
  const role = await getTestRoleId(roleSlug, customPermissions)
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `${roleSlug}-${uid()}${TEST_EMAIL_DOMAIN}`,
      password: TEST_PASSWORD,
      fullName: `Test ${roleSlug}`,
      role,
    },
    depth: 1,
    overrideAccess: true,
  })
  return { ...user, collection: 'users' }
}

/**
 * Re-reads a user as a new request would (role populated with its CURRENT permissions).
 * Use after editing a role's matrix: a `TestUser` object holds the role as it was loaded.
 */
export async function refreshTestUser(user: TestUser): Promise<TestUser> {
  const payload = await getTestPayload()
  const fresh = await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })
  return { ...fresh, collection: 'users' }
}

/** The role slug of a user whose `role` may be populated or just an ID. */
export async function roleSlugOf(user: Pick<User, 'role'>): Promise<string> {
  if (typeof user.role === 'object') return user.role.slug
  const payload = await getTestPayload()
  return (await payload.findByID({ collection: 'roles', id: user.role, depth: 0, overrideAccess: true })).slug
}

export async function createTestCategory(name = `Category ${uid()}`): Promise<Category> {
  const payload = await getTestPayload()
  return payload.create({
    collection: 'categories',
    data: { name, slug: `test-${uid()}` },
    overrideAccess: true,
  })
}

export async function createTestItem(
  overrides: Partial<Omit<Item, 'id' | 'createdAt' | 'updatedAt'>> = {},
): Promise<Item> {
  const payload = await getTestPayload()
  const category = overrides.category ?? (await createTestCategory()).id
  return payload.create({
    collection: 'items',
    data: {
      sku: `TST-${uid()}`,
      name: `Test Item ${uid()}`,
      totalOwned: 20,
      dailyRate: 5,
      replacementCost: 50,
      ...overrides,
      category,
    },
    overrideAccess: true,
  })
}

export async function createTestBundle(
  bundleItems: { item: Item['id']; quantityPerBundle: number }[],
  overrides: Partial<Omit<Bundle, 'id' | 'createdAt' | 'updatedAt' | 'bundleItems'>> = {},
): Promise<Bundle> {
  const payload = await getTestPayload()
  return payload.create({
    collection: 'bundles',
    data: {
      sku: `BND-${uid()}`,
      name: `Test Bundle ${uid()}`,
      bundleDailyRate: 100,
      isActive: true,
      ...overrides,
      bundleItems,
    },
    overrideAccess: true,
  })
}

export async function createTestCustomer(): Promise<Customer> {
  const payload = await getTestPayload()
  const id = uid()
  return payload.create({
    collection: 'customers',
    data: { fullName: `Customer ${id}`, email: `customer-${id}${TEST_EMAIL_DOMAIN}`, phone: '000' },
    overrideAccess: true,
  })
}

export type TestLine =
  | { lineType: 'item'; item: Item['id']; quantity: number }
  | { lineType: 'bundle'; bundle: Bundle['id']; quantity: number }

/**
 * Creates a booking via the Local API. The Local API's create type requires blocked dates,
 * so this helper supplies the defaults itself; buffer DEFAULTING by the Bookings hook is
 * tested separately through REST (`restRequest`), where clients omit them.
 */
export async function createTestBooking(input: {
  customer: Customer['id']
  eventStartDate: string
  eventEndDate: string
  lines: TestLine[]
  status?: Booking['status']
  securityDeposit?: number
}): Promise<Booking> {
  const payload = await getTestPayload()
  const eventStartDate = toDayNoonISO(input.eventStartDate)
  const eventEndDate = toDayNoonISO(input.eventEndDate)
  const blocked = computeBlockedDates({ eventStartDate, eventEndDate })
  if (!blocked) throw new Error('createTestBooking: invalid event dates')
  return payload.create({
    collection: 'bookings',
    data: {
      customer: input.customer,
      status: input.status ?? 'quote',
      eventStartDate,
      eventEndDate,
      ...blocked,
      securityDeposit: input.securityDeposit ?? 0,
      lineItems: input.lines,
    },
    overrideAccess: true,
    depth: 0,
  })
}

/* ───────────────────────────── REST ───────────────────────────── */

const restHandlers = {
  POST: REST_POST(config),
  PATCH: REST_PATCH(config),
  DELETE: REST_DELETE(config),
} as const

/**
 * Calls the real REST API as `user` (logged in for a JWT), e.g.
 * `restRequest(user, 'POST', ['bookings'], body)`. Returns the status and parsed JSON.
 */
export async function restRequest(
  user: TestUser,
  method: keyof typeof restHandlers,
  slug: string[],
  body?: Record<string, unknown>,
): Promise<{ status: number; json: unknown }> {
  const payload = await getTestPayload()
  const { token } = await payload.login({
    collection: 'users',
    data: { email: user.email, password: TEST_PASSWORD },
  })
  const request = new Request(`http://localhost/api/${slug.join('/')}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `JWT ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const response = await restHandlers[method](request, { params: Promise.resolve({ slug }) })
  return { status: response.status, json: await response.json() }
}

/** The `doc.id` of a REST create/update response, or throws with the response body. */
export const restDocId = ({ status, json }: { status: number; json: unknown }): number => {
  if (typeof json === 'object' && json !== null && 'doc' in json) {
    const { doc } = json
    if (typeof doc === 'object' && doc !== null && 'id' in doc && typeof doc.id === 'number') {
      return doc.id
    }
  }
  throw new Error(`REST call failed (${status}): ${JSON.stringify(json)}`)
}

/* ───────────────────────────── assertions ───────────────────────────── */

/** Awaits a promise that must reject and returns its error as a Payload APIError. */
export async function expectApiError(promise: Promise<unknown>): Promise<APIError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof APIError) return error
    throw new Error(`Expected a Payload APIError, got: ${String(error)}`)
  }
  throw new Error('Expected the operation to be rejected, but it succeeded.')
}

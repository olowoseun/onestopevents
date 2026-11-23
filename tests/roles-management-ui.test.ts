/**
 * Dynamic Roles & Permissions: database-backed RBAC managed from `/admin`.
 *
 * Permission checks pass a real `user` with `overrideAccess: false` (or go through REST), so
 * access control and hooks run exactly as for admin requests. After a role's matrix changes,
 * users are re-read (`refreshTestUser`) or go through REST, as a new request would.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { buildPermissionMatrix, SYSTEM_ROLES } from '@/access/permissions'
import { hasPermission } from '@/access/roles'
import { toDayNoonISO } from '@/lib/dates'
import type { Item, Role } from '@/payload-types'
import { getRentalDashboardData } from '@/services/analytics'
import { computeBlockedDates } from '@/services/bookings'
import { buildPermissionsOverview } from '@/services/roles'
import {
  createTestBooking,
  createTestCustomer,
  createTestItem,
  createTestUser,
  expectApiError,
  getTestPayload,
  getTestRoleId,
  refreshTestUser,
  resetTestDatabase,
  restDocId,
  restRequest,
  roleSlugOf,
  testDay,
  TEST_EMAIL_DOMAIN,
  TEST_PASSWORD,
  type TestUser,
} from './helpers/payload-test-env'

let payload: Payload
let superAdmin: TestUser
let warehouse: TestUser
let sales: TestUser

beforeAll(async () => {
  payload = await getTestPayload()
  await resetTestDatabase()
  ;[superAdmin, warehouse, sales] = await Promise.all([
    createTestUser('super_admin'),
    createTestUser('warehouse_manager'),
    createTestUser('sales_agent'),
  ])
})

afterAll(async () => {
  await resetTestDatabase()
})

const as = (user: TestUser | undefined) => ({ user, overrideAccess: false }) as const

let seq = 0
const unique = (label: string) => `${label} ${Date.now().toString(36)}${(seq++).toString(36)}`

/** Creates a custom role as Super Admin through the Local API with access control on. */
const createRoleAsAdmin = (name: string, permissions = buildPermissionMatrix()) =>
  payload.create({
    collection: 'roles',
    // Blank slug: derived from the name by the beforeValidate hook.
    data: { name, slug: '', permissions },
    ...as(superAdmin),
  })

/** Creates a staff user as Super Admin, assigned to `role`, and loads it like `req.user`. */
async function createUserWithRole(role: Role): Promise<TestUser> {
  const user = await payload.create({
    collection: 'users',
    data: {
      email: `${role.slug}-${unique('u').replace(' ', '-')}${TEST_EMAIL_DOMAIN}`,
      password: TEST_PASSWORD,
      fullName: `Test ${role.name}`,
      role: role.id,
    },
    ...as(superAdmin),
  })
  return refreshTestUser({ ...user, collection: 'users' })
}

const quoteData = async (item: Item) => {
  const customer = await createTestCustomer()
  const eventStartDate = toDayNoonISO(testDay('12-10'))
  const eventEndDate = toDayNoonISO(testDay('12-11'))
  const blocked = computeBlockedDates({ eventStartDate, eventEndDate })
  if (!blocked) throw new Error('invalid dates')
  return {
    customer: customer.id,
    eventStartDate,
    eventEndDate,
    ...blocked,
    lineItems: [{ lineType: 'item' as const, item: item.id, quantity: 2 }],
  }
}

/* ───────────────────────────── custom roles ───────────────────────────── */

describe('Custom role: Junior Coordinator', () => {
  let coordinatorRole: Role
  let coordinator: TestUser
  let item: Item

  beforeAll(async () => {
    coordinatorRole = await createRoleAsAdmin(
      unique('Junior Coordinator'),
      buildPermissionMatrix({
        items: { canRead: true },
        customers: { canRead: true },
        bookings: {
          canRead: true,
          canCreate: true,
          canEditQuoteDetails: true,
          canConfirmBooking: false,
        },
      }),
    )
    coordinator = await createUserWithRole(coordinatorRole)
    item = await createTestItem({ totalOwned: 10 })
  })

  it('Super Admin creates the role (slug derived from the name) and assigns it to a user', async () => {
    expect(coordinatorRole.slug).toMatch(/^junior_coordinator_[a-z0-9]+$/)
    expect(coordinatorRole.isSystemRole).toBe(false)
    expect(coordinatorRole.permissions?.bookings).toMatchObject({
      canCreate: true,
      canConfirmBooking: false,
    })
    expect(await roleSlugOf(coordinator)).toBe(coordinatorRole.slug)
  })

  it('can create a quote booking', async () => {
    const booking = await payload.create({
      collection: 'bookings',
      data: { ...(await quoteData(item)), status: 'quote' },
      ...as(coordinator),
    })
    expect(booking.status).toBe('quote')
    expect(booking.lineItems[0]?.unitPriceSnapshot).toBe(item.dailyRate)
  })

  it('is blocked from confirming a quote (403) and the booking stays a quote', async () => {
    const booking = await payload.create({
      collection: 'bookings',
      data: { ...(await quoteData(item)), status: 'quote' },
      ...as(coordinator),
    })
    const error = await expectApiError(
      payload.update({
        collection: 'bookings',
        id: booking.id,
        data: { status: 'confirmed' },
        ...as(coordinator),
      }),
    )
    expect(error.status).toBe(403)
    expect((await payload.findByID({ collection: 'bookings', id: booking.id })).status).toBe('quote')
  })

  it('cannot create a booking that is already confirmed (403)', async () => {
    const error = await expectApiError(
      payload.create({
        collection: 'bookings',
        data: { ...(await quoteData(item)), status: 'confirmed' },
        ...as(coordinator),
      }),
    )
    expect(error.status).toBe(403)
  })

  it('can confirm once canConfirmBooking is granted, with no code change', async () => {
    const booking = await createTestBooking({
      customer: (await createTestCustomer()).id,
      eventStartDate: testDay('12-14'),
      eventEndDate: testDay('12-14'),
      lines: [{ lineType: 'item', item: item.id, quantity: 1 }],
    })
    await payload.update({
      collection: 'roles',
      id: coordinatorRole.id,
      data: { permissions: { bookings: { canConfirmBooking: true } } },
      ...as(superAdmin),
    })
    const confirmed = await payload.update({
      collection: 'bookings',
      id: booking.id,
      data: { status: 'confirmed' },
      ...as(await refreshTestUser(coordinator)),
    })
    expect(confirmed.status).toBe('confirmed')
  })

  it('still cannot dispatch (no canManageDispatch)', async () => {
    const booking = await createTestBooking({
      customer: (await createTestCustomer()).id,
      eventStartDate: testDay('12-16'),
      eventEndDate: testDay('12-16'),
      lines: [{ lineType: 'item', item: item.id, quantity: 1 }],
      status: 'confirmed',
    })
    const error = await expectApiError(
      payload.update({
        collection: 'bookings',
        id: booking.id,
        data: { status: 'dispatched' },
        ...as(await refreshTestUser(coordinator)),
      }),
    )
    expect(error.status).toBe(403)
  })
})

describe('Toggling items.canUpdatePricing', () => {
  let stockRole: Role
  let clerk: TestUser
  let item: Item

  beforeAll(async () => {
    stockRole = await createRoleAsAdmin(
      unique('Stock Clerk'),
      buildPermissionMatrix({ items: { canRead: true, canUpdateStock: true } }),
    )
    clerk = await createUserWithRole(stockRole)
  })

  beforeEach(async () => {
    item = await createTestItem({ dailyRate: 10, totalOwned: 5 })
  })

  const setPricing = (value: boolean) =>
    payload.update({
      collection: 'roles',
      id: stockRole.id,
      data: { permissions: { items: { canUpdatePricing: value } } },
      ...as(superAdmin),
    })

  const storedRate = async () =>
    (await payload.findByID({ collection: 'items', id: item.id })).dailyRate

  it('without it, dailyRate edits are silently dropped (stock edits still apply)', async () => {
    await setPricing(false)
    await payload.update({
      collection: 'items',
      id: item.id,
      data: { dailyRate: 99, totalOwned: 7 },
      ...as(await refreshTestUser(clerk)),
    })
    const stored = await payload.findByID({ collection: 'items', id: item.id })
    expect(stored.dailyRate).toBe(10)
    expect(stored.totalOwned).toBe(7)
  })

  it('granting it lets the same user edit dailyRate (Local API and REST)', async () => {
    await setPricing(true)
    await payload.update({
      collection: 'items',
      id: item.id,
      data: { dailyRate: 12 },
      ...as(await refreshTestUser(clerk)),
    })
    expect(await storedRate()).toBe(12)

    // A real request: fresh login, `req.user.role` loaded by the auth strategy.
    const response = await restRequest(clerk, 'PATCH', ['items', String(item.id)], {
      dailyRate: 15,
    })
    expect(restDocId(response)).toBe(item.id)
    expect(await storedRate()).toBe(15)
  })

  it('revoking it takes effect on the next request', async () => {
    await setPricing(false)
    await restRequest(clerk, 'PATCH', ['items', String(item.id)], { dailyRate: 50 })
    expect(await storedRate()).toBe(10)
  })
})

/* ───────────────────────────── safety guards ───────────────────────────── */

describe('Roles: safety guards', () => {
  it('blocks deleting a system role, even for Super Admin', async () => {
    for (const { slug } of SYSTEM_ROLES) {
      const id = await getTestRoleId(slug)
      const error = await expectApiError(
        payload.delete({ collection: 'roles', id, ...as(superAdmin) }),
      )
      expect(error.status).toBe(403)
      expect(error.message).toMatch(/system role/)
    }
    const { totalDocs } = await payload.count({
      collection: 'roles',
      where: { isSystemRole: { equals: true } },
    })
    expect(totalDocs).toBe(SYSTEM_ROLES.length)
  })

  it('blocks deleting a custom role that is assigned to users (409)', async () => {
    const role = await createRoleAsAdmin(unique('Assigned Role'))
    await createUserWithRole(role)
    const error = await expectApiError(
      payload.delete({ collection: 'roles', id: role.id, ...as(superAdmin) }),
    )
    expect(error.status).toBe(409)
    expect(error.message).toMatch(/assigned to 1 user/)
  })

  it('allows deleting an unassigned custom role', async () => {
    const role = await createRoleAsAdmin(unique('Disposable Role'))
    await payload.delete({ collection: 'roles', id: role.id, ...as(superAdmin) })
    const { totalDocs } = await payload.count({
      collection: 'roles',
      where: { id: { equals: role.id } },
    })
    expect(totalDocs).toBe(0)
  })

  it.each(['canManageRoles', 'canManageUsers'] as const)(
    'blocks unchecking adminSecurity.%s on super_admin',
    async (action) => {
      const id = await getTestRoleId('super_admin')
      const error = await expectApiError(
        payload.update({
          collection: 'roles',
          id,
          data: { permissions: { adminSecurity: { [action]: false } } },
          ...as(superAdmin),
        }),
      )
      expect(error.status).toBe(400)
      const stored = await payload.findByID({ collection: 'roles', id })
      expect(stored.permissions?.adminSecurity?.[action]).toBe(true)
    },
  )

  it('also blocks the lockout for trusted server code (overrideAccess)', async () => {
    const id = await getTestRoleId('super_admin')
    const error = await expectApiError(
      payload.update({
        collection: 'roles',
        id,
        data: { permissions: { adminSecurity: { canManageRoles: false } } },
      }),
    )
    expect(error.status).toBe(400)
  })

  it('still lets Super Admin edit other super_admin permissions', async () => {
    const id = await getTestRoleId('super_admin')
    const updated = await payload.update({
      collection: 'roles',
      id,
      data: { description: 'Updated by test' },
      ...as(superAdmin),
    })
    expect(updated.description).toBe('Updated by test')
  })

  it('keeps slugs immutable and isSystemRole server-only', async () => {
    const role = await createRoleAsAdmin(unique('Immutable Slug'))
    const updated = await payload.update({
      collection: 'roles',
      id: role.id,
      data: { slug: 'super_admin_2', isSystemRole: true },
      ...as(superAdmin),
    })
    expect(updated.slug).toBe(role.slug)
    expect(updated.isSystemRole).toBe(false)
  })

  it('rejects an invalid slug and a duplicate name', async () => {
    const bad = await expectApiError(
      payload.create({
        collection: 'roles',
        data: { name: unique('Bad'), slug: '123' },
        ...as(superAdmin),
      }),
    )
    expect(bad.status).toBe(400)
    const name = unique('Twin')
    await createRoleAsAdmin(name)
    const dup = await expectApiError(createRoleAsAdmin(name))
    expect(dup.status).toBe(400)
  })
})

/* ───────────────────────────── Roles access ───────────────────────────── */

describe('Roles: collection access', () => {
  it.each([
    ['warehouse_manager', () => warehouse],
    ['sales_agent', () => sales],
  ] as const)('%s can read roles but cannot create, update or delete them', async (_r, get) => {
    const user = get()
    const { docs } = await payload.find({ collection: 'roles', ...as(user) })
    expect(docs.length).toBeGreaterThanOrEqual(SYSTEM_ROLES.length)

    const create = await expectApiError(
      payload.create({ collection: 'roles', data: { name: unique('Nope'), slug: '' }, ...as(user) }),
    )
    expect(create.status).toBe(403)

    const target = await createRoleAsAdmin(unique('Target'))
    const update = await expectApiError(
      payload.update({
        collection: 'roles',
        id: target.id,
        data: { permissions: { adminSecurity: { canManageRoles: true } } },
        ...as(user),
      }),
    )
    expect(update.status).toBe(403)
    const remove = await expectApiError(
      payload.delete({ collection: 'roles', id: target.id, ...as(user) }),
    )
    expect(remove.status).toBe(403)
    const stored = await payload.findByID({ collection: 'roles', id: target.id })
    expect(stored.permissions?.adminSecurity?.canManageRoles).toBe(false)
  })

  it('cannot be escalated through REST by a sales agent', async () => {
    const id = await getTestRoleId('sales_agent')
    const { status } = await restRequest(sales, 'PATCH', ['roles', String(id)], {
      permissions: { items: { canUpdatePricing: true } },
    })
    expect(status).toBe(403)
  })

  it('unauthenticated users cannot read roles', async () => {
    const error = await expectApiError(payload.find({ collection: 'roles', ...as(undefined) }))
    expect(error.status).toBe(403)
  })

  it('a custom role with canManageRoles can manage roles', async () => {
    const roleAdmin = await createUserWithRole(
      await createRoleAsAdmin(
        unique('Role Admin'),
        buildPermissionMatrix({ adminSecurity: { canManageRoles: true } }),
      ),
    )
    const created = await payload.create({
      collection: 'roles',
      data: { name: unique('Made By Role Admin'), slug: '' },
      ...as(roleAdmin),
    })
    expect(created.id).toBeDefined()
  })
})

/* ───────────────────────────── users & role assignment ───────────────────────────── */

describe('Users: role assignment with canManageUsers', () => {
  let manager: TestUser

  beforeAll(async () => {
    manager = await createUserWithRole(
      await createRoleAsAdmin(
        unique('User Manager'),
        buildPermissionMatrix({ adminSecurity: { canManageUsers: true } }),
      ),
    )
  })

  it('can create a user with a non-admin role', async () => {
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `managed-${Date.now()}${TEST_EMAIL_DOMAIN}`,
        password: TEST_PASSWORD,
        fullName: 'Managed',
        role: await getTestRoleId('sales_agent'),
      },
      ...as(manager),
    })
    expect(await roleSlugOf(user)).toBe('sales_agent')
  })

  it('cannot hand out the Super Admin role (403), to others or themselves', async () => {
    const superAdminRole = await getTestRoleId('super_admin')
    const target = await createTestUser('sales_agent')
    for (const id of [target.id, manager.id]) {
      const error = await expectApiError(
        payload.update({ collection: 'users', id, data: { role: superAdminRole }, ...as(manager) }),
      )
      expect(error.status).toBe(403)
    }
    expect(await roleSlugOf(await payload.findByID({ collection: 'users', id: target.id }))).toBe(
      'sales_agent',
    )
  })

  it('cannot edit or delete a Super Admin account', async () => {
    const update = await expectApiError(
      payload.update({
        collection: 'users',
        id: superAdmin.id,
        data: { fullName: 'Hijacked' },
        ...as(manager),
      }),
    )
    expect([403, 404]).toContain(update.status)
    const remove = await expectApiError(
      payload.delete({ collection: 'users', id: superAdmin.id, ...as(manager) }),
    )
    expect([403, 404]).toContain(remove.status)
  })

  it('Super Admin can assign the Super Admin role', async () => {
    const target = await createTestUser('sales_agent')
    const updated = await payload.update({
      collection: 'users',
      id: target.id,
      data: { role: await getTestRoleId('super_admin') },
      ...as(superAdmin),
    })
    expect(await roleSlugOf(updated)).toBe('super_admin')
  })

  it('requires a role when creating users after the first one (REST, 400)', async () => {
    const { status } = await restRequest(superAdmin, 'POST', ['users'], {
      email: `norole-${Date.now()}${TEST_EMAIL_DOMAIN}`,
      password: TEST_PASSWORD,
      fullName: 'No Role',
    })
    expect(status).toBe(400)
  })
})

/* ───────────────────────────── hasPermission ───────────────────────────── */

describe('hasPermission', () => {
  it('reads a populated role without querying and falls back to fetching an ID-only role', async () => {
    const populated = await refreshTestUser(sales)
    expect(typeof populated.role).toBe('object')
    const idOnly = { ...populated, role: await getTestRoleId('sales_agent') }

    for (const user of [populated, idOnly]) {
      const req = { user, payload }
      expect(await hasPermission(req, 'customers', 'canDelete')).toBe(true)
      expect(await hasPermission(req, 'items', 'canUpdatePricing')).toBe(false)
    }
  })

  it('treats super_admin as a full bypass, whatever its matrix says', async () => {
    const id = await getTestRoleId('super_admin')
    await payload.update({
      collection: 'roles',
      id,
      data: { permissions: { items: { canDelete: false } } },
      overrideAccess: true,
    })
    const admin = await refreshTestUser(superAdmin)
    expect(await hasPermission({ user: admin, payload }, 'items', 'canDelete')).toBe(true)
  })

  it('denies everything without a user', async () => {
    expect(await hasPermission({ user: null, payload }, 'items', 'canRead')).toBe(false)
  })
})

/* ───────────────────────────── analytics ───────────────────────────── */

describe('Dashboard permissions', () => {
  it('returns nothing without analytics.canViewDashboard', async () => {
    const user = await createTestUser(`no_dash_${Date.now()}`, { items: { canRead: true } })
    expect(await getRentalDashboardData(user, { payload })).toBeNull()
  })

  it('shows revenue to a custom role with analytics.canViewRevenue', async () => {
    const user = await createTestUser(`finance_${Date.now()}`, {
      analytics: { canViewDashboard: true, canViewRevenue: true },
    })
    const data = await getRentalDashboardData(user, { payload })
    expect(data?.canViewRevenue).toBe(true)
    expect(data?.kpis.mtdRevenue).not.toBeNull()
  })
})

/* ───────────────────────────── comparison matrix ───────────────────────────── */

describe('buildPermissionsOverview', () => {
  it('builds one column per role and one row per action, with the super_admin bypass', () => {
    const roles = SYSTEM_ROLES.map((def, i) => ({
      id: i + 1,
      name: def.name,
      slug: def.slug,
      isSystemRole: true,
      permissions: { ...def.permissions, items: { ...def.permissions.items, canDelete: false } },
    }))
    const { roles: columns, sections } = buildPermissionsOverview(roles)

    expect(columns.map((c) => c.slug)).toEqual(['super_admin', 'warehouse_manager', 'sales_agent'])
    expect(sections.map((s) => s.resource)).toEqual([
      'items',
      'bundles',
      'categories',
      'maintenance',
      'customers',
      'bookings',
      'analytics',
      'adminSecurity',
    ])
    const row = (resource: string, action: string) =>
      sections.find((s) => s.resource === resource)?.rows.find((r) => r.action === action)?.granted

    // super_admin's stored `false` is shown as granted (bypass); others follow their matrix.
    expect(row('items', 'canDelete')).toEqual([true, false, false])
    expect(row('items', 'canUpdateStock')).toEqual([true, true, false])
    expect(row('bookings', 'canConfirmBooking')).toEqual([true, false, true])
    expect(row('bookings', 'canManageDispatch')).toEqual([true, true, false])
    expect(row('analytics', 'canViewRevenue')).toEqual([true, false, false])
  })

  it('handles no roles and missing matrices', () => {
    expect(buildPermissionsOverview([]).sections[0]?.rows[0]?.granted).toEqual([])
    const { sections } = buildPermissionsOverview([
      { id: 1, name: 'Empty', slug: 'empty', isSystemRole: null, permissions: undefined },
    ])
    expect(sections.every((s) => s.rows.every((r) => r.granted[0] === false))).toBe(true)
  })
})

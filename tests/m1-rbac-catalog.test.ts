/**
 * Milestone 1 — RBAC & catalog integrity.
 *
 * Every permission check passes a real `user` with `overrideAccess: false`, so collection- and
 * field-level access rules are enforced exactly as for REST/admin requests.
 *
 * Note on field-level access: Payload silently drops writes to fields the user may not update
 * (the rest of the update succeeds), so those cases assert the stored value is unchanged.
 */
import type { Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  createTestCategory,
  createTestItem,
  createTestUser,
  expectApiError,
  getTestPayload,
  getTestRoleId,
  resetTestDatabase,
  roleSlugOf,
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

describe('Items: role restrictions', () => {
  describe('super_admin', () => {
    it('can create an item, update dailyRate and totalOwned, and delete it', async () => {
      const category = await createTestCategory()
      const item = await payload.create({
        collection: 'items',
        data: {
          sku: `SA-${Date.now()}`,
          name: 'Admin Chair',
          category: category.id,
          totalOwned: 50,
          dailyRate: 5,
          replacementCost: 40,
        },
        ...as(superAdmin),
      })
      expect(item.totalOwned).toBe(50)

      const repriced = await payload.update({
        collection: 'items',
        id: item.id,
        data: { dailyRate: 7 },
        ...as(superAdmin),
      })
      expect(repriced.dailyRate).toBe(7)

      const restocked = await payload.update({
        collection: 'items',
        id: item.id,
        data: { totalOwned: 60 },
        ...as(superAdmin),
      })
      expect(restocked.totalOwned).toBe(60)

      await payload.delete({ collection: 'items', id: item.id, ...as(superAdmin) })
      const { totalDocs } = await payload.count({
        collection: 'items',
        where: { id: { equals: item.id } },
      })
      expect(totalDocs).toBe(0)
    })
  })

  describe('warehouse_manager', () => {
    it('can update totalOwned (50 → 55)', async () => {
      const item = await createTestItem({ totalOwned: 50 })
      const updated = await payload.update({
        collection: 'items',
        id: item.id,
        data: { totalOwned: 55 },
        ...as(warehouse),
      })
      expect(updated.totalOwned).toBe(55)
    })

    it('cannot update dailyRate (the write is ignored)', async () => {
      const item = await createTestItem({ dailyRate: 5 })
      await payload.update({
        collection: 'items',
        id: item.id,
        data: { dailyRate: 99 },
        ...as(warehouse),
      })
      const stored = await payload.findByID({ collection: 'items', id: item.id })
      expect(stored.dailyRate).toBe(5)
    })

    it('cannot delete items', async () => {
      const item = await createTestItem()
      const error = await expectApiError(
        payload.delete({ collection: 'items', id: item.id, ...as(warehouse) }),
      )
      expect(error.status).toBe(403)
      const stored = await payload.findByID({ collection: 'items', id: item.id })
      expect(stored.id).toBe(item.id)
    })
  })

  describe('sales_agent', () => {
    it('can read active items', async () => {
      const item = await createTestItem()
      const { docs } = await payload.find({
        collection: 'items',
        where: { id: { equals: item.id } },
        ...as(sales),
      })
      expect(docs.map((d) => d.id)).toEqual([item.id])
    })

    it('cannot update totalOwned or dailyRate', async () => {
      const item = await createTestItem({ totalOwned: 20, dailyRate: 5 })
      const stockError = await expectApiError(
        payload.update({ collection: 'items', id: item.id, data: { totalOwned: 1 }, ...as(sales) }),
      )
      const priceError = await expectApiError(
        payload.update({ collection: 'items', id: item.id, data: { dailyRate: 1 }, ...as(sales) }),
      )
      expect(stockError.status).toBe(403)
      expect(priceError.status).toBe(403)
      const stored = await payload.findByID({ collection: 'items', id: item.id })
      expect(stored).toMatchObject({ totalOwned: 20, dailyRate: 5 })
    })

    it('cannot create or delete items', async () => {
      const category = await createTestCategory()
      const createError = await expectApiError(
        payload.create({
          collection: 'items',
          data: {
            sku: `SALES-${Date.now()}`,
            name: 'Sneaky Chair',
            category: category.id,
            totalOwned: 1,
            dailyRate: 1,
            replacementCost: 1,
          },
          ...as(sales),
        }),
      )
      expect(createError.status).toBe(403)

      const item = await createTestItem()
      const deleteError = await expectApiError(
        payload.delete({ collection: 'items', id: item.id, ...as(sales) }),
      )
      expect(deleteError.status).toBe(403)
    })
  })

  describe('unauthenticated', () => {
    it('can read non-archived items but not archived ones', async () => {
      const active = await createTestItem({ isArchived: false })
      const archived = await createTestItem({ isArchived: true })
      const { docs } = await payload.find({
        collection: 'items',
        where: { id: { in: [active.id, archived.id] } },
        ...as(undefined),
      })
      expect(docs.map((d) => d.id)).toEqual([active.id])
    })
  })
})

describe('Users: role restrictions', () => {
  it.each([
    ['sales_agent', () => sales],
    ['warehouse_manager', () => warehouse],
  ] as const)('%s cannot promote their own role to super_admin', async (role, getUser) => {
    const user = getUser()
    await payload.update({
      collection: 'users',
      id: user.id,
      data: { role: await getTestRoleId('super_admin') },
      ...as(user),
    })
    const stored = await payload.findByID({ collection: 'users', id: user.id })
    expect(await roleSlugOf(stored)).toBe(role)
  })

  it.each([
    ['sales_agent', () => sales],
    ['warehouse_manager', () => warehouse],
  ] as const)('%s cannot delete users (others or themselves)', async (_role, getUser) => {
    const user = getUser()
    const victim = await createTestUser('sales_agent')
    for (const id of [victim.id, user.id]) {
      const error = await expectApiError(payload.delete({ collection: 'users', id, ...as(user) }))
      expect(error.status).toBe(403)
    }
    const { totalDocs } = await payload.count({
      collection: 'users',
      where: { id: { in: [victim.id, user.id] } },
    })
    expect(totalDocs).toBe(2)
  })
})

describe('Users: role changes (controls)', () => {
  it('super_admin CAN change another user’s role (positive control for the silent drops)', async () => {
    const target = await createTestUser('sales_agent')
    const updated = await payload.update({
      collection: 'users',
      id: target.id,
      data: { role: await getTestRoleId('warehouse_manager') },
      ...as(superAdmin),
    })
    expect(await roleSlugOf(updated)).toBe('warehouse_manager')
  })

  it('sales_agent cannot promote another user', async () => {
    const target = await createTestUser('sales_agent')
    const error = await expectApiError(
      payload.update({
        collection: 'users',
        id: target.id,
        data: { role: await getTestRoleId('super_admin') },
        ...as(sales),
      }),
    )
    expect([403, 404]).toContain(error.status)
    expect(await roleSlugOf(await payload.findByID({ collection: 'users', id: target.id }))).toBe(
      'sales_agent',
    )
  })

  it('sales_agent cannot create users, including super_admins (403)', async () => {
    const error = await expectApiError(
      payload.create({
        collection: 'users',
        data: {
          email: `sneaky-${Date.now()}@onestopevents-test.invalid`,
          password: 'test-password-123',
          fullName: 'Sneaky',
          role: await getTestRoleId('super_admin'),
        },
        ...as(sales),
      }),
    )
    expect(error.status).toBe(403)
  })
})

describe('Bundles: creation rules', () => {
  const createBundle = (bundleItems: { item: number; quantityPerBundle: number }[]) =>
    payload.create({
      collection: 'bundles',
      data: {
        sku: `B-${Date.now()}-${Math.random()}`,
        name: 'Bundle',
        bundleDailyRate: 10,
        bundleItems,
      },
      ...as(superAdmin),
    })

  it('requires at least one bundle item', async () => {
    const error = await expectApiError(createBundle([]))
    expect(error.status).toBe(400)
  })

  it.each([0, -1])('rejects quantityPerBundle = %i', async (quantityPerBundle) => {
    const item = await createTestItem()
    const error = await expectApiError(createBundle([{ item: item.id, quantityPerBundle }]))
    expect(error.status).toBe(400)
  })

  it('accepts a valid bundle', async () => {
    const item = await createTestItem()
    const bundle = await createBundle([{ item: item.id, quantityPerBundle: 2 }])
    expect(bundle.bundleItems).toHaveLength(1)
  })
})

describe('Items: internal fields are hidden from the public', () => {
  it('unauthenticated reads omit totalOwned and replacementCost but keep pricing', async () => {
    const item = await createTestItem({ totalOwned: 42, replacementCost: 80, dailyRate: 7 })
    const doc = await payload.findByID({ collection: 'items', id: item.id, ...as(undefined) })
    expect(doc.dailyRate).toBe(7)
    expect(doc).not.toHaveProperty('totalOwned')
    expect(doc).not.toHaveProperty('replacementCost')
  })

  it.each([
    ['super_admin', (): TestUser | undefined => superAdmin],
    ['warehouse_manager', (): TestUser | undefined => warehouse],
    ['sales_agent', (): TestUser | undefined => sales],
  ] as const)('%s can read them', async (_role, user) => {
    const item = await createTestItem({ totalOwned: 42, replacementCost: 80 })
    const doc = await payload.findByID({ collection: 'items', id: item.id, ...as(user()) })
    expect(doc).toMatchObject({ totalOwned: 42, replacementCost: 80 })
  })
})

describe('Media: only super_admin manages files', () => {
  const png = async () => {
    const data = await sharp({
      create: { width: 1, height: 1, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer()
    return { data, mimetype: 'image/png', name: 'rbac-test.png', size: data.length }
  }

  it('super_admin can upload, update and delete; the public can read', async () => {
    const media = await payload.create({
      collection: 'media',
      data: { alt: 'Test image' },
      file: await png(),
      ...as(superAdmin),
    })
    const read = await payload.findByID({ collection: 'media', id: media.id, ...as(undefined) })
    expect(read.alt).toBe('Test image')

    const updated = await payload.update({
      collection: 'media',
      id: media.id,
      data: { alt: 'Renamed' },
      ...as(superAdmin),
    })
    expect(updated.alt).toBe('Renamed')

    await payload.delete({ collection: 'media', id: media.id, ...as(superAdmin) })
    const { totalDocs } = await payload.count({
      collection: 'media',
      where: { id: { equals: media.id } },
    })
    expect(totalDocs).toBe(0)
  })

  it.each([
    ['warehouse_manager', (): TestUser | undefined => warehouse],
    ['sales_agent', (): TestUser | undefined => sales],
    ['unauthenticated', (): TestUser | undefined => undefined],
  ] as const)('%s cannot upload, update or delete', async (_role, user) => {
    const error = await expectApiError(
      payload.create({
        collection: 'media',
        data: { alt: 'Nope' },
        file: await png(),
        ...as(user()),
      }),
    )
    expect(error.status).toBe(403)

    const media = await payload.create({
      collection: 'media',
      data: { alt: 'Owned by admin' },
      file: await png(),
      ...as(superAdmin),
    })
    try {
      const updateError = await expectApiError(
        payload.update({ collection: 'media', id: media.id, data: { alt: 'x' }, ...as(user()) }),
      )
      expect(updateError.status).toBe(403)
      const deleteError = await expectApiError(
        payload.delete({ collection: 'media', id: media.id, ...as(user()) }),
      )
      expect(deleteError.status).toBe(403)
      const stored = await payload.findByID({ collection: 'media', id: media.id })
      expect(stored.alt).toBe('Owned by admin')
    } finally {
      await payload.delete({ collection: 'media', id: media.id, overrideAccess: true })
    }
  })
})

/**
 * Milestone 2 — maintenance holdbacks & the date-range availability engine.
 *
 * Each test builds its own items, so results only depend on the fixtures it creates.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  checkItemsAvailability,
  getAvailableBundles,
  getAvailableInventory,
} from '@/services/availability'
import { addDays } from '@/lib/dates'
import type { Item } from '@/payload-types'
import {
  createTestBundle,
  createTestItem,
  getTestPayload,
  resetTestDatabase,
  testDay,
} from './helpers/payload-test-env'

let payload: Payload

beforeAll(async () => {
  payload = await getTestPayload()
  await resetTestDatabase()
})

afterAll(async () => {
  await resetTestDatabase()
})

const availabilityOf = async (item: Item, start: string, end: string) => {
  const row = (await getAvailableInventory(start, end, { payload })).find(
    (i) => i.itemId === item.id,
  )
  if (!row) throw new Error(`Item ${item.id} missing from availability`)
  return row
}

describe('Baseline stock', () => {
  it('equals totalOwned when there are no bookings or maintenance', async () => {
    const item = await createTestItem({ totalOwned: 37 })
    const row = await availabilityOf(item, testDay('12-01'), testDay('12-31'))
    expect(row).toMatchObject({
      totalOwned: 37,
      reservedQty: 0,
      maintenanceQty: 0,
      availableQty: 37,
      isOverAllocated: false,
    })
  })
})

describe('Maintenance date-overlap math', () => {
  it('deducts only overlapping, unresolved holdbacks', async () => {
    const chairs = await createTestItem({ name: 'Chiavari Chair', totalOwned: 20 })
    const holdback = await payload.create({
      collection: 'item-maintenance',
      data: {
        item: chairs.id,
        quantity: 5,
        reason: 'repair',
        startDate: testDay('12-10'),
        endDate: testDay('12-14'),
      },
      overrideAccess: true,
    })

    // No overlap.
    expect((await availabilityOf(chairs, testDay('12-05'), testDay('12-09'))).availableQty).toBe(20)

    // Partial overlap.
    expect(await availabilityOf(chairs, testDay('12-12'), testDay('12-16'))).toMatchObject({
      availableQty: 15,
      maintenanceQty: 5,
    })

    // Both boundary days are inclusive; the day after the holdback is free.
    expect((await availabilityOf(chairs, testDay('12-10'), testDay('12-10'))).availableQty).toBe(15)
    expect((await availabilityOf(chairs, testDay('12-14'), testDay('12-14'))).availableQty).toBe(15)
    expect((await availabilityOf(chairs, testDay('12-15'), testDay('12-20'))).availableQty).toBe(20)
    expect((await availabilityOf(chairs, testDay('12-09'), testDay('12-09'))).availableQty).toBe(20)

    // Resolving restores stock immediately and stamps resolvedAt.
    const resolved = await payload.update({
      collection: 'item-maintenance',
      id: holdback.id,
      data: { isResolved: true },
      overrideAccess: true,
    })
    expect(resolved.resolvedAt).toEqual(expect.any(String))
    expect(await availabilityOf(chairs, testDay('12-12'), testDay('12-16'))).toMatchObject({
      availableQty: 20,
      maintenanceQty: 0,
    })
  })
})

describe('Bundle bottleneck', () => {
  it('limits a bundle by its scarcest component (25 chairs / 10 = 2 sets)', async () => {
    const canopy = await createTestItem({ name: 'Canopy', totalOwned: 5 })
    const chairs = await createTestItem({ name: 'Chair', totalOwned: 25 })
    const bundle = await createTestBundle([
      { item: canopy.id, quantityPerBundle: 1 },
      { item: chairs.id, quantityPerBundle: 10 },
    ])

    const result = (
      await getAvailableBundles(testDay('12-01'), testDay('12-02'), { payload })
    ).find((b) => b.bundleId === bundle.id)
    expect(result?.availableBundles).toBe(2)
    expect(result?.bottleneck?.itemId).toBe(chairs.id)

    const fits = await checkItemsAvailability(
      testDay('12-01'),
      testDay('12-02'),
      [{ bundleId: bundle.id, quantity: 2 }],
      { payload },
    )
    expect(fits.isAvailable).toBe(true)

    const tooMany = await checkItemsAvailability(
      testDay('12-01'),
      testDay('12-02'),
      [{ bundleId: bundle.id, quantity: 3 }],
      { payload },
    )
    expect(tooMany.isAvailable).toBe(false)
    expect(tooMany.shortfalls).toEqual([
      { itemId: chairs.id, name: 'Chair', requested: 30, available: 25 },
    ])
  })
})

describe('checkItemsAvailability: scoped vs precomputed inventory', () => {
  /** Chairs (20, 5 in maintenance), a bundle of 2 tables + 6 chairs, and an archived item. */
  const setup = async () => {
    const chairs = await createTestItem({ name: 'Scoped Chair', totalOwned: 20 })
    const tables = await createTestItem({ name: 'Scoped Table', totalOwned: 4 })
    const archived = await createTestItem({ name: 'Old Urn', totalOwned: 10, isArchived: true })
    const bundle = await createTestBundle([
      { item: tables.id, quantityPerBundle: 2 },
      { item: chairs.id, quantityPerBundle: 6 },
    ])
    await payload.create({
      collection: 'item-maintenance',
      data: {
        item: chairs.id,
        quantity: 5,
        reason: 'repair',
        startDate: testDay('12-03'),
        endDate: testDay('12-03'),
      },
      overrideAccess: true,
    })
    return { chairs, tables, archived, bundle }
  }

  it('gives the same result whether it computes the demanded items or reuses an inventory', async () => {
    const { chairs, tables, archived, bundle } = await setup()
    const [start, end] = [testDay('12-01'), testDay('12-05')]
    // 2 bundles = 4 tables + 12 chairs, plus 4 direct chairs = 16 chairs (15 available).
    const request = [
      { bundleId: bundle.id, quantity: 2 },
      { itemId: chairs.id, quantity: 4 },
      { itemId: archived.id, quantity: 1 },
    ]
    const expected = {
      isAvailable: false,
      shortfalls: [
        { itemId: chairs.id, name: 'Scoped Chair', requested: 16, available: 15 },
        { itemId: archived.id, name: 'Old Urn', requested: 1, available: 0 },
      ],
    }

    const scoped = await checkItemsAvailability(start, end, request, { payload })
    const inventory = await getAvailableInventory(start, end, { payload })
    const reused = await checkItemsAvailability(start, end, request, { payload }, inventory)

    const sorted = (r: typeof scoped) => ({
      ...r,
      shortfalls: [...r.shortfalls].sort((a, b) => a.itemId - b.itemId),
    })
    expect(sorted(scoped)).toEqual(sorted(expected))
    expect(sorted(reused)).toEqual(sorted(expected))

    // Tables exactly fit (4 of 4): boundary is inclusive of full stock.
    const exact = await checkItemsAvailability(start, end, [{ itemId: tables.id, quantity: 4 }], {
      payload,
    })
    expect(exact).toEqual({ isAvailable: true, shortfalls: [] })
  })

  it('the maintenance day outside the range does not count', async () => {
    const { chairs } = await setup()
    const result = await checkItemsAvailability(
      testDay('12-04'),
      testDay('12-05'),
      [{ itemId: chairs.id, quantity: 20 }],
      { payload },
    )
    expect(result.isAvailable).toBe(true)
  })

  it('accepts an empty request without querying stock', async () => {
    const result = await checkItemsAvailability(testDay('12-01'), testDay('12-02'), [], { payload })
    expect(result).toEqual({ isAvailable: true, shortfalls: [] })
  })

  it('rejects zero and negative quantities', async () => {
    const { chairs } = await setup()
    for (const quantity of [0, -1]) {
      await expect(
        checkItemsAvailability(testDay('12-01'), testDay('12-02'), [{ itemId: chairs.id, quantity }], {
          payload,
        }),
      ).rejects.toThrow(RangeError)
    }
  })
})

describe('Range limits', () => {
  it('rejects availability ranges longer than 366 days', async () => {
    await expect(
      getAvailableInventory(testDay('12-01'), addDays(testDay('12-01'), 400), { payload }),
    ).rejects.toThrow(RangeError)
  })
})

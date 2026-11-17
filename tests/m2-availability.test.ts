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

describe('Range limits', () => {
  it('rejects availability ranges longer than 366 days', async () => {
    await expect(
      getAvailableInventory(testDay('12-01'), addDays(testDay('12-01'), 400), { payload }),
    ).rejects.toThrow(RangeError)
  })
})

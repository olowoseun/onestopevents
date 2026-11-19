/**
 * Public storefront availability action (`fetchAvailabilityForDates`).
 *
 * Anonymous visitors get a shorter date range, can't query inactive bundles, and never see the
 * internal names of archived items. Staff keep the full view. Next's `headers()` is mocked so
 * the action can run under Vitest; `authHeaders` decides who is calling.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { addDays } from '@/lib/dates'
import { PUBLIC_MAX_RANGE_DAYS, UNAVAILABLE_ITEM_NAME } from '@/services/availability'
import {
  createTestBundle,
  createTestItem,
  createTestUser,
  getTestPayload,
  resetTestDatabase,
  testDay,
  TEST_PASSWORD,
} from './helpers/payload-test-env'

const caller = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => caller.headers }))

const { fetchAvailabilityForDates } = await import('@/actions/availability')

let payload: Payload
let staffHeaders: Headers

beforeAll(async () => {
  payload = await getTestPayload()
  await resetTestDatabase()
  const staff = await createTestUser('sales_agent')
  const { token } = await payload.login({
    collection: 'users',
    data: { email: staff.email, password: TEST_PASSWORD },
  })
  staffHeaders = new Headers({ Authorization: `JWT ${token}` })
})

afterAll(async () => {
  await resetTestDatabase()
})

const asAnonymous = () => {
  caller.headers = new Headers()
}
const asStaff = () => {
  caller.headers = staffHeaders
}

const START = testDay('12-01')

describe('date range', () => {
  it(`caps anonymous callers at ${PUBLIC_MAX_RANGE_DAYS} days`, async () => {
    asAnonymous()
    const ok = await fetchAvailabilityForDates({
      startDate: START,
      endDate: addDays(START, PUBLIC_MAX_RANGE_DAYS - 1),
    })
    expect(ok).toMatchObject({ ok: true, view: 'public' })

    const tooLong = await fetchAvailabilityForDates({
      startDate: START,
      endDate: addDays(START, PUBLIC_MAX_RANGE_DAYS),
    })
    expect(tooLong).toMatchObject({ ok: false, fieldErrors: { endDate: [expect.any(String)] } })
  })

  it('lets staff query longer ranges', async () => {
    asStaff()
    const result = await fetchAvailabilityForDates({
      startDate: START,
      endDate: addDays(START, 200),
    })
    expect(result).toMatchObject({ ok: true, view: 'staff' })
  })
})

describe('inactive bundles', () => {
  it('are unknown to anonymous callers but checkable by staff', async () => {
    const chairs = await createTestItem({ totalOwned: 10 })
    const retired = await createTestBundle([{ item: chairs.id, quantityPerBundle: 2 }], {
      isActive: false,
    })
    const input = {
      startDate: START,
      endDate: START,
      requestedItems: [{ bundleId: retired.id, quantity: 1 }],
    }

    asAnonymous()
    expect(await fetchAvailabilityForDates(input)).toEqual({
      ok: false,
      error: `Bundle ${retired.id} does not exist.`,
    })

    asStaff()
    expect(await fetchAvailabilityForDates(input)).toMatchObject({
      ok: true,
      check: { isAvailable: true },
    })
  })
})

describe('archived items in shortfalls', () => {
  it('are named generically for anonymous callers and by name for staff', async () => {
    const archived = await createTestItem({ name: 'Secret Prototype Tent', isArchived: true })
    const active = await createTestItem({ name: 'Round Table', totalOwned: 2 })
    const input = {
      startDate: START,
      endDate: START,
      requestedItems: [
        { itemId: archived.id, quantity: 1 },
        { itemId: active.id, quantity: 5 },
      ],
    }

    asAnonymous()
    const anonymous = await fetchAvailabilityForDates(input)
    if (!anonymous.ok) throw new Error(anonymous.error)
    expect(anonymous.check?.shortfalls).toEqual(
      expect.arrayContaining([
        { itemId: archived.id, name: UNAVAILABLE_ITEM_NAME, requested: 1, available: 0 },
        { itemId: active.id, name: 'Round Table', requested: 5, available: 2 },
      ]),
    )
    expect(JSON.stringify(anonymous)).not.toContain('Secret Prototype Tent')

    asStaff()
    const staff = await fetchAvailabilityForDates(input)
    if (!staff.ok) throw new Error(staff.error)
    expect(staff.check?.shortfalls.map((s) => s.name)).toContain('Secret Prototype Tent')
  })
})

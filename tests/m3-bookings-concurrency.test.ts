/**
 * Milestone 3 — bookings: buffer windows, price snapshots, quotes, over-capacity rejection
 * (with bundle explosion), concurrency safety, stock-reduction guards and workflow RBAC.
 *
 * Dates use `testDay('MM-DD')` (December of a year that is always in the future).
 */
import { sql } from '@payloadcms/db-postgres'
import pg from 'pg'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { addDays, toDay, toDayNoonISO } from '@/lib/dates'
import { getDb, requireTransactionDb } from '@/lib/db'
import type { Booking, Customer, Item } from '@/payload-types'
import { getAvailableInventory } from '@/services/availability'
import { confirmBookingWithLock } from '@/services/bookings'
import { ITEM_LOCK_NAMESPACE, lockItems } from '@/services/locks'
import {
  createTestBooking,
  createTestBundle,
  createTestCustomer,
  createTestItem,
  createTestUser,
  expectApiError,
  getTestPayload,
  resetTestDatabase,
  restDocId,
  restRequest,
  testDay,
  type TestLine,
  type TestUser,
} from './helpers/payload-test-env'

let payload: Payload
let customer: Customer
let warehouse: TestUser
let sales: TestUser

beforeAll(async () => {
  payload = await getTestPayload()
  await resetTestDatabase()
  customer = await createTestCustomer()
  ;[warehouse, sales] = await Promise.all([
    createTestUser('warehouse_manager'),
    createTestUser('sales_agent'),
  ])
})

afterAll(async () => {
  await resetTestDatabase()
})

const as = (user: TestUser) => ({ user, overrideAccess: false }) as const

const availability = async (item: Item, start: string, end = start) => {
  const row = (await getAvailableInventory(start, end, { payload })).find(
    (i) => i.itemId === item.id,
  )
  if (!row) throw new Error(`Item ${item.id} missing from availability`)
  return row
}
const availableOn = async (item: Item, start: string, end = start) =>
  (await availability(item, start, end)).availableQty

/** A 2-day event on 12-20..12-21 (blocked 12-19..12-22) unless overridden. */
const booking = (lines: TestLine[], extra: Partial<Parameters<typeof createTestBooking>[0]> = {}) =>
  createTestBooking({
    customer: customer.id,
    eventStartDate: testDay('12-20'),
    eventEndDate: testDay('12-21'),
    lines,
    ...extra,
  })

const chairsLine = (item: Item, quantity: number): TestLine => ({
  lineType: 'item',
  item: item.id,
  quantity,
})

const reload = (id: Booking['id']) => payload.findByID({ collection: 'bookings', id, depth: 0 })

/* ───────────────────────────── buffers ───────────────────────────── */

describe('Automatic buffer dates', () => {
  it('the Bookings hook defaults the buffer when a client omits it (REST create)', async () => {
    const chairs = await createTestItem({ totalOwned: 20 })
    const response = await restRequest(sales, 'POST', ['bookings'], {
      customer: customer.id,
      eventStartDate: testDay('12-20'),
      eventEndDate: testDay('12-21'),
      lineItems: [{ lineType: 'item', item: chairs.id, quantity: 5 }],
    })
    expect(response.status).toBe(201)

    const stored = await reload(restDocId(response))
    expect(toDay(stored.blockedStartDate)).toBe(testDay('12-19'))
    expect(toDay(stored.blockedEndDate)).toBe(testDay('12-22'))
    expect(stored.status).toBe('quote')
    expect(stored.bookingNumber).toMatch(/^ORD-\d{4}-\d{4}$/)
  })

  it('moving the event shifts the buffer; unrelated saves keep a widened buffer', async () => {
    const chairs = await createTestItem({ totalOwned: 20 })
    const quote = await booking([chairsLine(chairs, 5)])

    const moved = await payload.update({
      collection: 'bookings',
      id: quote.id,
      data: {
        eventStartDate: toDayNoonISO(testDay('12-22')),
        eventEndDate: toDayNoonISO(testDay('12-23')),
      },
      overrideAccess: true,
    })
    expect(toDay(moved.blockedStartDate)).toBe(testDay('12-21'))
    expect(toDay(moved.blockedEndDate)).toBe(testDay('12-24'))

    await payload.update({
      collection: 'bookings',
      id: quote.id,
      data: { blockedStartDate: toDayNoonISO(testDay('12-19')) }, // 3-day transit window
      overrideAccess: true,
    })
    const touched = await payload.update({
      collection: 'bookings',
      id: quote.id,
      data: { notes: 'unrelated edit' },
      overrideAccess: true,
    })
    expect(toDay(touched.blockedStartDate)).toBe(testDay('12-19'))
    expect(toDay(touched.blockedEndDate)).toBe(testDay('12-24'))
  })

  it('reserves stock through the buffer day and frees it the day after', async () => {
    const chairs = await createTestItem({ totalOwned: 20 })
    await booking([chairsLine(chairs, 15)], { status: 'confirmed' })

    expect(await availableOn(chairs, testDay('12-22'))).toBe(5) // buffer day still reserved
    expect(await availableOn(chairs, testDay('12-23'))).toBe(20) // free again

    // Event 12-23 → blocked 12-22..12-24: touches the first booking's buffer day.
    const touching = await booking([chairsLine(chairs, 10)], {
      eventStartDate: testDay('12-23'),
      eventEndDate: testDay('12-23'),
    })
    const error = await expectApiError(confirmBookingWithLock(payload, touching.id))
    expect(error.status).toBe(409)

    // Event 12-24 → blocked from 12-23: no overlap.
    const clear = await booking([chairsLine(chairs, 20)], {
      eventStartDate: testDay('12-24'),
      eventEndDate: testDay('12-24'),
    })
    await expect(confirmBookingWithLock(payload, clear.id)).resolves.toMatchObject({
      status: 'confirmed',
    })
  })
})

/* ───────────────────────────── pricing ───────────────────────────── */

describe('Price snapshots & totals', () => {
  it('keeps the confirmed price and totals after the catalog price changes', async () => {
    const chairs = await createTestItem({ totalOwned: 20, dailyRate: 5 })
    const quote = await booking([chairsLine(chairs, 10)], { securityDeposit: 50 }) // 2 days
    expect(quote.lineItems[0]).toMatchObject({ unitPriceSnapshot: 5, lineTotal: 100 })
    expect(quote).toMatchObject({ subtotal: 100, totalAmount: 150 })

    expect((await confirmBookingWithLock(payload, quote.id)).status).toBe('confirmed')
    await payload.update({
      collection: 'items',
      id: chairs.id,
      data: { dailyRate: 10 },
      overrideAccess: true,
    })
    // Re-saving the booking must not re-read the catalog price either.
    await payload.update({
      collection: 'bookings',
      id: quote.id,
      data: { notes: 'touched after the price change' },
      overrideAccess: true,
    })

    const stored = await reload(quote.id)
    expect(stored.lineItems[0]).toMatchObject({ unitPriceSnapshot: 5, lineTotal: 100 })
    expect(stored).toMatchObject({ subtotal: 100, totalAmount: 150 })
  })

  describe('after the catalog price rises from $5 to $8', () => {
    const setup = async () => {
      const chairs = await createTestItem({ totalOwned: 20, dailyRate: 5 })
      const quote = await booking([chairsLine(chairs, 10)])
      await payload.update({
        collection: 'items',
        id: chairs.id,
        data: { dailyRate: 8 },
        overrideAccess: true,
      })
      const line = quote.lineItems[0]
      if (!line?.id) throw new Error('booking line has no id')
      return { chairs, quote, lineId: line.id }
    }

    it('a quantity edit keeps the snapshot and recomputes lineTotal', async () => {
      const { chairs, quote, lineId } = await setup()
      const updated = await payload.update({
        collection: 'bookings',
        id: quote.id,
        data: { lineItems: [{ id: lineId, ...chairsLine(chairs, 4) }] },
        overrideAccess: true,
      })
      expect(updated.lineItems[0]).toMatchObject({ unitPriceSnapshot: 5, lineTotal: 40 })
      expect(updated.totalAmount).toBe(40)
    })

    it('a line rewrite without row ids keeps the snapshot', async () => {
      const { chairs, quote } = await setup()
      const updated = await payload.update({
        collection: 'bookings',
        id: quote.id,
        data: { lineItems: [chairsLine(chairs, 4)] },
        overrideAccess: true,
      })
      expect(updated.lineItems[0]).toMatchObject({ unitPriceSnapshot: 5, lineTotal: 40 })
    })

    it('switching a line to a different item takes that item’s current price', async () => {
      const { quote, lineId } = await setup()
      const tables = await createTestItem({ dailyRate: 9 })
      const updated = await payload.update({
        collection: 'bookings',
        id: quote.id,
        data: { lineItems: [{ id: lineId, ...chairsLine(tables, 4) }] },
        overrideAccess: true,
      })
      expect(updated.lineItems[0]).toMatchObject({ unitPriceSnapshot: 9, lineTotal: 72 })
    })
  })
})

/* ───────────────────────────── quotes & capacity ───────────────────────────── */

describe('Quotes do not lock stock', () => {
  it('accepts an over-capacity quote; availability and later confirmations are unaffected', async () => {
    const chairs = await createTestItem({ totalOwned: 20 })
    const quote = await booking([chairsLine(chairs, 100)])
    expect(quote.status).toBe('quote')
    expect(await availableOn(chairs, testDay('12-19'), testDay('12-22'))).toBe(20)

    // Proof the quote holds nothing: the full stock can still be confirmed for the same dates.
    const full = await booking([chairsLine(chairs, 20)])
    await expect(confirmBookingWithLock(payload, full.id)).resolves.toMatchObject({
      status: 'confirmed',
    })
  })
})

describe('Over-capacity rejection with bundle explosion', () => {
  it('counts direct + bundle lines together, reports shortfalls and stays a quote', async () => {
    const chairs = await createTestItem({ name: 'Gold Chair', totalOwned: 20 })
    const canopy = await createTestItem({ name: 'Canopy', totalOwned: 5 })
    const bundle = await createTestBundle([
      { item: chairs.id, quantityPerBundle: 10 },
      { item: canopy.id, quantityPerBundle: 1 },
    ])
    // 5 direct chairs + 2 bundles × 10 chairs = 25 chairs > 20 owned (canopies: 2 ≤ 5).
    const quote = await booking([
      chairsLine(chairs, 5),
      { lineType: 'bundle', bundle: bundle.id, quantity: 2 },
    ])

    const error = await expectApiError(confirmBookingWithLock(payload, quote.id))
    expect(error.status).toBe(409)
    expect(error.message).toContain(
      `Insufficient stock for Gold Chair: requested 25, only 20 available between ${testDay('12-19')} and ${testDay('12-22')}`,
    )
    expect(error.message).not.toContain('Canopy')
    expect((await reload(quote.id)).status).toBe('quote')
  })

  it('a bundle’s snapshotted contents survive later edits to the bundle', async () => {
    const chairs = await createTestItem({ totalOwned: 40 })
    const bundle = await createTestBundle([{ item: chairs.id, quantityPerBundle: 10 }])
    const confirmed = await booking([{ lineType: 'bundle', bundle: bundle.id, quantity: 1 }], {
      status: 'confirmed',
    })
    expect((await availability(chairs, testDay('12-20'))).reservedQty).toBe(10)

    await payload.update({
      collection: 'bundles',
      id: bundle.id,
      data: { bundleItems: [{ item: chairs.id, quantityPerBundle: 15 }] },
      overrideAccess: true,
    })

    expect((await availability(chairs, testDay('12-20'))).reservedQty).toBe(10)
    const stored = await reload(confirmed.id)
    expect(stored.lineItems[0]?.bundleComponentsSnapshot).toMatchObject([
      { item: chairs.id, quantityPerBundle: 10 },
    ])
  })
})

/* ───────────────────────────── concurrency ───────────────────────────── */

/** Polls `check` until it returns true (or fails after `timeoutMs`). */
const waitFor = async (check: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('waitFor: condition not met in time')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

describe('Concurrency', () => {
  it('serializes competing confirmations on the item lock: exactly one wins', async () => {
    const chairs = await createTestItem({ totalOwned: 10 })
    const quoteA = await booking([chairsLine(chairs, 7)])
    const quoteB = await booking([chairsLine(chairs, 7)])

    // Hold the item's lock from a third connection so BOTH confirmations are forced to queue
    // on it before either can check stock. This makes the race deterministic: if the lock
    // were removed, they wouldn't queue and `waitFor` below would fail.
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await holder.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ITEM_LOCK_NAMESPACE,
        chairs.id,
      ])

      const race = Promise.allSettled([
        confirmBookingWithLock(payload, quoteA.id),
        confirmBookingWithLock(payload, quoteB.id),
      ])

      await waitFor(async () => {
        const { rows } = await holder.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_locks
           WHERE locktype = 'advisory' AND classid = $1::int::oid AND objid = $2::int::oid
             AND objsubid = 2 AND NOT granted`,
          [ITEM_LOCK_NAMESPACE, chairs.id],
        )
        return rows[0]?.waiting === 2
      })
      await holder.query('COMMIT') // release: the two confirmations now run one at a time

      const results = await race
      const fulfilled = results.filter((r) => r.status === 'fulfilled')
      const rejected = results.filter((r) => r.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(fulfilled[0]?.status === 'fulfilled' && fulfilled[0].value.status).toBe('confirmed')
      expect(rejected[0]?.status === 'rejected' && String(rejected[0].reason)).toMatch(
        /Insufficient stock/,
      )
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      await holder.end()
    }

    const { docs } = await payload.find({
      collection: 'bookings',
      where: { id: { in: [quoteA.id, quoteB.id] } },
      depth: 0,
    })
    expect(docs.map((d) => d.status).sort()).toEqual(['confirmed', 'quote'])
    expect(await availableOn(chairs, testDay('12-19'), testDay('12-22'))).toBe(3)
  })

  /** A raw connection with an open transaction, for holding locks the app must wait on. */
  const withHolder = async (fn: (holder: pg.Client) => Promise<void>): Promise<void> => {
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL })
    await holder.connect()
    try {
      await holder.query('BEGIN')
      await fn(holder)
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      await holder.end()
    }
  }

  const itemLockWaiters = async (holder: pg.Client, itemId: number): Promise<number> => {
    const { rows } = await holder.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_locks
       WHERE locktype = 'advisory' AND classid = $1::int::oid AND objid = $2::int::oid
         AND objsubid = 2 AND NOT granted`,
      [ITEM_LOCK_NAMESPACE, itemId],
    )
    return rows[0]?.waiting ?? 0
  }

  /** Resolves to 'timeout' if `promise` hasn't settled within `ms`. */
  const within = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
    Promise.race([promise, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))])

  it('lockItems takes every lock in one query, in ascending id order', async () => {
    const [a, b, c] = await Promise.all([createTestItem(), createTestItem(), createTestItem()])
    const [low, mid, high] = [a.id, b.id, c.id].sort((x, y) => x - y)

    const lockState = async (holder: pg.Client, ids: number[]) => {
      const { rows } = await holder.query<{ objid: string; granted: boolean }>(
        `SELECT objid::text, granted FROM pg_locks
         WHERE locktype = 'advisory' AND classid = $1::int::oid AND objsubid = 2
           AND objid = ANY($2::int[]::oid[]) AND pid <> pg_backend_pid()`,
        [ITEM_LOCK_NAMESPACE, ids],
      )
      return new Map(rows.map((r) => [Number(r.objid), r.granted]))
    }

    await withHolder(async (holder) => {
      // Hold the middle lock: an in-order locker gets `low`, then waits on `mid`, and must
      // not have touched `high` yet.
      await holder.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [ITEM_LOCK_NAMESPACE, mid])

      const transactionID = await payload.db.beginTransaction()
      if (transactionID == null) throw new Error('transactions disabled')
      const req = await createLocalReq({}, payload)
      req.transactionID = transactionID
      const db = await requireTransactionDb(payload, req)
      const locking = lockItems(db, [high, low, mid, low]) // unsorted, with a duplicate
      try {
        await waitFor(async () => (await lockState(holder, [mid])).get(mid) === false)
        const state = await lockState(holder, [low, mid, high])
        expect(state.get(low)).toBe(true)
        expect(state.get(mid)).toBe(false)
        expect(state.has(high)).toBe(false)

        await holder.query('COMMIT')
        await locking
        const after = await lockState(holder, [low, mid, high])
        expect([after.get(low), after.get(mid), after.get(high)]).toEqual([true, true, true])
      } finally {
        await locking.catch(() => undefined)
        await payload.db.rollbackTransaction(transactionID)
      }
    })
  })

  it('lockItems with no ids is a no-op', async () => {
    const transactionID = await payload.db.beginTransaction()
    if (transactionID == null) throw new Error('transactions disabled')
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    try {
      await expect(lockItems(await requireTransactionDb(payload, req), [])).resolves.toBeUndefined()
    } finally {
      await payload.db.rollbackTransaction(transactionID)
    }
  })

  it('a create waiting on an item lock does not block other creates (booking-number lock)', async () => {
    const chairs = await createTestItem({ totalOwned: 10 })
    const tables = await createTestItem({ totalOwned: 10 })

    await withHolder(async (holder) => {
      await holder.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [
        ITEM_LOCK_NAMESPACE,
        chairs.id,
      ])
      // A confirmed create for chairs queues on the chairs lock…
      const blocked = booking([chairsLine(chairs, 2)], { status: 'confirmed' })
      await waitFor(async () => (await itemLockWaiters(holder, chairs.id)) === 1)

      // …while unrelated creates (a quote, and a confirmed booking for other stock) still go
      // through. Before the fix they waited on the booking-number lock the first create held.
      const quote = await within(booking([chairsLine(tables, 1)]), 10_000)
      const other = await within(booking([chairsLine(tables, 1)], { status: 'confirmed' }), 10_000)
      expect(quote).not.toBe('timeout')
      expect(other).not.toBe('timeout')

      await holder.query('COMMIT')
      const first = await blocked
      expect(first.status).toBe('confirmed')

      const numbers = [first, quote, other].map((b) => (b === 'timeout' ? null : b.bookingNumber))
      expect(new Set(numbers).size).toBe(3)
      for (const n of numbers) expect(n).toMatch(/^ORD-\d{4}-\d{4}$/)
    })
  })

  it('confirming re-reads the status under a row lock: a concurrent dispatch is not overwritten', async () => {
    const chairs = await createTestItem({ totalOwned: 10 })
    const quote = await booking([chairsLine(chairs, 2)])

    await withHolder(async (holder) => {
      // Another writer moves the booking on (uncommitted) and so holds its row lock.
      await holder.query(`UPDATE bookings SET status = 'dispatched' WHERE id = $1`, [quote.id])

      const confirm = confirmBookingWithLock(payload, quote.id)
      confirm.catch(() => undefined) // handled below; avoid an unhandled rejection meanwhile
      await waitFor(async () => {
        // Row-lock waiters queue on the holder's transaction id (or the tuple lock).
        const { rows } = await holder.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_locks
           WHERE NOT granted AND locktype IN ('transactionid', 'tuple')
             AND pid <> pg_backend_pid()`,
        )
        return (rows[0]?.waiting ?? 0) >= 1
      })
      await holder.query('COMMIT')

      const error = await expectApiError(confirm)
      expect(error.status).toBe(409)
      expect(error.message).toMatch(/Only quotes or cancelled bookings can be confirmed/)
    })

    expect((await reload(quote.id)).status).toBe('dispatched')
  })

  it('a confirmation that fails rolls back cleanly and leaves the quote untouched', async () => {
    const chairs = await createTestItem({ totalOwned: 3 })
    const quote = await booking([chairsLine(chairs, 5)])
    const error = await expectApiError(confirmBookingWithLock(payload, quote.id))
    expect(error.status).toBe(409)
    expect((await reload(quote.id)).status).toBe('quote')
    // The row lock was released with the rollback: a later write isn't blocked.
    const cancelled = await payload.update({
      collection: 'bookings',
      id: quote.id,
      data: { status: 'cancelled' },
      overrideAccess: true,
      depth: 0,
    })
    expect(cancelled.status).toBe('cancelled')
  })

  describe('confirmBookingWithLock RBAC (overrideAccess: false)', () => {
    it('super_admin and sales_agent can confirm a quote', async () => {
      const admin = await createTestUser('super_admin')
      for (const user of [admin, sales]) {
        const chairs = await createTestItem({ totalOwned: 10 })
        const quote = await booking([chairsLine(chairs, 2)])
        const confirmed = await confirmBookingWithLock(payload, quote.id, { user })
        expect(confirmed.status).toBe('confirmed')
      }
    })

    it('warehouse_manager cannot confirm a quote (403) and nothing changes', async () => {
      const chairs = await createTestItem({ totalOwned: 10 })
      const quote = await booking([chairsLine(chairs, 2)])
      const error = await expectApiError(confirmBookingWithLock(payload, quote.id, { user: warehouse }))
      expect(error.status).toBe(403)
      expect((await reload(quote.id)).status).toBe('quote')
    })

    it('an unauthenticated REST-style caller cannot confirm', async () => {
      const chairs = await createTestItem({ totalOwned: 10 })
      const quote = await booking([chairsLine(chairs, 2)])
      await expect(
        payload.update({
          collection: 'bookings',
          id: quote.id,
          data: { status: 'confirmed' },
          user: undefined,
          overrideAccess: false,
        }),
      ).rejects.toThrow()
      expect((await reload(quote.id)).status).toBe('quote')
    })
  })
})

/* ───────────────────────────── stock reductions ───────────────────────────── */

describe('Stock reductions cannot strand confirmed bookings', () => {
  const setup = async () => {
    const chairs = await createTestItem({ totalOwned: 20 })
    await booking([chairsLine(chairs, 15)], { status: 'confirmed' })
    return chairs
  }

  it('rejects lowering totalOwned below confirmed demand (409)', async () => {
    const chairs = await setup()
    const error = await expectApiError(
      payload.update({ collection: 'items', id: chairs.id, data: { totalOwned: 10 } }),
    )
    expect(error.status).toBe(409)
    expect((await payload.findByID({ collection: 'items', id: chairs.id })).totalOwned).toBe(20)
  })

  it('rejects archiving an item confirmed bookings still need (409)', async () => {
    const chairs = await setup()
    const error = await expectApiError(
      payload.update({ collection: 'items', id: chairs.id, data: { isArchived: true } }),
    )
    expect(error.status).toBe(409)
    expect((await payload.findByID({ collection: 'items', id: chairs.id })).isArchived).not.toBe(
      true,
    )
  })

  it('archiving: a booking blocked until 00:00 UTC today still counts; one that ended yesterday does not', async () => {
    const today = toDay(new Date())
    const yesterday = addDays(today, -1)
    const chairs = await createTestItem({ totalOwned: 20 })
    const confirmed = await booking([chairsLine(chairs, 5)], { status: 'confirmed' })
    const setBlockedEnd = async (instant: string) =>
      (await getDb(payload)).execute(sql`
        UPDATE bookings
        SET blocked_start_date = ${`${addDays(today, -5)}T12:00:00.000Z`}::timestamptz,
            blocked_end_date   = ${instant}::timestamptz
        WHERE id = ${confirmed.id}
      `)
    const archive = () =>
      payload.update({ collection: 'items', id: chairs.id, data: { isArchived: true } })

    await setBlockedEnd(`${today}T00:00:00.000Z`)
    expect((await expectApiError(archive())).status).toBe(409)

    await setBlockedEnd(`${yesterday}T23:59:59.999Z`)
    expect((await archive()).isArchived).toBe(true)
  })

  it('rejects a maintenance holdback that would over-allocate (409)', async () => {
    const chairs = await setup()
    const error = await expectApiError(
      payload.create({
        collection: 'item-maintenance',
        data: {
          item: chairs.id,
          quantity: 10,
          reason: 'damaged',
          startDate: testDay('12-20'),
          endDate: testDay('12-20'),
        },
      }),
    )
    expect(error.status).toBe(409)
    const { totalDocs } = await payload.count({
      collection: 'item-maintenance',
      where: { item: { equals: chairs.id } },
    })
    expect(totalDocs).toBe(0)
  })

  it('rejects deleting an item that bookings use (409)', async () => {
    const chairs = await setup()
    const error = await expectApiError(payload.delete({ collection: 'items', id: chairs.id }))
    expect(error.status).toBe(409)
  })
})

/* ───────────────────────────── workflow RBAC ───────────────────────────── */

describe('Workflow RBAC', () => {
  const confirmedBooking = async (extra: Partial<Parameters<typeof createTestBooking>[0]> = {}) =>
    booking([chairsLine(await createTestItem({ totalOwned: 20 }), 5)], {
      status: 'confirmed',
      ...extra,
    })

  const setStatus = (user: TestUser, id: Booking['id'], status: Booking['status']) =>
    payload.update({ collection: 'bookings', id, data: { status }, ...as(user) })

  describe('warehouse_manager', () => {
    it('moves a confirmed booking to dispatched and then returned', async () => {
      const confirmed = await confirmedBooking()
      expect((await setStatus(warehouse, confirmed.id, 'dispatched')).status).toBe('dispatched')
      expect((await setStatus(warehouse, confirmed.id, 'returned')).status).toBe('returned')
    })

    it.each(['returned', 'cancelled'] as const)(
      'cannot move a confirmed booking straight to %s (403)',
      async (status) => {
        const confirmed = await confirmedBooking()
        const error = await expectApiError(setStatus(warehouse, confirmed.id, status))
        expect(error.status).toBe(403)
        expect((await reload(confirmed.id)).status).toBe('confirmed')
      },
    )

    it('can edit notes on a confirmed booking (deliberate: dispatch/return notes)', async () => {
      const confirmed = await confirmedBooking({ securityDeposit: 50 })
      await payload.update({
        collection: 'bookings',
        id: confirmed.id,
        data: { notes: 'Gate code 1234; 2 chairs scuffed on return', securityDeposit: 0 },
        ...as(warehouse),
      })
      const stored = await reload(confirmed.id)
      expect(stored.notes).toBe('Gate code 1234; 2 chairs scuffed on return')
      expect(stored.securityDeposit).toBe(50) // other fields stay sales/admin-only
    })

    it('cannot change lineItems or securityDeposit (the writes are not applied)', async () => {
      const confirmed = await confirmedBooking({ securityDeposit: 50 })
      const item = confirmed.lineItems[0]?.item
      if (typeof item !== 'number') throw new Error('expected an item id')
      await payload.update({
        collection: 'bookings',
        id: confirmed.id,
        data: { securityDeposit: 0, lineItems: [{ lineType: 'item', item, quantity: 1 }] },
        ...as(warehouse),
      })

      const stored = await reload(confirmed.id)
      expect(stored.securityDeposit).toBe(50)
      expect(stored.lineItems).toHaveLength(1)
      expect(stored.lineItems[0]?.quantity).toBe(5)
      expect(stored.totalAmount).toBe(confirmed.totalAmount)
    })

    it('cannot confirm a quote (403)', async () => {
      const chairs = await createTestItem({ totalOwned: 20 })
      const quote = await booking([chairsLine(chairs, 5)])
      const error = await expectApiError(setStatus(warehouse, quote.id, 'confirmed'))
      expect(error.status).toBe(403)
    })
  })

  describe('sales_agent', () => {
    it('cannot dispatch a confirmed booking (403)', async () => {
      const confirmed = await confirmedBooking()
      const error = await expectApiError(setStatus(sales, confirmed.id, 'dispatched'))
      expect(error.status).toBe(403)
    })

    it('confirming via a plain update runs the stock check too', async () => {
      const chairs = await createTestItem({ totalOwned: 20 })
      const tooBig = await booking([chairsLine(chairs, 21)])
      const error = await expectApiError(setStatus(sales, tooBig.id, 'confirmed'))
      expect(error.status).toBe(409)
      expect((await reload(tooBig.id)).status).toBe('quote')

      const fits = await booking([chairsLine(chairs, 20)])
      expect((await setStatus(sales, fits.id, 'confirmed')).status).toBe('confirmed')
    })

    it('can delete a quote but not a confirmed booking (403)', async () => {
      const chairs = await createTestItem({ totalOwned: 20 })
      const quote = await booking([chairsLine(chairs, 5)])
      await payload.delete({ collection: 'bookings', id: quote.id, ...as(sales) })
      const { totalDocs } = await payload.count({
        collection: 'bookings',
        where: { id: { equals: quote.id } },
      })
      expect(totalDocs).toBe(0)

      const confirmed = await confirmedBooking()
      const error = await expectApiError(
        payload.delete({ collection: 'bookings', id: confirmed.id, ...as(sales) }),
      )
      expect(error.status).toBe(403)
    })

    it('cannot delete a customer who has bookings (409)', async () => {
      const owner = await createTestCustomer()
      await booking([chairsLine(await createTestItem(), 1)], { customer: owner.id })
      const error = await expectApiError(
        payload.delete({ collection: 'customers', id: owner.id, ...as(sales) }),
      )
      expect(error.status).toBe(409)
    })
  })
})

/* ───────────────────────────── legacy bundle lines ───────────────────────────── */

describe('Bundle lines without a contents snapshot (saved before snapshots existed)', () => {
  /** Removes a booking's bundle snapshots, as for lines written before the field existed. */
  const dropSnapshots = async (bookingId: Booking['id']) =>
    (await getDb(payload)).execute(sql`
      DELETE FROM bookings_line_items_bundle_components_snapshot cs
      USING bookings_line_items li
      WHERE cs._parent_id = li.id AND li._parent_id = ${bookingId}
    `)

  it('are checked against the bundle’s current contents when confirmed', async () => {
    const chairs = await createTestItem({ totalOwned: 10 })
    const set = await createTestBundle([{ item: chairs.id, quantityPerBundle: 2 }])
    await booking([chairsLine(chairs, 5)], { status: 'confirmed' }) // 5 of 10 left

    // 3 sets = 6 chairs > 5 available.
    const tooBig = await booking([{ lineType: 'bundle', bundle: set.id, quantity: 3 }])
    await dropSnapshots(tooBig.id)
    expect((await expectApiError(confirmBookingWithLock(payload, tooBig.id))).status).toBe(409)
    expect((await reload(tooBig.id)).status).toBe('quote')

    // 2 sets = 4 chairs fits.
    const fits = await booking([{ lineType: 'bundle', bundle: set.id, quantity: 2 }])
    await dropSnapshots(fits.id)
    expect((await confirmBookingWithLock(payload, fits.id)).status).toBe('confirmed')
    expect(await availableOn(chairs, testDay('12-20'))).toBe(1)
  })
})

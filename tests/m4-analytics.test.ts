/**
 * Milestone 4 — admin analytics & logistics service.
 *
 * These metrics aggregate over the whole database, so every test starts from an empty one.
 * "Today" is pinned with `referenceDate` (`testDay('12-10')`) so results never depend on
 * the real date.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { Booking, Item } from '@/payload-types'
import {
  getCategoryUtilization,
  getDashboardKPIs,
  getRentalDashboardData,
  getUpcomingLogistics,
} from '@/services/analytics'
import {
  createTestBooking,
  createTestBundle,
  createTestCategory,
  createTestCustomer,
  createTestItem,
  createTestUser,
  getTestPayload,
  resetTestDatabase,
  testDay,
  TEST_YEAR,
} from './helpers/payload-test-env'

const TODAY = testDay('12-10')

let payload: Payload

beforeAll(async () => {
  payload = await getTestPayload()
})

beforeEach(async () => {
  await resetTestDatabase()
})

afterAll(async () => {
  await resetTestDatabase()
})

/** One-line booking of `item` for `quantity` units. */
const book = async (
  item: Item,
  quantity: number,
  start: string,
  end: string,
  status: Booking['status'],
  extra: { securityDeposit?: number } = {},
) => {
  const customer = await createTestCustomer()
  return createTestBooking({
    customer: customer.id,
    eventStartDate: start,
    eventEndDate: end,
    status,
    lines: [{ lineType: 'item', item: item.id, quantity }],
    ...extra,
  })
}

const logMaintenance = (item: Item, isResolved: boolean) =>
  payload.create({
    collection: 'item-maintenance',
    data: {
      item: item.id,
      quantity: 1,
      reason: 'repair',
      startDate: testDay('12-01'),
      endDate: testDay('12-31'),
      isResolved,
    },
    overrideAccess: true,
  })

/* ───────────────────────────── KPIs ───────────────────────────── */

describe('getDashboardKPIs', () => {
  it('sums MTD revenue from subtotals only, and counts rentals, quotes and maintenance', async () => {
    const chairs = await createTestItem({ name: 'Chair', totalOwned: 100, dailyRate: 10 })

    // Revenue this month (subtotal only; deposits are refundable).
    await book(chairs, 3, testDay('12-05'), testDay('12-06'), 'confirmed', { securityDeposit: 500 }) // 60
    await book(chairs, 1, testDay('12-09'), testDay('12-11'), 'dispatched', { securityDeposit: 100 }) // 30
    await book(chairs, 2, testDay('12-01'), testDay('12-01'), 'returned') // 20
    // Not revenue: cancelled, quotes, next month.
    await book(chairs, 5, testDay('12-12'), testDay('12-12'), 'cancelled')
    await book(chairs, 4, testDay('12-20'), testDay('12-20'), 'quote') // pending: 40
    await book(chairs, 1, testDay('12-08'), testDay('12-08'), 'quote') // event already started
    await book(chairs, 1, `${TEST_YEAR + 1}-01-02`, `${TEST_YEAR + 1}-01-02`, 'confirmed')

    await logMaintenance(chairs, false)
    await logMaintenance(chairs, false)
    await logMaintenance(chairs, true)

    expect(await getDashboardKPIs(TODAY, { payload })).toEqual({
      referenceDate: TODAY,
      month: { start: testDay('12-01'), end: testDay('12-31') },
      mtdRevenue: 110,
      activeRentalsCount: 1,
      pendingQuotes: { count: 1, totalValue: 40 },
      maintenanceAlertsCount: 2,
    })
  })

  it('counts a quote starting exactly today as pending, and month bounds inclusively', async () => {
    const chairs = await createTestItem({ totalOwned: 100, dailyRate: 10 })
    await book(chairs, 1, TODAY, TODAY, 'quote')
    await book(chairs, 1, testDay('12-31'), testDay('12-31'), 'confirmed') // last day of month
    await book(chairs, 1, testDay('11-30'), testDay('12-02'), 'confirmed') // started last month

    const kpis = await getDashboardKPIs(TODAY, { payload })
    expect(kpis.pendingQuotes).toEqual({ count: 1, totalValue: 10 })
    expect(kpis.mtdRevenue).toBe(10)
  })

  it('returns zeros on an empty database', async () => {
    expect(await getDashboardKPIs(TODAY, { payload })).toMatchObject({
      mtdRevenue: 0,
      activeRentalsCount: 0,
      pendingQuotes: { count: 0, totalValue: 0 },
      maintenanceAlertsCount: 0,
    })
  })
})

/* ───────────────────────────── utilization ───────────────────────────── */

describe('getCategoryUtilization', () => {
  it('computes unit-day utilization with exploded bundles and prorated revenue', async () => {
    const seating = await createTestCategory('Chairs & Seating')
    const tables = await createTestCategory('Tables')
    const empty = await createTestCategory('Cutlery & Cooking Gear')

    const chair = await createTestItem({
      name: 'Chair',
      category: seating.id,
      totalOwned: 10,
      dailyRate: 2,
    })
    // Archived stock is not capacity.
    await createTestItem({ category: seating.id, totalOwned: 100, isArchived: true })
    const table = await createTestItem({
      name: 'Table',
      category: tables.id,
      totalOwned: 5,
      dailyRate: 8,
    })
    const set = await createTestBundle(
      [
        { item: chair.id, quantityPerBundle: 2 },
        { item: table.id, quantityPerBundle: 1 },
      ],
      { bundleDailyRate: 100 },
    )

    // Window: 12-10 … 12-19 (10 days).
    // 4 chairs, event 12-12…12-13, blocked 12-11…12-14 → 16 unit-days; £16 fully in window.
    await book(chair, 4, testDay('12-12'), testDay('12-13'), 'confirmed')
    // 2 sets (4 chairs + 2 tables), event 12-18…12-21, blocked 12-17…12-22 → 3 days in window:
    // 12 chair + 6 table unit-days. £800 line, 2 of 4 event days in window → £400, split by
    // units × daily rate: chairs 4×2=8, tables 2×8=16 → £133.33 / £266.67.
    const customer = await createTestCustomer()
    await createTestBooking({
      customer: customer.id,
      eventStartDate: testDay('12-18'),
      eventEndDate: testDay('12-21'),
      status: 'dispatched',
      lines: [{ lineType: 'bundle', bundle: set.id, quantity: 2 }],
    })
    // Not counted: quotes, cancelled, and bookings outside the window.
    await book(chair, 5, testDay('12-12'), testDay('12-12'), 'quote')
    await book(chair, 5, testDay('12-15'), testDay('12-15'), 'cancelled')
    await book(chair, 5, testDay('12-25'), testDay('12-26'), 'confirmed')

    const result = await getCategoryUtilization(10, { payload, referenceDate: TODAY })
    const byName = new Map(result.map((r) => [r.categoryName, r]))

    expect(byName.get('Chairs & Seating')).toEqual({
      categoryId: seating.id,
      categoryName: 'Chairs & Seating',
      totalCapacityUnitDays: 100,
      bookedUnitDays: 28,
      utilizationPercentage: 28,
      projectedRevenue: 149.33,
    })
    expect(byName.get('Tables')).toEqual({
      categoryId: tables.id,
      categoryName: 'Tables',
      totalCapacityUnitDays: 50,
      bookedUnitDays: 6,
      utilizationPercentage: 12,
      projectedRevenue: 266.67,
    })
    expect(byName.get('Cutlery & Cooking Gear')).toEqual({
      categoryId: empty.id,
      categoryName: 'Cutlery & Cooking Gear',
      totalCapacityUnitDays: 0,
      bookedUnitDays: 0,
      utilizationPercentage: 0,
      projectedRevenue: 0,
    })
    for (const row of result) expect(Number.isNaN(row.utilizationPercentage)).toBe(false)
    // Ordered by name.
    expect(result.map((r) => r.categoryName)).toEqual([
      'Chairs & Seating',
      'Cutlery & Cooking Gear',
      'Tables',
    ])
  })

  it('rounds utilization to one decimal place', async () => {
    const category = await createTestCategory('Canopies & Tents')
    const canopy = await createTestItem({ category: category.id, totalOwned: 3 })
    // 1 unit, blocked 12-10…12-12 → 3 of 3×30 = 90 unit-days → 3.333…% → 3.3
    await book(canopy, 1, testDay('12-11'), testDay('12-11'), 'confirmed')

    const [row] = await getCategoryUtilization(30, { payload, referenceDate: TODAY })
    expect(row).toMatchObject({ bookedUnitDays: 3, utilizationPercentage: 3.3 })
  })

  it('rejects a non-positive or fractional window', async () => {
    await expect(getCategoryUtilization(0, { payload })).rejects.toThrow(RangeError)
    await expect(getCategoryUtilization(-5, { payload })).rejects.toThrow(RangeError)
    await expect(getCategoryUtilization(1.5, { payload })).rejects.toThrow(RangeError)
  })
})

/* ───────────────────────────── logistics ───────────────────────────── */

describe('getUpcomingLogistics', () => {
  it('lists overdue pickups first, then dispatches and pickups chronologically', async () => {
    const canopy = await createTestItem({ name: 'Marquee Canopy', totalOwned: 50 })
    const chair = await createTestItem({ name: 'Chiavari Chair', totalOwned: 500 })
    const customer = await createTestCustomer()

    const overdueOld = await book(chair, 10, testDay('12-02'), testDay('12-05'), 'dispatched')
    const overdueNew = await book(chair, 10, testDay('12-07'), testDay('12-08'), 'dispatched')
    const onSite = await book(chair, 10, testDay('12-08'), testDay('12-11'), 'dispatched')
    const wedding = await createTestBooking({
      customer: customer.id,
      eventStartDate: testDay('12-12'),
      eventEndDate: testDay('12-15'),
      status: 'confirmed',
      lines: [
        { lineType: 'item', item: canopy.id, quantity: 2 },
        { lineType: 'item', item: chair.id, quantity: 50 },
        { lineType: 'item', item: chair.id, quantity: 10 }, // merged with the line above
      ],
    })
    await payload.update({
      collection: 'bookings',
      id: wedding.id,
      data: { deliveryAddress: '1 Test Lane, Testville' },
      overrideAccess: true,
    })
    const later = await book(chair, 10, testDay('12-15'), testDay('12-20'), 'confirmed')

    // Excluded: quotes, cancelled, returned, and events outside the window.
    await book(chair, 10, testDay('12-13'), testDay('12-13'), 'quote')
    await book(chair, 10, testDay('12-13'), testDay('12-13'), 'cancelled')
    await book(chair, 10, testDay('12-02'), testDay('12-04'), 'returned')
    await book(chair, 10, testDay('12-20'), testDay('12-22'), 'confirmed')
    // Confirmed but never dispatched after its end: not an overdue pickup.
    await book(chair, 10, testDay('12-03'), testDay('12-04'), 'confirmed')

    const events = await getUpcomingLogistics(7, { payload, referenceDate: TODAY })

    expect(events.map((e) => [e.type, e.date, e.bookingId])).toEqual([
      ['OVERDUE_PICKUP', testDay('12-05'), overdueOld.id],
      ['OVERDUE_PICKUP', testDay('12-08'), overdueNew.id],
      ['PICKUP', testDay('12-11'), onSite.id],
      ['DISPATCH', testDay('12-12'), wedding.id],
      ['DISPATCH', testDay('12-15'), later.id],
      ['PICKUP', testDay('12-15'), wedding.id],
    ])

    expect(events.find((e) => e.id === `DISPATCH-${wedding.id}`)).toEqual({
      id: `DISPATCH-${wedding.id}`,
      bookingId: wedding.id,
      bookingNumber: wedding.bookingNumber,
      type: 'DISPATCH',
      date: testDay('12-12'),
      customerName: customer.fullName,
      companyName: null,
      deliveryAddress: '1 Test Lane, Testville',
      status: 'confirmed',
      itemSummary: '2x Marquee Canopy, 60x Chiavari Chair',
    })
  })

  it('summarizes bundle lines by bundle name and includes both window boundaries', async () => {
    const chair = await createTestItem({ name: 'Chair', totalOwned: 100 })
    const set = await createTestBundle([{ item: chair.id, quantityPerBundle: 8 }], {
      name: 'Garden Party Set',
    })
    const customer = await createTestCustomer()
    const today = await createTestBooking({
      customer: customer.id,
      eventStartDate: TODAY,
      eventEndDate: testDay('12-11'),
      status: 'confirmed',
      lines: [
        { lineType: 'bundle', bundle: set.id, quantity: 2 },
        { lineType: 'item', item: chair.id, quantity: 4 },
      ],
    })
    const edge = await book(chair, 1, testDay('12-17'), testDay('12-18'), 'confirmed')
    await book(chair, 1, testDay('12-18'), testDay('12-18'), 'confirmed') // day 8: outside

    const events = await getUpcomingLogistics(7, { payload, referenceDate: TODAY })
    expect(events.map((e) => [e.type, e.bookingId])).toEqual([
      ['DISPATCH', today.id],
      ['PICKUP', today.id],
      ['DISPATCH', edge.id],
    ])
    expect(events[0]?.itemSummary).toBe('2x Garden Party Set, 4x Chair')

    // daysAhead = 0 → today only.
    const todayOnly = await getUpcomingLogistics(0, { payload, referenceDate: TODAY })
    expect(todayOnly.map((e) => e.id)).toEqual([`DISPATCH-${today.id}`])
  })

  it('returns an empty list when nothing is scheduled, and rejects invalid ranges', async () => {
    expect(await getUpcomingLogistics(7, { payload, referenceDate: TODAY })).toEqual([])
    await expect(getUpcomingLogistics(-1, { payload })).rejects.toThrow(RangeError)
    await expect(getUpcomingLogistics(2.5, { payload })).rejects.toThrow(RangeError)
  })
})

/* ───────────────────────────── dashboard RBAC ───────────────────────────── */

describe('getRentalDashboardData (RBAC)', () => {
  const seed = async () => {
    const category = await createTestCategory('Tables')
    const table = await createTestItem({ category: category.id, totalOwned: 10, dailyRate: 25 })
    await book(table, 2, testDay('12-12'), testDay('12-12'), 'confirmed') // £50
    await book(table, 1, testDay('12-20'), testDay('12-20'), 'quote') // £25
  }

  it('renders nothing for unauthenticated users', async () => {
    await seed()
    expect(await getRentalDashboardData(undefined, { payload, referenceDate: TODAY })).toBeNull()
    expect(await getRentalDashboardData(null, { payload, referenceDate: TODAY })).toBeNull()
  })

  it('shows revenue figures to super_admin', async () => {
    await seed()
    const admin = await createTestUser('super_admin')
    const data = await getRentalDashboardData(admin, { payload, referenceDate: TODAY })
    expect(data).toMatchObject({
      canViewRevenue: true,
      kpis: { mtdRevenue: 50, pendingQuotes: { count: 1, totalValue: 25 } },
      utilization: [{ categoryName: 'Tables', projectedRevenue: 50 }],
    })
    expect(data?.logistics.map((e) => e.type)).toEqual(['DISPATCH', 'PICKUP'])
  })

  it.each(['warehouse_manager', 'sales_agent'] as const)(
    'masks revenue but keeps operational data for %s',
    async (role) => {
      await seed()
      const user = await createTestUser(role)
      const data = await getRentalDashboardData(user, { payload, referenceDate: TODAY })
      expect(data).toMatchObject({
        canViewRevenue: false,
        kpis: {
          mtdRevenue: null,
          activeRentalsCount: 0,
          pendingQuotes: { count: 1, totalValue: null },
          maintenanceAlertsCount: 0,
        },
        utilization: [{ categoryName: 'Tables', bookedUnitDays: 6, projectedRevenue: null }],
      })
      expect(data?.logistics).toHaveLength(2)
      // No money anywhere in what would be sent to the client.
      expect(JSON.stringify(data)).not.toMatch(/"(mtdRevenue|totalValue|projectedRevenue)":\d/)
    },
  )
})

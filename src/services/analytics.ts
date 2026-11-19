/**
 * Executive & warehouse metrics for the admin dashboard (Milestone 4).
 *
 * Read-only: raw parameterized SQL through Payload's Drizzle instance, like
 * `src/services/availability.ts`. All dates are inclusive UTC calendar days (`YYYY-MM-DD`);
 * "today" defaults to the current UTC day and can be pinned with `referenceDate` (tests).
 *
 * These functions do NOT enforce access control. Callers decide what each role may see
 * (see `src/components/admin/RentalDashboard.tsx`).
 */
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import config from '@payload-config'
import { hasRole, ROLES } from '@/access/roles'
import { addDays, daysInRange, toDay } from '@/lib/dates'
import { getDb, type Db } from '@/lib/db'
import type { Booking, Category } from '@/payload-types'
import { MAX_RANGE_DAYS, RESERVING_STATUSES, utcDayAfter, utcDayStart } from './availability'
import { rentalDays, roundMoney } from './pricing'

/* ───────────────────────────── types ───────────────────────────── */

export type AnalyticsOptions = {
  /** Reuse an existing Payload instance (defaults to `req.payload` or `getPayload`). */
  payload?: Payload
  /** Run queries inside this request's DB transaction, if one is active. */
  req?: PayloadRequest
  /** The day treated as "today" (`YYYY-MM-DD` or ISO). Defaults to the current UTC day. */
  referenceDate?: string
}

export type DashboardKPIs = {
  /** The day the figures were computed for. */
  referenceDate: string
  /** First and last day of the reference date's calendar month. */
  month: { start: string; end: string }
  /** Σ subtotal (deposits excluded) of confirmed/dispatched/returned bookings starting this month. */
  mtdRevenue: number
  /** Bookings currently `dispatched` (equipment out on site). */
  activeRentalsCount: number
  /** Quotes whose event starts today or later; `totalValue` is Σ subtotal. */
  pendingQuotes: { count: number; totalValue: number }
  /** Unresolved maintenance records. */
  maintenanceAlertsCount: number
}

export type CategoryUtilization = {
  categoryId: Category['id']
  categoryName: string
  /** Σ totalOwned × daysWindow over the category's non-archived items. */
  totalCapacityUnitDays: number
  /** Unit-days reserved by confirmed/dispatched bookings (blocked windows) inside the window. */
  bookedUnitDays: number
  /** bookedUnitDays / totalCapacityUnitDays × 100, 1 decimal place (0 when no capacity). */
  utilizationPercentage: number
  /** Share of line totals earned on event days inside the window. */
  projectedRevenue: number
}

export type LogisticsEventType = 'OVERDUE_PICKUP' | 'DISPATCH' | 'PICKUP'

export type LogisticsEvent = {
  /** Unique per event: `${type}-${bookingId}`. */
  id: string
  bookingId: Booking['id']
  bookingNumber: string
  type: LogisticsEventType
  /** Event start (DISPATCH) or event end (PICKUP / OVERDUE_PICKUP). */
  date: string
  customerName: string
  companyName: string | null
  deliveryAddress: string | null
  status: Booking['status']
  /** e.g. `"2x Marquee Canopy, 50x Chiavari Chair"`. */
  itemSummary: string
}

/* ───────────────────────────── internals ───────────────────────────── */

type Row = Record<string, unknown>

const resolveDb = async ({ payload, req }: AnalyticsOptions = {}): Promise<Db> =>
  getDb(payload ?? req?.payload ?? (await getPayload({ config })), req)

const rows = async (db: Db, query: ReturnType<typeof sql>): Promise<Row[]> =>
  (await db.execute(query)).rows

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

const str = (value: unknown): string => (value == null ? '' : String(value))

const optionalStr = (value: unknown): string | null => {
  const s = str(value).trim()
  return s === '' ? null : s
}

const today = (referenceDate?: string): string => toDay(referenceDate ?? new Date())

const assertDayCount = (name: string, value: number, min: number): void => {
  if (!Number.isInteger(value) || value < min || value > MAX_RANGE_DAYS) {
    throw new RangeError(`${name} must be an integer from ${min} to ${MAX_RANGE_DAYS}.`)
  }
}

/** Inclusive days shared by `[aStart, aEnd]` and `[bStart, bEnd]` (0 if disjoint). */
const overlapDays = (aStart: string, aEnd: string, bStart: string, bEnd: string): number => {
  const start = aStart > bStart ? aStart : bStart
  const end = aEnd < bEnd ? aEnd : bEnd
  return end < start ? 0 : daysInRange(start, end)
}

const sqlList = (values: readonly (string | number)[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )

/** UTC calendar day of a timestamp column, as `YYYY-MM-DD` text. */
const dayOf = (column: ReturnType<typeof sql>) =>
  sql`to_char((${column} AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD')`

/** Bookings that count as earned revenue. */
const REVENUE_STATUSES = ['confirmed', 'dispatched', 'returned'] as const

/* ───────────────────────────── KPIs ───────────────────────────── */

/** Headline numbers for the dashboard's KPI cards. */
export async function getDashboardKPIs(
  referenceDate?: string,
  options?: Omit<AnalyticsOptions, 'referenceDate'>,
): Promise<DashboardKPIs> {
  const day = today(referenceDate)
  const monthStart = `${day.slice(0, 7)}-01`
  const monthEnd = addDays(`${addDays(monthStart, 31).slice(0, 7)}-01`, -1)
  const db = await resolveDb(options)

  const [r = {}] = await rows(
    db,
    sql`
      SELECT
        (SELECT COALESCE(SUM(b.subtotal), 0) FROM bookings b
          WHERE b.status::text IN (${sqlList(REVENUE_STATUSES)})
            AND b.event_start_date >= ${utcDayStart(monthStart)}
            AND b.event_start_date <  ${utcDayAfter(monthEnd)}) AS mtd_revenue,
        (SELECT COUNT(*) FROM bookings b WHERE b.status::text = 'dispatched') AS active_rentals,
        (SELECT COUNT(*) FROM bookings b
          WHERE b.status::text = 'quote' AND b.event_start_date >= ${utcDayStart(day)}) AS quote_count,
        (SELECT COALESCE(SUM(b.subtotal), 0) FROM bookings b
          WHERE b.status::text = 'quote' AND b.event_start_date >= ${utcDayStart(day)}) AS quote_value,
        (SELECT COUNT(*) FROM item_maintenance m
          WHERE COALESCE(m.is_resolved, false) = false) AS maintenance_alerts
    `,
  )

  return {
    referenceDate: day,
    month: { start: monthStart, end: monthEnd },
    mtdRevenue: roundMoney(num(r.mtd_revenue)),
    activeRentalsCount: num(r.active_rentals),
    pendingQuotes: { count: num(r.quote_count), totalValue: roundMoney(num(r.quote_value)) },
    maintenanceAlertsCount: num(r.maintenance_alerts),
  }
}

/* ───────────────────────────── utilization ───────────────────────────── */

/**
 * Per-category utilization over `daysWindow` days starting today (`[today, today + daysWindow − 1]`).
 *
 * - Booked unit-days use each booking's blocked window (event + transit/cleaning buffers), the
 *   same window that makes stock unavailable in the availability engine. Bundle lines are
 *   exploded with their snapshotted contents (falling back to the bundle's current contents).
 *   Archived items are excluded from both capacity and bookings.
 * - Projected revenue prorates each line's `lineTotal` by the share of its event (rental) days
 *   inside the window. A bundle line's total is split across its components' categories,
 *   weighted by component units × the item's daily rate (units alone if every rate is 0).
 *
 * Every category is returned (empty ones with zeros), ordered by name.
 */
export async function getCategoryUtilization(
  daysWindow = 30,
  options?: AnalyticsOptions,
): Promise<CategoryUtilization[]> {
  assertDayCount('daysWindow', daysWindow, 1)
  const windowStart = today(options?.referenceDate)
  const windowEnd = addDays(windowStart, daysWindow - 1)
  const db = await resolveDb(options)
  const statuses = sqlList(RESERVING_STATUSES)
  const snapshotTable = sql.identifier('bookings_line_items_bundle_components_snapshot')

  // Sequential: inside a transaction both queries share one connection.
  const categoryRows = await rows(
    db,
    sql`
      SELECT c.id, c.name,
             COALESCE(SUM(i.total_owned) FILTER (WHERE COALESCE(i.is_archived, false) = false), 0)
               AS owned
      FROM categories c
      LEFT JOIN items i ON i.category_id = c.id
      GROUP BY c.id, c.name
      ORDER BY c.name, c.id
    `,
  )
  const componentRows = await rows(
    db,
    sql`
      WITH lines AS (
        SELECT li.id AS line_id, li.line_type, li.item_id, li.bundle_id, li.quantity,
               COALESCE(li.line_total, 0) AS line_total,
               ${dayOf(sql`b.blocked_start_date`)} AS blocked_start,
               ${dayOf(sql`b.blocked_end_date`)} AS blocked_end,
               ${dayOf(sql`b.event_start_date`)} AS event_start,
               ${dayOf(sql`b.event_end_date`)} AS event_end
        FROM bookings_line_items li
        JOIN bookings b ON b.id = li._parent_id
        WHERE b.status::text IN (${statuses})
          AND b.blocked_start_date <  ${utcDayAfter(windowEnd)}
          AND b.blocked_end_date   >= ${utcDayStart(windowStart)}
      ),
      components AS (
        SELECT l.line_id, l.item_id, l.quantity AS units
        FROM lines l
        WHERE l.line_type::text = 'item' AND l.item_id IS NOT NULL
        UNION ALL
        SELECT l.line_id, cs.item_id, l.quantity * cs.quantity_per_bundle
        FROM lines l
        JOIN ${snapshotTable} cs ON cs._parent_id = l.line_id
        WHERE l.line_type::text = 'bundle'
        UNION ALL
        SELECT l.line_id, bi.item_id, l.quantity * bi.quantity_per_bundle
        FROM lines l
        JOIN bundles_bundle_items bi ON bi._parent_id = l.bundle_id
        WHERE l.line_type::text = 'bundle'
          AND NOT EXISTS (SELECT 1 FROM ${snapshotTable} cs WHERE cs._parent_id = l.line_id)
      )
      SELECT l.line_id, l.line_total, l.blocked_start, l.blocked_end, l.event_start, l.event_end,
             c.units, i.category_id, COALESCE(i.daily_rate, 0) AS daily_rate,
             COALESCE(i.is_archived, false) AS is_archived
      FROM components c
      JOIN lines l ON l.line_id = c.line_id
      JOIN items i ON i.id = c.item_id
    `,
  )

  const booked = new Map<number, number>()
  const revenue = new Map<number, number>()
  const add = (map: Map<number, number>, key: number, value: number) =>
    map.set(key, (map.get(key) ?? 0) + value)

  // Group components by booking line to split bundle totals across categories.
  const byLine = new Map<string, Row[]>()
  for (const r of componentRows) {
    const key = str(r.line_id)
    byLine.set(key, [...(byLine.get(key) ?? []), r])
  }

  for (const components of byLine.values()) {
    const first = components[0]
    if (!first) continue
    const eventStart = str(first.event_start)
    const eventEnd = str(first.event_end)
    const earnedShare =
      overlapDays(eventStart, eventEnd, windowStart, windowEnd) / rentalDays(eventStart, eventEnd)
    const lineRevenue = num(first.line_total) * earnedShare

    const rateWeights = components.map((c) => num(c.units) * num(c.daily_rate))
    const useRates = rateWeights.some((w) => w > 0)
    const weights = useRates ? rateWeights : components.map((c) => num(c.units))
    const totalWeight = weights.reduce((sum, w) => sum + w, 0)

    components.forEach((c, index) => {
      const categoryId = num(c.category_id)
      if (totalWeight > 0) add(revenue, categoryId, (lineRevenue * (weights[index] ?? 0)) / totalWeight)
      if (c.is_archived !== true) {
        const days = overlapDays(str(c.blocked_start), str(c.blocked_end), windowStart, windowEnd)
        add(booked, categoryId, num(c.units) * days)
      }
    })
  }

  return categoryRows.map((r) => {
    const categoryId = num(r.id)
    const totalCapacityUnitDays = num(r.owned) * daysWindow
    const bookedUnitDays = booked.get(categoryId) ?? 0
    return {
      categoryId,
      categoryName: str(r.name),
      totalCapacityUnitDays,
      bookedUnitDays,
      utilizationPercentage:
        totalCapacityUnitDays > 0
          ? Math.round((bookedUnitDays / totalCapacityUnitDays) * 1000) / 10
          : 0,
      projectedRevenue: roundMoney(revenue.get(categoryId) ?? 0),
    }
  })
}

/* ───────────────────────────── logistics ───────────────────────────── */

const EVENT_ORDER: Record<LogisticsEventType, number> = {
  OVERDUE_PICKUP: 0,
  DISPATCH: 1,
  PICKUP: 2,
}

/**
 * Deliveries and pickups for confirmed/dispatched bookings in `[today, today + daysAhead]`:
 * DISPATCH on the event start day, PICKUP on the event end day. Bookings still `dispatched`
 * after their event ended come first as OVERDUE_PICKUP (oldest first). The rest are sorted by
 * date, then dispatches before pickups, then booking number.
 */
export async function getUpcomingLogistics(
  daysAhead = 7,
  options?: AnalyticsOptions,
): Promise<LogisticsEvent[]> {
  assertDayCount('daysAhead', daysAhead, 0)
  const windowStart = today(options?.referenceDate)
  const windowEnd = addDays(windowStart, daysAhead)
  const db = await resolveDb(options)

  const inWindow = (column: ReturnType<typeof sql>) =>
    sql`(${column} >= ${utcDayStart(windowStart)} AND ${column} < ${utcDayAfter(windowEnd)})`

  const bookingRows = await rows(
    db,
    sql`
      SELECT b.id, b.booking_number, b.status::text AS status, b.delivery_address,
             ${dayOf(sql`b.event_start_date`)} AS event_start,
             ${dayOf(sql`b.event_end_date`)} AS event_end,
             c.full_name, c.company_name
      FROM bookings b
      LEFT JOIN customers c ON c.id = b.customer_id
      WHERE b.status::text IN (${sqlList(RESERVING_STATUSES)})
        AND (${inWindow(sql`b.event_start_date`)}
          OR ${inWindow(sql`b.event_end_date`)}
          OR (b.status::text = 'dispatched' AND b.event_end_date < ${utcDayStart(windowStart)}))
    `,
  )
  if (bookingRows.length === 0) return []

  const lineRows = await rows(
    db,
    sql`
      SELECT li._parent_id AS booking_id, li.quantity,
             COALESCE(i.name, bu.name, 'Unknown item') AS name
      FROM bookings_line_items li
      LEFT JOIN items i ON li.line_type::text = 'item' AND i.id = li.item_id
      LEFT JOIN bundles bu ON li.line_type::text = 'bundle' AND bu.id = li.bundle_id
      WHERE li._parent_id IN (${sqlList(bookingRows.map((r) => num(r.id)))})
      ORDER BY li._parent_id, li._order
    `,
  )

  // Per booking: quantities by name, in line order (duplicate names are merged).
  const loads = new Map<number, Map<string, number>>()
  for (const r of lineRows) {
    const bookingId = num(r.booking_id)
    const load = loads.get(bookingId) ?? new Map<string, number>()
    load.set(str(r.name), (load.get(str(r.name)) ?? 0) + num(r.quantity))
    loads.set(bookingId, load)
  }
  const summarize = (bookingId: number): string =>
    [...(loads.get(bookingId) ?? [])].map(([name, qty]) => `${qty}x ${name}`).join(', ')

  const events: LogisticsEvent[] = []
  for (const r of bookingRows) {
    const bookingId = num(r.id)
    const status = str(r.status) as Booking['status']
    const eventStart = str(r.event_start)
    const eventEnd = str(r.event_end)
    const base = {
      bookingId,
      bookingNumber: str(r.booking_number),
      customerName: str(r.full_name),
      companyName: optionalStr(r.company_name),
      deliveryAddress: optionalStr(r.delivery_address),
      status,
      itemSummary: summarize(bookingId),
    }
    const push = (type: LogisticsEventType, date: string) =>
      events.push({ id: `${type}-${bookingId}`, type, date, ...base })

    if (status === 'dispatched' && eventEnd < windowStart) {
      push('OVERDUE_PICKUP', eventEnd)
      continue
    }
    if (eventStart >= windowStart && eventStart <= windowEnd) push('DISPATCH', eventStart)
    if (eventEnd >= windowStart && eventEnd <= windowEnd) push('PICKUP', eventEnd)
  }

  return events.sort((a, b) => {
    const overdue =
      Number(b.type === 'OVERDUE_PICKUP') - Number(a.type === 'OVERDUE_PICKUP')
    return (
      overdue ||
      a.date.localeCompare(b.date) ||
      EVENT_ORDER[a.type] - EVENT_ORDER[b.type] ||
      a.bookingNumber.localeCompare(b.bookingNumber)
    )
  })
}

/* ───────────────────────────── dashboard (RBAC) ───────────────────────────── */

/** Dashboard payload with money figures nulled out for roles that may not see revenue. */
export type RentalDashboardData = {
  canViewRevenue: boolean
  kpis: Omit<DashboardKPIs, 'mtdRevenue' | 'pendingQuotes'> & {
    mtdRevenue: number | null
    pendingQuotes: { count: number; totalValue: number | null }
  }
  utilization: (Omit<CategoryUtilization, 'projectedRevenue'> & {
    projectedRevenue: number | null
  })[]
  utilizationDays: number
  logistics: LogisticsEvent[]
  logisticsDays: number
}

/**
 * Everything the admin dashboard renders, shaped for `user`:
 * - no staff role (unauthenticated) → `null`, nothing is queried;
 * - `super_admin` → all figures;
 * - `warehouse_manager` / `sales_agent` → operational figures only; revenue, pipeline value
 *   and projected revenue are `null` so they never reach the client.
 */
export async function getRentalDashboardData(
  user: PayloadRequest['user'] | undefined,
  options: AnalyticsOptions & { utilizationDays?: number; logisticsDays?: number } = {},
): Promise<RentalDashboardData | null> {
  if (!hasRole(user ?? null, ...ROLES)) return null
  const canViewRevenue = hasRole(user ?? null, 'super_admin')
  const { utilizationDays = 30, logisticsDays = 7, ...analytics } = options

  // Sequential: inside a transaction all queries share one connection.
  const kpis = await getDashboardKPIs(analytics.referenceDate, analytics)
  const utilization = await getCategoryUtilization(utilizationDays, analytics)
  const logistics = await getUpcomingLogistics(logisticsDays, analytics)

  return {
    canViewRevenue,
    kpis: canViewRevenue
      ? kpis
      : {
          ...kpis,
          mtdRevenue: null,
          pendingQuotes: { count: kpis.pendingQuotes.count, totalValue: null },
        },
    utilization: canViewRevenue
      ? utilization
      : utilization.map((c) => ({ ...c, projectedRevenue: null })),
    utilizationDays,
    logistics,
    logisticsDays,
  }
}

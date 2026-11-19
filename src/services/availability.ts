/**
 * Date-range availability engine (CLAUDE.md Core Domain Rules 1, 2 and 4).
 *
 *   Available = totalOwned − (overlapping confirmed/dispatched reservations + unresolved maintenance)
 *
 * `items.totalOwned` is never mutated by bookings. All dates are inclusive UTC calendar days
 * (`YYYY-MM-DD`); stored timestamps are compared by their UTC date, matching Payload's
 * `dayOnly` picker which stores days as 12:00 UTC.
 *
 * Queries run as raw parameterized SQL through Payload's Drizzle instance. Pass `req` to run
 * inside the request's transaction (required when validating a booking confirmation, see
 * `src/services/bookings.ts`).
 *
 * Availability over a range is limited by the busiest single day in it: bookings that never
 * overlap each other don't add up.
 *
 * Reservations come from `bookings` + its `lineItems` array table `bookings_line_items`
 * (_parent_id, line_type, item_id, bundle_id, quantity). Bundle lines are exploded using the
 * contents snapshotted on the line (`bookings_line_items_bundle_components_snapshot`), or the
 * bundle's current `bundleItems` for lines saved before snapshots existed.
 */
import { APIError, type Payload, type PayloadRequest } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { daysInRange, toDayRange } from '@/lib/dates'
import type { Db } from '@/lib/db'
import { explodeLines, num, resolveDb, rows, sqlList, str, type DbOptions } from '@/lib/sql'
import type { Bundle, Category, Item } from '@/payload-types'

export type ItemId = Item['id']
export type BundleId = Bundle['id']

export const RESERVING_STATUSES = ['confirmed', 'dispatched'] as const

export type ItemAvailability = {
  itemId: ItemId
  sku: string
  name: string
  categoryId: Category['id']
  totalOwned: number
  /** Units reserved on the peak day (the day with the highest reserved + maintenance). */
  reservedQty: number
  /** Units in maintenance on the peak day. */
  maintenanceQty: number
  /** Busiest day in the range, or null when the item has no usage in it. */
  peakDate: string | null
  /** totalOwned minus peak-day usage, clamped at 0. */
  availableQty: number
  /** True when reservations + maintenance exceed stock (raw availability < 0). */
  isOverAllocated: boolean
  /** How many units over stock (0 when not over-allocated). */
  overAllocatedBy: number
}

export type BundleComponentAvailability = {
  itemId: ItemId
  sku: string
  name: string
  quantityPerBundle: number
  availableQty: number
  /** Full bundle sets this component alone could support. */
  supportsBundles: number
  /** False if the component item is archived or deleted. */
  isCatalogItem: boolean
}

export type BundleAvailability = {
  bundleId: BundleId
  sku: string
  name: string
  availableBundles: number
  /** Component limiting availability (lowest supportsBundles), or null if the bundle is empty. */
  bottleneck: BundleComponentAvailability | null
  components: BundleComponentAvailability[]
}

export type RequestedLine = { itemId?: ItemId; bundleId?: BundleId; quantity: number }

export type Shortfall = { itemId: ItemId; name: string; requested: number; available: number }

export type AvailabilityCheck = { isAvailable: boolean; shortfalls: Shortfall[] }

export type AvailabilityOptions = DbOptions & {
  /** Ignore this booking's own reservations (when re-validating an existing booking). */
  excludeBookingId?: number
  /** Treat inactive bundles as nonexistent (public callers). */
  activeBundlesOnly?: boolean
}

/* ───────────────────────────── internals ───────────────────────────── */

/** Longest range the public availability API accepts (one generated row per day). */
export const MAX_RANGE_DAYS = 366

/** Longest range anonymous storefront visitors may query (staff keep `MAX_RANGE_DAYS`). */
export const PUBLIC_MAX_RANGE_DAYS = 90

/** Name shown to the public for items that aren't in the public catalog (archived/deleted). */
export const UNAVAILABLE_ITEM_NAME = 'Unavailable item'

/**
 * Public view of an availability check: shortfalls for items outside the public catalog
 * (archived or deleted) keep their numbers but not their internal names.
 */
export const toPublicCheck = (
  check: AvailabilityCheck,
  publicItemIds: ReadonlySet<ItemId>,
): AvailabilityCheck => ({
  ...check,
  shortfalls: check.shortfalls.map((s) =>
    publicItemIds.has(s.itemId) ? s : { ...s, name: UNAVAILABLE_ITEM_NAME },
  ),
})

/**
 * Index-friendly bounds for "the stored timestamp's UTC day is ≥ / ≤ `day`". Comparing the raw
 * column against a constant instant (instead of casting the column to a date) lets Postgres
 * use the date indexes:
 *   (col AT TIME ZONE 'UTC')::date >= day  ⇔  col >= utcDayStart(day)
 *   (col AT TIME ZONE 'UTC')::date <= day  ⇔  col <  utcDayAfter(day)
 */
export const utcDayStart = (day: string) => sql`(${day}::date::timestamp AT TIME ZONE 'UTC')`
export const utcDayAfter = (day: string) => sql`((${day}::date + 1)::timestamp AT TIME ZONE 'UTC')`

type PeakUsage = { reserved: number; maintenance: number; peakDate: string }

/**
 * Per-item usage on its busiest day in `[start, end]`.
 *
 * Usage on a day = units reserved by confirmed/dispatched bookings whose blocked window covers
 * that day + unresolved maintenance covering that day. Bookings that never overlap each other
 * are therefore not double-counted. Bundle lines are exploded with the contents snapshotted
 * on the line, falling back to the bundle's current contents for lines without a snapshot.
 */
const getPeakUsage = async (
  db: Db,
  start: string,
  end: string,
  options: { excludeBookingId?: number; itemIds?: ItemId[] } = {},
): Promise<Map<ItemId, PeakUsage>> => {
  const { excludeBookingId, itemIds } = options
  if (itemIds && itemIds.length === 0) return new Map()
  const exclude = excludeBookingId === undefined ? sql`` : sql`AND b.id <> ${excludeBookingId}`
  const onlyItems = itemIds ? sql`WHERE u.item_id IN (${sqlList(itemIds)})` : sql``

  const result = await rows(
    db,
    sql`
      WITH days AS (
        SELECT d::date AS day
        FROM generate_series(${start}::date, ${end}::date, interval '1 day') AS d
      ),
      active_lines AS (
        SELECT li.id AS line_id, li.line_type, li.item_id, li.bundle_id, li.quantity,
               (b.blocked_start_date AT TIME ZONE 'UTC')::date AS s,
               (b.blocked_end_date   AT TIME ZONE 'UTC')::date AS e
        FROM bookings_line_items li
        JOIN bookings b ON b.id = li._parent_id
        WHERE b.status IN (${sqlList(RESERVING_STATUSES)})
          AND b.blocked_start_date < ${utcDayAfter(end)}
          AND b.blocked_end_date  >= ${utcDayStart(start)}
          ${exclude}
      ),
      exploded AS (${explodeLines('active_lines')}),
      usage AS (
        SELECT x.item_id, x.units AS res, 0 AS mnt, al.s, al.e
        FROM exploded x
        JOIN active_lines al ON al.line_id = x.line_id
        UNION ALL
        SELECT m.item_id, 0, m.quantity,
               (m.start_date AT TIME ZONE 'UTC')::date,
               (m.end_date   AT TIME ZONE 'UTC')::date
        FROM item_maintenance m
        WHERE COALESCE(m.is_resolved, false) = false
          AND m.start_date < ${utcDayAfter(end)}
          AND m.end_date  >= ${utcDayStart(start)}
      ),
      daily AS (
        SELECT d.day, u.item_id, SUM(u.res)::int AS res, SUM(u.mnt)::int AS mnt
        FROM usage u
        JOIN days d ON u.s <= d.day AND u.e >= d.day
        ${onlyItems}
        GROUP BY d.day, u.item_id
      )
      SELECT DISTINCT ON (item_id) item_id, to_char(day, 'YYYY-MM-DD') AS day, res, mnt
      FROM daily
      ORDER BY item_id, res + mnt DESC, day
    `,
  )
  return new Map(
    result.map((r) => [
      num(r.item_id),
      { reserved: num(r.res), maintenance: num(r.mnt), peakDate: str(r.day) },
    ]),
  )
}

type BundleComponentRow = {
  bundleId: BundleId
  bundleSku: string
  bundleName: string
  itemId: ItemId | null
  quantityPerBundle: number
}

const getBundleComponents = async (
  db: Db,
  filter: { activeOnly: true } | { ids: BundleId[]; activeOnly?: boolean },
): Promise<BundleComponentRow[]> => {
  const conditions = [
    ...('ids' in filter ? [sql`b.id IN (${sqlList(filter.ids)})`] : []),
    ...(filter.activeOnly ? [sql`COALESCE(b.is_active, false) = true`] : []),
  ]
  const where = sql.join(conditions, sql` AND `)
  const result = await rows(
    db,
    sql`
      SELECT b.id AS bundle_id, b.sku, b.name, bi.item_id, bi.quantity_per_bundle
      FROM bundles b
      LEFT JOIN bundles_bundle_items bi ON bi._parent_id = b.id
      WHERE ${where}
      ORDER BY b.name, bi._order
    `,
  )
  return result.map((r) => ({
    bundleId: num(r.bundle_id),
    bundleSku: str(r.sku),
    bundleName: str(r.name),
    itemId: r.item_id == null ? null : num(r.item_id),
    quantityPerBundle: num(r.quantity_per_bundle),
  }))
}

/** Names for items missing from the live inventory (archived or deleted). */
const getItemNames = async (
  db: Db,
  ids: ItemId[],
): Promise<Map<ItemId, { sku: string; name: string }>> => {
  if (ids.length === 0) return new Map()
  const result = await rows(db, sql`SELECT id, sku, name FROM items WHERE id IN (${sqlList(ids)})`)
  return new Map(result.map((r) => [num(r.id), { sku: str(r.sku), name: str(r.name) }]))
}

/* ───────────────────────────── public API ───────────────────────────── */

export type BundleContents = Map<BundleId, { itemId: ItemId; quantityPerBundle: number }[]>

/**
 * Current contents of the given bundles, in one query. Bundles that don't exist are absent
 * from the map; an existing bundle with no items maps to `[]`.
 */
export async function getBundleContents(
  bundleIds: BundleId[],
  options?: AvailabilityOptions,
): Promise<BundleContents> {
  const contents: BundleContents = new Map()
  if (bundleIds.length === 0) return contents
  const rows = await getBundleComponents(await resolveDb(options), { ids: bundleIds })
  for (const c of rows) {
    const parts = contents.get(c.bundleId) ?? []
    if (c.itemId != null && c.quantityPerBundle > 0) {
      parts.push({ itemId: c.itemId, quantityPerBundle: c.quantityPerBundle })
    }
    contents.set(c.bundleId, parts)
  }
  return contents
}

/**
 * Per-item availability across the inclusive day range `[startDate, endDate]`.
 * Ranges are capped at 366 days (one generated row per day); internal booking validation
 * uses `computeInventory` directly, so a booking's own window is never rejected by the cap.
 */
export async function getAvailableInventory(
  startDate: string,
  endDate: string,
  options?: AvailabilityOptions,
): Promise<ItemAvailability[]> {
  const { start, end } = toDayRange(startDate, endDate)
  if (daysInRange(start, end) > MAX_RANGE_DAYS) {
    throw new RangeError(`Availability ranges are limited to ${MAX_RANGE_DAYS} days.`)
  }
  return computeInventory(start, end, options)
}

/**
 * Per-item availability for non-archived items. Pass `itemIds` to compute only those items:
 * booking validation runs this while holding item locks, so its cost must scale with the
 * booking, not the catalog.
 */
async function computeInventory(
  startDate: string,
  endDate: string,
  options?: AvailabilityOptions & { itemIds?: ItemId[] },
): Promise<ItemAvailability[]> {
  const { start, end } = toDayRange(startDate, endDate)
  const itemIds = options?.itemIds
  if (itemIds && itemIds.length === 0) return []
  const db = await resolveDb(options)
  const onlyItems = itemIds ? sql`AND id IN (${sqlList(itemIds)})` : sql``

  // Sequential on purpose: inside a transaction both queries share one connection, and
  // concurrent queries on one pg client are deprecated (removed in pg 9).
  const itemRows = await rows(
    db,
    sql`
      SELECT id, sku, name, category_id, total_owned
      FROM items
      WHERE COALESCE(is_archived, false) = false ${onlyItems}
      ORDER BY name
    `,
  )
  const usage = await getPeakUsage(db, start, end, {
    excludeBookingId: options?.excludeBookingId,
    itemIds,
  })

  return itemRows.map((r) => {
    const itemId = num(r.id)
    const totalOwned = num(r.total_owned)
    const peak = usage.get(itemId)
    const reservedQty = peak?.reserved ?? 0
    const maintenanceQty = peak?.maintenance ?? 0
    const raw = totalOwned - reservedQty - maintenanceQty
    return {
      itemId,
      sku: str(r.sku),
      name: str(r.name),
      categoryId: num(r.category_id),
      totalOwned,
      reservedQty,
      maintenanceQty,
      peakDate: peak?.peakDate ?? null,
      availableQty: Math.max(0, raw),
      isOverAllocated: raw < 0,
      overAllocatedBy: Math.max(0, -raw),
    }
  })
}

/** How many complete sets of each active bundle can be fulfilled across the range. */
export async function getAvailableBundles(
  startDate: string,
  endDate: string,
  options?: AvailabilityOptions,
  /** Reuse a previously computed inventory for the same range to avoid re-querying. */
  inventory?: ItemAvailability[],
): Promise<BundleAvailability[]> {
  const db = await resolveDb(options)
  // Sequential: one connection per transaction (see computeInventory).
  const stock = inventory ?? (await getAvailableInventory(startDate, endDate, options))
  const components = await getBundleComponents(db, { activeOnly: true })
  const byItem = new Map(stock.map((i) => [i.itemId, i]))

  const missingIds = [
    ...new Set(
      components.flatMap((c) => (c.itemId != null && !byItem.has(c.itemId) ? [c.itemId] : [])),
    ),
  ]
  const missingNames = await getItemNames(db, missingIds)

  const bundles = new Map<BundleId, BundleAvailability>()
  for (const c of components) {
    let bundle = bundles.get(c.bundleId)
    if (!bundle) {
      bundle = {
        bundleId: c.bundleId,
        sku: c.bundleSku,
        name: c.bundleName,
        availableBundles: 0,
        bottleneck: null,
        components: [],
      }
      bundles.set(c.bundleId, bundle)
    }
    if (c.itemId == null || c.quantityPerBundle <= 0) continue

    const item = byItem.get(c.itemId)
    const fallback = missingNames.get(c.itemId)
    const availableQty = item?.availableQty ?? 0
    bundle.components.push({
      itemId: c.itemId,
      sku: item?.sku ?? fallback?.sku ?? '',
      name: item?.name ?? fallback?.name ?? `Unknown item #${c.itemId}`,
      quantityPerBundle: c.quantityPerBundle,
      availableQty,
      supportsBundles: Math.floor(availableQty / c.quantityPerBundle),
      isCatalogItem: item !== undefined,
    })
  }

  for (const bundle of bundles.values()) {
    bundle.bottleneck = bundle.components.reduce<BundleComponentAvailability | null>(
      (min, c) => (min === null || c.supportsBundles < min.supportsBundles ? c : min),
      null,
    )
    bundle.availableBundles = bundle.bottleneck?.supportsBundles ?? 0
  }

  return [...bundles.values()]
}

/**
 * Checks whether a set of requested items and/or bundles can be fulfilled across the range.
 * Bundles are exploded into item totals and merged with direct item requests.
 *
 * Only the demanded items' availability is computed, unless `precomputed` is passed: an
 * inventory from `getAvailableInventory` for the SAME range and `excludeBookingId`, reused to
 * avoid querying again. Items missing from it are treated as archived (unavailable).
 */
export async function checkItemsAvailability(
  startDate: string,
  endDate: string,
  requestedItems: RequestedLine[],
  options?: AvailabilityOptions,
  precomputed?: ItemAvailability[],
): Promise<AvailabilityCheck> {
  for (const line of requestedItems) {
    if ((line.itemId == null) === (line.bundleId == null)) {
      throw new TypeError('Each requested line needs exactly one of itemId or bundleId.')
    }
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError(`Requested quantity must be a positive integer (got ${line.quantity}).`)
    }
  }

  const db = await resolveDb(options)
  const bundleIds = [
    ...new Set(requestedItems.flatMap((l) => (l.bundleId != null ? [l.bundleId] : []))),
  ]
  // Sequential: one connection per transaction (see computeInventory).
  const components =
    bundleIds.length > 0
      ? await getBundleComponents(db, {
          ids: bundleIds,
          activeOnly: options?.activeBundlesOnly === true,
        })
      : []

  const foundBundles = new Set(components.map((c) => c.bundleId))
  const unknownBundle = bundleIds.find((id) => !foundBundles.has(id))
  if (unknownBundle !== undefined) throw new RangeError(`Bundle ${unknownBundle} does not exist.`)

  // Explode into per-item demand.
  const demand = new Map<ItemId, number>()
  const add = (itemId: ItemId, qty: number) => demand.set(itemId, (demand.get(itemId) ?? 0) + qty)
  for (const line of requestedItems) {
    if (line.itemId != null) {
      add(line.itemId, line.quantity)
    } else {
      for (const c of components) {
        if (c.bundleId === line.bundleId && c.itemId != null) {
          add(c.itemId, line.quantity * c.quantityPerBundle)
        }
      }
    }
  }

  const inventory =
    precomputed ??
    (await computeInventory(startDate, endDate, { ...options, itemIds: [...demand.keys()] }))
  const byItem = new Map(inventory.map((i) => [i.itemId, i]))
  const missingNames = await getItemNames(
    db,
    [...demand.keys()].filter((id) => !byItem.has(id)),
  )

  const shortfalls: Shortfall[] = []
  for (const [itemId, requested] of demand) {
    const item = byItem.get(itemId)
    const available = item?.availableQty ?? 0 // archived/deleted items are unavailable
    if (requested > available) {
      shortfalls.push({
        itemId,
        name: item?.name ?? missingNames.get(itemId)?.name ?? `Unknown item #${itemId}`,
        requested,
        available,
      })
    }
  }

  return { isAvailable: shortfalls.length === 0, shortfalls }
}

/**
 * Throws a 409 if any of `itemIds` would be over-allocated on any day in `[start, end]`, i.e.
 * reserved + maintenance on that day exceeds `totalOwned`. Reads through `req`'s transaction,
 * so it sees the caller's own uncommitted write (call it after the write, under `lockItems`).
 */
export async function assertNoOverAllocation(
  payload: Payload,
  req: PayloadRequest,
  itemIds: ItemId[],
  startDate: string,
  endDate: string,
): Promise<void> {
  const { start, end } = toDayRange(startDate, endDate)
  const db = await resolveDb({ payload, req })
  const ids = [...new Set(itemIds)]
  const usage = await getPeakUsage(db, start, end, { itemIds: ids })
  if (usage.size === 0) return
  const items = await rows(
    db,
    sql`SELECT id, name, total_owned FROM items WHERE id IN (${sqlList(ids)})`,
  )
  const problems = items.flatMap((r) => {
    const peak = usage.get(num(r.id))
    const owned = num(r.total_owned)
    if (!peak || peak.reserved + peak.maintenance <= owned) return []
    return [
      `${str(r.name)} would be over-allocated on ${peak.peakDate}: ${peak.reserved} reserved by confirmed bookings + ${peak.maintenance} in maintenance = ${peak.reserved + peak.maintenance}, but only ${owned} owned`,
    ]
  })
  if (problems.length > 0) {
    throw new APIError(
      `${problems.join('; ')}. Move or cancel bookings first.`,
      409,
      undefined,
      true,
    )
  }
}

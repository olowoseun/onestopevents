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
 * inside the request's transaction (required for the quote → confirmed check in M3).
 *
 * ── Bookings contract (Milestone 3) ────────────────────────────────────────────────────────
 * Reservations are read from these tables once they exist; until then they count as 0.
 * Build M3 to match and nothing here needs rewriting:
 *   bookings       (collection `bookings`):      id, status, blocked_start_date, blocked_end_date
 *   booking_lines  (collection `booking-lines`): booking_id → bookings, item_id → items (nullable),
 *                                                bundle_id → bundles (nullable), quantity
 * Bundle lines are exploded using the bundle's current `bundleItems` (bundles_bundle_items).
 */
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'

import config from '@payload-config'
import { toDayRange } from '@/lib/dates'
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
  reservedQty: number
  maintenanceQty: number
  /** Clamped at 0. */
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

export type AvailabilityOptions = {
  /** Reuse an existing Payload instance (defaults to `req.payload` or `getPayload`). */
  payload?: Payload
  /** Run queries inside this request's DB transaction, if one is active. */
  req?: PayloadRequest
}

/* ───────────────────────────── internals ───────────────────────────── */

type Db = Pick<PostgresAdapter['drizzle'], 'execute'>
type Row = Record<string, unknown>

const resolveDb = async ({ payload, req }: AvailabilityOptions = {}): Promise<Db> => {
  const instance = payload ?? req?.payload ?? (await getPayload({ config }))
  const adapter = instance.db as unknown as PostgresAdapter
  if (req?.transactionID) {
    const session = adapter.sessions[await req.transactionID]
    if (session) return session.db
  }
  return adapter.drizzle
}

const rows = async (db: Db, query: ReturnType<typeof sql>): Promise<Row[]> => {
  const result = await db.execute(query)
  return result.rows
}

const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

const str = (value: unknown): string => (value == null ? '' : String(value))

/** Item id → quantity map from rows of `{ item_id, qty }`. */
const toQtyMap = (result: Row[]): Map<ItemId, number> =>
  new Map(result.map((r) => [num(r.item_id), num(r.qty)]))

const getMaintenanceHoldbacks = async (db: Db, start: string, end: string) =>
  toQtyMap(
    await rows(
      db,
      sql`
        SELECT m.item_id, SUM(m.quantity)::int AS qty
        FROM item_maintenance m
        WHERE COALESCE(m.is_resolved, false) = false
          AND (m.start_date AT TIME ZONE 'UTC')::date <= ${end}::date
          AND (m.end_date   AT TIME ZONE 'UTC')::date >= ${start}::date
        GROUP BY m.item_id
      `,
    ),
  )

const bookingTablesExist = async (db: Db): Promise<boolean> => {
  const [row] = await rows(
    db,
    sql`SELECT to_regclass('public.bookings') IS NOT NULL
          AND to_regclass('public.booking_lines') IS NOT NULL AS ok`,
  )
  return row?.ok === true
}

const getActiveReservations = async (db: Db, start: string, end: string) => {
  // Graceful pre-M3 behaviour: no bookings tables yet → nothing reserved.
  if (!(await bookingTablesExist(db))) return new Map<ItemId, number>()

  const statuses = sql.join(
    RESERVING_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  )
  return toQtyMap(
    await rows(
      db,
      sql`
        WITH active_lines AS (
          SELECT bl.item_id, bl.bundle_id, bl.quantity
          FROM booking_lines bl
          JOIN bookings b ON b.id = bl.booking_id
          WHERE b.status::text IN (${statuses})
            AND (b.blocked_start_date AT TIME ZONE 'UTC')::date <= ${end}::date
            AND (b.blocked_end_date   AT TIME ZONE 'UTC')::date >= ${start}::date
        ),
        demand AS (
          SELECT al.item_id, al.quantity AS qty
          FROM active_lines al
          WHERE al.item_id IS NOT NULL
          UNION ALL
          SELECT bi.item_id, al.quantity * bi.quantity_per_bundle AS qty
          FROM active_lines al
          JOIN bundles_bundle_items bi ON bi._parent_id = al.bundle_id
          WHERE al.bundle_id IS NOT NULL
        )
        SELECT item_id, SUM(qty)::int AS qty
        FROM demand
        GROUP BY item_id
      `,
    ),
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
  filter: { activeOnly: true } | { ids: BundleId[] },
): Promise<BundleComponentRow[]> => {
  const where =
    'ids' in filter
      ? sql`b.id IN (${sql.join(
          filter.ids.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql`COALESCE(b.is_active, false) = true`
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
const getItemNames = async (db: Db, ids: ItemId[]): Promise<Map<ItemId, { sku: string; name: string }>> => {
  if (ids.length === 0) return new Map()
  const result = await rows(
    db,
    sql`SELECT id, sku, name FROM items WHERE id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`,
  )
  return new Map(result.map((r) => [num(r.id), { sku: str(r.sku), name: str(r.name) }]))
}

/* ───────────────────────────── public API ───────────────────────────── */

/** Per-item availability across the inclusive day range `[startDate, endDate]`. */
export async function getAvailableInventory(
  startDate: string,
  endDate: string,
  options?: AvailabilityOptions,
): Promise<ItemAvailability[]> {
  const { start, end } = toDayRange(startDate, endDate)
  const db = await resolveDb(options)

  const [itemRows, maintenance, reservations] = await Promise.all([
    rows(
      db,
      sql`
        SELECT id, sku, name, category_id, total_owned
        FROM items
        WHERE COALESCE(is_archived, false) = false
        ORDER BY name
      `,
    ),
    getMaintenanceHoldbacks(db, start, end),
    getActiveReservations(db, start, end),
  ])

  return itemRows.map((r) => {
    const itemId = num(r.id)
    const totalOwned = num(r.total_owned)
    const reservedQty = reservations.get(itemId) ?? 0
    const maintenanceQty = maintenance.get(itemId) ?? 0
    const raw = totalOwned - reservedQty - maintenanceQty
    return {
      itemId,
      sku: str(r.sku),
      name: str(r.name),
      categoryId: num(r.category_id),
      totalOwned,
      reservedQty,
      maintenanceQty,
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
  const [stock, components] = await Promise.all([
    inventory ?? getAvailableInventory(startDate, endDate, options),
    getBundleComponents(db, { activeOnly: true }),
  ])
  const byItem = new Map(stock.map((i) => [i.itemId, i]))

  const missingIds = [
    ...new Set(components.flatMap((c) => (c.itemId != null && !byItem.has(c.itemId) ? [c.itemId] : []))),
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
 */
export async function checkItemsAvailability(
  startDate: string,
  endDate: string,
  requestedItems: RequestedLine[],
  options?: AvailabilityOptions,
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
  const [inventory, components] = await Promise.all([
    getAvailableInventory(startDate, endDate, options),
    bundleIds.length > 0 ? getBundleComponents(db, { ids: bundleIds }) : Promise.resolve([]),
  ])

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

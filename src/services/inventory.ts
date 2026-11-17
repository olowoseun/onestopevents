/**
 * Guards catalog writes that reduce usable stock (lowering `totalOwned`, archiving an item,
 * adding or widening an unresolved maintenance holdback) so they can never leave confirmed
 * bookings short.
 *
 * Pattern (both steps run inside the write's transaction):
 *   beforeChange → `lockStock` takes the same per-item advisory locks booking confirmations use
 *   afterChange  → re-derives the same condition from `doc` vs `previousDoc` and re-checks
 *                  against the written row; a 409 there rolls the write back.
 */
import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

import { toDay } from '@/lib/dates'
import { requireTransactionDb } from '@/lib/db'
import { relationId } from '@/lib/relations'
import type { Item, ItemMaintenance } from '@/payload-types'
import { assertNoOverAllocation, RESERVING_STATUSES } from './availability'
import { lockItems } from './locks'

/** Locks the given items' stock until the current transaction ends. */
export async function lockStock(req: PayloadRequest, itemIds: number[]): Promise<void> {
  await lockItems(await requireTransactionDb(req.payload, req), itemIds)
}

/** True when an Items write lowers `totalOwned`. */
export const itemStockReduced = (
  data: Partial<Item>,
  originalDoc: Partial<Item> | undefined,
): boolean =>
  originalDoc !== undefined &&
  typeof data.totalOwned === 'number' &&
  typeof originalDoc.totalOwned === 'number' &&
  data.totalOwned < originalDoc.totalOwned

/** True when an Items write archives a previously active item. */
export const itemArchived = (
  data: Partial<Item>,
  originalDoc: Partial<Item> | undefined,
): boolean =>
  originalDoc !== undefined && data.isArchived === true && originalDoc.isArchived !== true

const reservingStatuses = () =>
  sql.join(
    RESERVING_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  )

/**
 * Archived items count as unavailable, so archiving one that confirmed bookings still need
 * (directly or inside a bundle) would strand those bookings. Throws a 409 naming them.
 */
export async function assertNotReservedInFuture(
  req: PayloadRequest,
  itemId: number,
): Promise<void> {
  const db = await requireTransactionDb(req.payload, req)
  const today = toDay(new Date())
  const result = await db.execute(sql`
    SELECT DISTINCT b.booking_number
    FROM bookings b
    JOIN bookings_line_items li ON li._parent_id = b.id
    WHERE b.status::text IN (${reservingStatuses()})
      AND (b.blocked_end_date AT TIME ZONE 'UTC')::date >= ${today}::date
      AND (
        (li.line_type::text = 'item' AND li.item_id = ${itemId})
        OR (li.line_type::text = 'bundle' AND EXISTS (
          SELECT 1 FROM bookings_line_items_bundle_components_snapshot cs
          WHERE cs._parent_id = li.id AND cs.item_id = ${itemId}))
        OR (li.line_type::text = 'bundle'
          AND NOT EXISTS (
            SELECT 1 FROM bookings_line_items_bundle_components_snapshot cs
            WHERE cs._parent_id = li.id)
          AND EXISTS (
            SELECT 1 FROM bundles_bundle_items bi
            WHERE bi._parent_id = li.bundle_id AND bi.item_id = ${itemId}))
      )
    ORDER BY b.booking_number
  `)
  const numbers = result.rows.map((r) => String(r.booking_number))
  if (numbers.length > 0) {
    throw new APIError(
      `This item can't be archived: confirmed bookings still need it (${numbers.join(', ')}). Move or cancel them first.`,
      409,
      undefined,
      true,
    )
  }
}

/**
 * Checks an item's stock still covers every future day with reservations or maintenance.
 * Past days are ignored: lowering stock today doesn't retroactively break finished events.
 */
export async function assertStockCoversFuture(req: PayloadRequest, itemId: number): Promise<void> {
  const db = await requireTransactionDb(req.payload, req)
  const result = await db.execute(sql`
    SELECT to_char(GREATEST(
      (SELECT MAX((blocked_end_date AT TIME ZONE 'UTC')::date) FROM bookings
        WHERE status::text IN (${reservingStatuses()})),
      (SELECT MAX((end_date AT TIME ZONE 'UTC')::date) FROM item_maintenance
        WHERE COALESCE(is_resolved, false) = false)
    ), 'YYYY-MM-DD') AS horizon
  `)
  const horizon = result.rows[0]?.horizon
  const today = toDay(new Date())
  if (typeof horizon !== 'string' || horizon < today) return
  await assertNoOverAllocation(req.payload, req, [itemId], today, horizon)
}

type MaintenanceInput = Partial<ItemMaintenance>

/**
 * True when a maintenance write can reduce available stock: the record ends up unresolved and
 * it is new, was just re-opened, or its item / quantity / dates changed.
 */
export function maintenanceReducesStock(
  data: MaintenanceInput,
  originalDoc: MaintenanceInput | undefined,
): boolean {
  const merged = { ...originalDoc, ...data }
  if (merged.isResolved === true) return false
  if (!originalDoc || originalDoc.isResolved === true) return true
  const day = (v: string | null | undefined) => (v ? toDay(v) : null)
  return (
    relationId(merged.item) !== relationId(originalDoc.item) ||
    (merged.quantity ?? 0) > (originalDoc.quantity ?? 0) ||
    day(merged.startDate) !== day(originalDoc.startDate) ||
    day(merged.endDate) !== day(originalDoc.endDate)
  )
}

/** Checks the maintenance record's item still covers its bookings across the record's dates. */
export async function assertStockCoversMaintenance(
  req: PayloadRequest,
  doc: ItemMaintenance,
): Promise<void> {
  const itemId = relationId(doc.item)
  if (itemId === undefined) return
  await assertNoOverAllocation(req.payload, req, [itemId], doc.startDate, doc.endDate)
}

const firstValues = (rows: Record<string, unknown>[], key: string, limit = 5): string => {
  const values = rows.map((r) => String(r[key]))
  return values.length > limit
    ? `${values.slice(0, limit).join(', ')} and ${values.length - limit} more`
    : values.join(', ')
}

/**
 * Items referenced by any booking (any status: lines are invoice history), any bundle-content
 * snapshot or any bundle can't be hard-deleted. Their foreign keys are `ON DELETE SET NULL`,
 * so a delete would silently drop reservations, break bookings and shrink bundles.
 * Archive the item instead.
 */
export async function assertItemDeletable(req: PayloadRequest, itemId: number): Promise<void> {
  const db = await requireTransactionDb(req.payload, req)
  // Sequential: both queries run on the delete's single transaction connection.
  const bookings = await db.execute(sql`
      SELECT DISTINCT b.booking_number
      FROM bookings b
      JOIN bookings_line_items li ON li._parent_id = b.id
      WHERE li.item_id = ${itemId}
         OR EXISTS (
           SELECT 1 FROM bookings_line_items_bundle_components_snapshot cs
           WHERE cs._parent_id = li.id AND cs.item_id = ${itemId})
      ORDER BY b.booking_number
    `)
  const bundles = await db.execute(sql`
      SELECT DISTINCT bu.sku
      FROM bundles bu
      JOIN bundles_bundle_items bi ON bi._parent_id = bu.id
      WHERE bi.item_id = ${itemId}
      ORDER BY bu.sku
    `)
  const reasons = [
    bookings.rows.length > 0
      ? `used by bookings ${firstValues(bookings.rows, 'booking_number')}`
      : '',
    bundles.rows.length > 0 ? `part of bundles ${firstValues(bundles.rows, 'sku')}` : '',
  ].filter(Boolean)
  if (reasons.length > 0) {
    throw new APIError(
      `This item can't be deleted: it is ${reasons.join(' and ')}. Archive it instead.`,
      409,
      undefined,
      true,
    )
  }
}

/**
 * Bundles referenced by any booking line can't be hard-deleted (the line's `bundle_id` would
 * be nulled, breaking the booking). Deactivate the bundle instead.
 */
export async function assertBundleDeletable(req: PayloadRequest, bundleId: number): Promise<void> {
  const db = await requireTransactionDb(req.payload, req)
  const result = await db.execute(sql`
    SELECT DISTINCT b.booking_number
    FROM bookings b
    JOIN bookings_line_items li ON li._parent_id = b.id
    WHERE li.bundle_id = ${bundleId}
    ORDER BY b.booking_number
  `)
  if (result.rows.length > 0) {
    throw new APIError(
      `This bundle can't be deleted: it is used by bookings ${firstValues(result.rows, 'booking_number')}. Deactivate it instead.`,
      409,
      undefined,
      true,
    )
  }
}

/**
 * Booking business rules (CLAUDE.md Core Domain Rules 2, 3 and 5):
 * - buffer (blocked) dates around each event,
 * - per-line price snapshots and totals,
 * - status-transition RBAC,
 * - availability validation under a PostgreSQL advisory lock inside the write transaction.
 *
 * Collection hooks in `src/collections/bookings.ts` are thin wrappers around these.
 */
import {
  APIError,
  createLocalReq,
  ValidationError,
  type Payload,
  type PayloadRequest,
  type TypedUser,
} from 'payload'
import { sql } from '@payloadcms/db-postgres'

import type { PermissionAction } from '@/access/permissions'
import {
  isSuperAdminRequest,
  resolveRole,
  roleHasPermission,
  type PermissionRequest,
} from '@/access/roles'
import { addDays, diffDays, toDay, toDayNoonISO } from '@/lib/dates'
import { requireTransactionDb } from '@/lib/db'
import { relationId } from '@/lib/relations'
import type { Booking } from '@/payload-types'
import {
  checkItemsAvailability,
  getBundleContents,
  RESERVING_STATUSES,
  type RequestedLine,
} from './availability'
import { lockBooking, lockBookingNumber, lockItems } from './locks'
import { bookingTotals, lineTotal, rentalDays } from './pricing'

export type BookingStatus = Booking['status']
export type BookingLine = NonNullable<Booking['lineItems']>[number]
type ComponentSnapshot = NonNullable<BookingLine['bundleComponentsSnapshot']>
type BookingInput = Partial<Booking>

export const BOOKING_STATUSES = [
  'quote',
  'confirmed',
  'dispatched',
  'returned',
  'cancelled',
] as const satisfies readonly BookingStatus[]

export const isReservingStatus = (status: unknown): boolean =>
  (RESERVING_STATUSES as readonly unknown[]).includes(status)

/* ───────────────────────────── booking number ───────────────────────────── */

/** Next `ORD-YYYY-NNNN` for the current year, serialized by an advisory lock. */
export async function generateBookingNumber(
  payload: Payload,
  req: PayloadRequest,
): Promise<string> {
  const db = await requireTransactionDb(payload, req)
  await lockBookingNumber(db)
  const year = new Date().getUTCFullYear()
  const prefix = `ORD-${year}-`
  const result = await db.execute(sql`
    SELECT COALESCE(MAX(SUBSTRING(booking_number FROM ${`^${prefix}(\\d+)$`})::int), 0) AS max
    FROM bookings
    WHERE booking_number LIKE ${`${prefix}%`}
  `)
  const max = Number(result.rows[0]?.max ?? 0)
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

/* ───────────────────────────── buffer dates ───────────────────────────── */

/**
 * Resolves the blocked (buffer) window around the event.
 *
 * - Missing or cleared → default: 1 day before / after the event (transit & cleaning).
 * - Supplied on create, or changed on update → kept as a manual override.
 * - Unchanged on update → kept; if the event moved, shifted by the same number of days so a
 *   widened buffer keeps its length. Unrelated saves (e.g. a status change) never reset it.
 */
export function computeBlockedDates(
  data: BookingInput,
  originalDoc?: BookingInput,
): { blockedStartDate: string; blockedEndDate: string } | null {
  if (!data.eventStartDate || !data.eventEndDate) return null
  const eventStart = toDay(data.eventStartDate)
  const eventEnd = toDay(data.eventEndDate)

  const resolve = (
    value: string | null | undefined,
    original: string | null | undefined,
    eventDay: string,
    originalEventDay: string | null | undefined,
    defaultOffset: number,
  ): string => {
    // On update an omitted value means "unchanged" (partial update).
    const supplied = value === undefined && originalDoc ? original : value
    if (!supplied) return toDayNoonISO(addDays(eventDay, defaultOffset))
    if (!originalDoc || !original || toDay(supplied) !== toDay(original)) {
      return toDayNoonISO(supplied)
    }
    const shift = originalEventDay ? diffDays(toDay(originalEventDay), eventDay) : 0
    return toDayNoonISO(addDays(toDay(original), shift))
  }

  return {
    blockedStartDate: resolve(
      data.blockedStartDate,
      originalDoc?.blockedStartDate,
      eventStart,
      originalDoc?.eventStartDate,
      -1,
    ),
    blockedEndDate: resolve(
      data.blockedEndDate,
      originalDoc?.blockedEndDate,
      eventEnd,
      originalDoc?.eventEndDate,
      1,
    ),
  }
}

/** Throws a field-level ValidationError for inconsistent event / blocked dates. */
export function assertValidDates(data: BookingInput): void {
  const errors: { path: string; message: string }[] = []
  const { eventStartDate, eventEndDate, blockedStartDate, blockedEndDate } = data
  if (eventStartDate && eventEndDate && toDay(eventEndDate) < toDay(eventStartDate)) {
    errors.push({ path: 'eventEndDate', message: 'Event end must be on or after event start.' })
  }
  if (blockedStartDate && eventStartDate && toDay(blockedStartDate) > toDay(eventStartDate)) {
    errors.push({
      path: 'blockedStartDate',
      message: 'Blocked start must be on or before event start.',
    })
  }
  if (blockedEndDate && eventEndDate && toDay(blockedEndDate) < toDay(eventEndDate)) {
    errors.push({ path: 'blockedEndDate', message: 'Blocked end must be on or after event end.' })
  }
  if (errors.length > 0) throw new ValidationError({ collection: 'bookings', errors })
}

/* ───────────────────────────── pricing ───────────────────────────── */

const lineTargetId = (line: BookingLine): number | undefined =>
  relationId(line.lineType === 'bundle' ? line.bundle : line.item)

/**
 * Pairs each incoming line with the stored line it continues, if any: by row `id` first,
 * then (for lines sent without ids, e.g. API rewrites) the first unused stored row with the
 * same line type and item/bundle. Unmatched lines are new.
 *
 * Deliberate consequences:
 * - Removing a line and re-adding the same item/bundle in one save keeps the stored price
 *   (the admin UI gives re-added rows fresh ids, which then match by item). Snapshots can't
 *   be refreshed this way, by design; a price refresh needs an explicit reprice action.
 * - When several stored lines share an item, id-less rewrites pair them in order, so their
 *   snapshots may move between those rows. Totals stay correct.
 */
function matchOriginalLines(
  lines: BookingLine[],
  originalLines: BookingLine[],
): (BookingLine | undefined)[] {
  const used = new Set<number>()
  const byId = new Map(originalLines.flatMap((row, i) => (row.id ? [[row.id, i] as const] : [])))
  const matched: (BookingLine | undefined)[] = lines.map((line) => {
    const i = line.id ? byId.get(line.id) : undefined
    if (i === undefined || used.has(i)) return undefined
    used.add(i)
    return originalLines[i]
  })
  return lines.map((line, n) => {
    if (matched[n] || (line.id && byId.has(line.id))) return matched[n]
    const i = originalLines.findIndex(
      (row, j) =>
        !used.has(j) && row.lineType === line.lineType && lineTargetId(row) === lineTargetId(line),
    )
    if (i === -1) return undefined
    used.add(i)
    return originalLines[i]
  })
}

/** True when `original` is the same item/bundle as `line`, so its snapshots still apply. */
const sameTarget = (
  line: BookingLine,
  original: BookingLine | undefined,
): original is BookingLine =>
  original !== undefined &&
  original.lineType === line.lineType &&
  lineTargetId(original) === lineTargetId(line)

const toComponentSnapshot = (rows: ComponentSnapshot): ComponentSnapshot =>
  rows.flatMap((c) => {
    const item = relationId(c.item)
    return item === undefined ? [] : [{ item, quantityPerBundle: c.quantityPerBundle }]
  })

/**
 * Normalizes line items and applies price + bundle-content snapshots and totals.
 *
 * Snapshots (`unitPriceSnapshot`, `bundleComponentsSnapshot`) are never taken from the client.
 * A line that continues a stored line for the same item/bundle keeps the stored snapshots;
 * new or re-targeted lines snapshot the current catalog (`dailyRate` / `bundleDailyRate` and
 * the bundle's `bundleItems`) and must reference a non-archived item or an active bundle.
 */
export async function applyPricing(
  data: BookingInput,
  originalDoc: BookingInput | undefined,
  req: PayloadRequest,
): Promise<BookingInput> {
  const lines = data.lineItems
  if (!Array.isArray(lines) || !data.eventStartDate || !data.eventEndDate) return data

  // Validate line shape and clear the relation that doesn't match lineType.
  const errors: { path: string; message: string }[] = []
  const normalized: BookingLine[] = lines.map((line, i) => {
    const lineType = line.lineType ?? 'item'
    const next: BookingLine = {
      ...line,
      lineType,
      item: lineType === 'item' ? line.item : null,
      bundle: lineType === 'bundle' ? line.bundle : null,
    }
    if (lineTargetId(next) === undefined) {
      errors.push({
        path: `lineItems.${i}.${lineType}`,
        message: `Select a${lineType === 'item' ? 'n item' : ' bundle'} for this line.`,
      })
    }
    return next
  })
  if (errors.length > 0) throw new ValidationError({ collection: 'bookings', errors })

  const matches = matchOriginalLines(normalized, originalDoc?.lineItems ?? [])
  const keptPrice = (n: number): number | undefined => {
    const original = matches[n]
    return sameTarget(normalized[n], original) && typeof original.unitPriceSnapshot === 'number'
      ? original.unitPriceSnapshot
      : undefined
  }
  const keptComponents = (n: number): ComponentSnapshot | undefined => {
    const original = matches[n]
    const rows = sameTarget(normalized[n], original) ? original.bundleComponentsSnapshot : null
    return rows && rows.length > 0 ? toComponentSnapshot(rows) : undefined
  }

  // Fetch the catalog only for lines that need a new snapshot (or a component backfill).
  const needItems = new Set<number>()
  const needBundles = new Set<number>()
  normalized.forEach((line, n) => {
    const id = lineTargetId(line)
    if (id === undefined) return // rejected above
    if (line.lineType === 'bundle') {
      if (keptPrice(n) === undefined || keptComponents(n) === undefined) needBundles.add(id)
    } else if (keptPrice(n) === undefined) {
      needItems.add(id)
    }
  })
  // Sequential: both finds share the write's transaction connection.
  const items = needItems.size
    ? await req.payload.find({
        collection: 'items',
        where: { id: { in: [...needItems] } },
        depth: 0,
        pagination: false,
        select: { name: true, dailyRate: true, isArchived: true },
        req,
      })
    : null
  const bundles = needBundles.size
    ? await req.payload.find({
        collection: 'bundles',
        where: { id: { in: [...needBundles] } },
        depth: 0,
        pagination: false,
        select: { name: true, bundleDailyRate: true, isActive: true, bundleItems: true },
        req,
      })
    : null
  const itemById = new Map(items?.docs.map((d) => [d.id, d]) ?? [])
  const bundleById = new Map(bundles?.docs.map((d) => [d.id, d]) ?? [])

  const days = rentalDays(toDay(data.eventStartDate), toDay(data.eventEndDate))
  const priced = normalized.map((line, n): BookingLine => {
    const id = lineTargetId(line)
    const path = `lineItems.${n}.${line.lineType}`
    const fail = (message: string): BookingLine => {
      errors.push({ path, message })
      return line
    }
    if (id === undefined) return fail('Select an item or bundle for this line.')
    const kept = keptPrice(n)

    if (line.lineType === 'bundle') {
      const bundle = bundleById.get(id)
      const unitPriceSnapshot = kept ?? bundle?.bundleDailyRate
      const components =
        keptComponents(n) ?? (bundle ? toComponentSnapshot(bundle.bundleItems) : undefined)
      if (unitPriceSnapshot === undefined || components === undefined) {
        return fail('The selected bundle no longer exists.')
      }
      // An empty snapshot would read as "no snapshot" and follow the live bundle contents.
      if (components.length === 0) {
        return fail(`"${bundle?.name ?? 'This bundle'}" has no items and can't be booked.`)
      }
      if (kept === undefined && bundle?.isActive === false) {
        return fail(`"${bundle.name}" is inactive and can't be added to a booking.`)
      }
      return {
        ...line,
        unitPriceSnapshot,
        lineTotal: lineTotal(line.quantity, unitPriceSnapshot, days),
        bundleComponentsSnapshot: components,
      }
    }

    let unitPriceSnapshot = kept
    if (unitPriceSnapshot === undefined) {
      const item = itemById.get(id)
      if (!item) return fail('The selected item no longer exists.')
      if (item.isArchived)
        return fail(`"${item.name}" is archived and can't be added to a booking.`)
      unitPriceSnapshot = item.dailyRate
    }
    return {
      ...line,
      unitPriceSnapshot,
      lineTotal: lineTotal(line.quantity, unitPriceSnapshot, days),
      bundleComponentsSnapshot: [],
    }
  })
  if (errors.length > 0) throw new ValidationError({ collection: 'bookings', errors })

  const { subtotal, totalAmount } = bookingTotals(
    priced.map((l) => l.lineTotal ?? 0),
    data.securityDeposit ?? 0,
  )
  return { ...data, lineItems: priced, subtotal, totalAmount }
}

/* ───────────────────────────── status transitions ───────────────────────────── */

/**
 * Permission required for each `from → to` transition (same-status saves are always allowed).
 * Anything not listed (e.g. cancelling a confirmed booking) is Super Admin only.
 */
const TRANSITION_PERMISSIONS: Partial<
  Record<BookingStatus, Partial<Record<BookingStatus, PermissionAction<'bookings'>>>>
> = {
  quote: { confirmed: 'canConfirmBooking', cancelled: 'canEditQuoteDetails' },
  confirmed: { dispatched: 'canManageDispatch' },
  dispatched: { returned: 'canManageDispatch' },
}

/** Permissions needed to create a booking directly in each status (besides `canCreate`). */
const CREATE_PERMISSIONS: Partial<Record<BookingStatus, PermissionAction<'bookings'>[]>> = {
  quote: [],
  confirmed: ['canConfirmBooking'],
}

/**
 * Enforces status-transition RBAC from the acting user's role permissions. Super Admin and
 * trusted server code (no user) may make any transition; collection access already limits
 * which bookings each role can update.
 */
export async function assertStatusTransition(args: {
  req: PermissionRequest
  operation: 'create' | 'update'
  from: BookingStatus | undefined
  to: BookingStatus
}): Promise<void> {
  const { req, operation, from, to } = args
  if (!req.user || (await isSuperAdminRequest(req))) return
  const role = await resolveRole(req)
  const allowed = (action: PermissionAction<'bookings'>) =>
    roleHasPermission(role, 'bookings', action)

  if (operation === 'create') {
    const required = CREATE_PERMISSIONS[to]
    if (required && allowed('canCreate') && required.every(allowed)) return
    throw new APIError(`You cannot create a booking with status "${to}".`, 403, undefined, true)
  }

  if (from === to) return
  const required = from ? TRANSITION_PERMISSIONS[from]?.[to] : undefined
  if (required && allowed(required)) return
  throw new APIError(`You cannot change a booking from "${from}" to "${to}".`, 403, undefined, true)
}

/* ───────────────────────────── availability ───────────────────────────── */

/**
 * Demand for a booking's lines. Bundle lines are exploded with their snapshotted contents;
 * a bundle line without a snapshot falls back to the bundle's current contents.
 */
const toRequestedLines = (lines: BookingLine[] | null | undefined): RequestedLine[] =>
  (lines ?? []).flatMap((line): RequestedLine[] => {
    const id = lineTargetId(line)
    if (id === undefined || !(line.quantity > 0)) return []
    if (line.lineType !== 'bundle') return [{ itemId: id, quantity: line.quantity }]
    const components = (line.bundleComponentsSnapshot ?? []).flatMap((c) => {
      const itemId = relationId(c.item)
      return itemId === undefined ? [] : [{ itemId, quantity: line.quantity * c.quantityPerBundle }]
    })
    return components.length > 0 ? components : [{ bundleId: id, quantity: line.quantity }]
  })

const demandKey = (data: BookingInput): string =>
  JSON.stringify([
    data.blockedStartDate ? toDay(data.blockedStartDate) : null,
    data.blockedEndDate ? toDay(data.blockedEndDate) : null,
    toRequestedLines(data.lineItems)
      .map((l) => `${l.bundleId ? 'b' : 'i'}:${l.bundleId ?? l.itemId}:${l.quantity}`)
      .sort(),
  ])

/**
 * True when a write needs a stock check: the booking ends up reserving stock and either
 * starts reserving now (create, or quote/cancelled/returned → confirmed/dispatched) or its
 * reserved demand (lines or blocked dates) changed.
 */
export function needsAvailabilityCheck(data: BookingInput, originalDoc?: BookingInput): boolean {
  if (!isReservingStatus(data.status)) return false
  if (!originalDoc || !isReservingStatus(originalDoc.status)) return true
  return demandKey(data) !== demandKey(originalDoc)
}

/**
 * Validates that a booking's lines fit in stock across its blocked dates.
 *
 * MUST run inside the write transaction (`req.transactionID`): it first takes transaction-scoped
 * advisory locks on every item the booking needs, so a concurrent write touching any of the
 * same items (another confirmation, a stock reduction, a maintenance holdback) blocks until
 * this transaction ends and then sees its rows. Bookings for unrelated items don't wait.
 * Throws an APIError (409) listing every shortfall.
 */
export async function validateBookingAvailability(
  payload: Payload,
  bookingData: BookingInput,
  options: { req: PayloadRequest; excludeBookingId?: number },
): Promise<void> {
  const { req, excludeBookingId } = options
  const { blockedStartDate, blockedEndDate } = bookingData
  if (!blockedStartDate || !blockedEndDate) {
    throw new APIError(
      'Booking is missing blocked dates; cannot check availability.',
      400,
      undefined,
      true,
    )
  }

  const db = await requireTransactionDb(payload, req)
  // Row lock before item locks (the app-wide order, see `lockBooking`), so this update and
  // `confirmBookingWithLock` on the same booking can't deadlock.
  if (excludeBookingId !== undefined) await lockBooking(db, excludeBookingId)
  // Bundle lines saved before snapshots existed fall back to the bundle's current contents.
  // Expand them to item lines BEFORE locking, so nothing reads bundles while locks are held
  // and exactly the demanded items get locked.
  const lines = toRequestedLines(bookingData.lineItems)
  const contents = await getBundleContents(
    lines.flatMap((l) => (l.bundleId != null ? [l.bundleId] : [])),
    { payload, req },
  )
  const requested = lines.flatMap((l): { itemId: number; quantity: number }[] => {
    if (l.itemId != null) return [{ itemId: l.itemId, quantity: l.quantity }]
    if (l.bundleId == null) return []
    const parts = contents.get(l.bundleId)
    if (!parts) {
      throw new APIError(`Bundle ${l.bundleId} does not exist.`, 400, undefined, true)
    }
    return parts.map((c) => ({ itemId: c.itemId, quantity: l.quantity * c.quantityPerBundle }))
  })
  await lockItems(
    db,
    requested.map((l) => l.itemId),
  )

  const start = toDay(blockedStartDate)
  const end = toDay(blockedEndDate)
  const result = await checkItemsAvailability(start, end, requested, {
    payload,
    req,
    excludeBookingId,
  })

  if (!result.isAvailable) {
    const details = result.shortfalls
      .map(
        (s) =>
          `Insufficient stock for ${s.name}: requested ${s.requested}, only ${s.available} available between ${start} and ${end}`,
      )
      .join('; ')
    throw new APIError(details, 409, { shortfalls: result.shortfalls }, true)
  }
}

/**
 * Confirms a quote (or re-confirms a cancelled booking) in an explicit transaction:
 * BEGIN → update status (the Bookings beforeChange hook locks and checks stock) → COMMIT,
 * rolling back on any failure. Pass `user` to enforce that user's access rules.
 */
export async function confirmBookingWithLock(
  payload: Payload,
  bookingId: number,
  options: { user?: TypedUser } = {},
): Promise<Booking> {
  const { user } = options
  const transactionID = await payload.db.beginTransaction()
  if (transactionID == null) {
    throw new APIError('Database transactions are disabled; cannot confirm safely.', 500)
  }
  const req = await createLocalReq({ user }, payload)
  req.transactionID = transactionID

  try {
    // Row-lock first so the status can't change (e.g. to dispatched) between this check and
    // the update; a concurrent writer of this booking waits, and we read its committed state.
    await lockBooking(await requireTransactionDb(payload, req), bookingId)
    const current = await payload.findByID({
      collection: 'bookings',
      id: bookingId,
      depth: 0,
      req,
      user,
      overrideAccess: !user,
    })
    if (current.status === 'confirmed') {
      await payload.db.commitTransaction(transactionID)
      return current
    }
    if (current.status !== 'quote' && current.status !== 'cancelled') {
      throw new APIError(
        `Only quotes or cancelled bookings can be confirmed (status is "${current.status}").`,
        409,
        undefined,
        true,
      )
    }

    const updated = await payload.update({
      collection: 'bookings',
      id: bookingId,
      data: { status: 'confirmed' },
      depth: 0,
      req,
      user,
      overrideAccess: !user,
    })
    await payload.db.commitTransaction(transactionID)
    return updated
  } catch (error) {
    // Never let a rollback failure mask the original error.
    await payload.db.rollbackTransaction(transactionID).catch(() => undefined)
    throw error
  }
}

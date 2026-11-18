/**
 * Transaction-scoped PostgreSQL advisory locks. Each lock is held until the surrounding
 * transaction commits or rolls back, which serializes check-then-write sequences across
 * concurrent requests (CLAUDE.md Core Domain Rule 5).
 */
import { sql } from '@payloadcms/db-postgres'
import { APIError } from 'payload'

import type { Db } from '@/lib/db'

/** Arbitrary app-specific namespaces for the two-key form `pg_advisory_xact_lock(int, int)`. */
/** Exported so tests can hold an item lock to make lock contention deterministic. */
export const ITEM_LOCK_NAMESPACE = 0x4f534549 // "OSEI": one lock per item id
const MISC_NAMESPACE = 0x4f534556 // "OSEV": singleton locks
const MISC_KEYS = { bookingNumber: 2 } as const

const DEADLOCK_DETECTED = '40P01'

const isDeadlock = (error: unknown): boolean => {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === DEADLOCK_DETECTED) return true
  }
  return false
}

/**
 * Locks every item's stock, in ascending id order, so two single-document writes can never
 * take the same locks in opposite orders.
 *
 * Writes that touch several documents in ONE transaction (e.g. a bulk `update` with `where`)
 * call this once per document, so ordering can't be guaranteed across calls. Postgres then
 * detects any deadlock and aborts one transaction; that surfaces as a retryable 409 instead
 * of a 500. Prefer per-document writes for stock-affecting changes.
 */
export async function lockItems(db: Db, itemIds: Iterable<number>): Promise<void> {
  const ids = [...new Set(itemIds)]
  if (ids.length === 0) return
  try {
    // One round trip. Postgres evaluates volatile output functions (the lock) AFTER the
    // ORDER BY sort, so locks are taken in ascending id order. Even if that ever changed, an
    // out-of-order deadlock would be detected and surface as the retryable 409 below.
    await db.execute(sql`
      SELECT pg_advisory_xact_lock(${ITEM_LOCK_NAMESPACE}::int, t.id)
      FROM unnest(ARRAY[${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}]::int[]) AS t(id)
      ORDER BY t.id
    `)
  } catch (error) {
    if (!isDeadlock(error)) throw error
    throw new APIError(
      'Another update to the same stock was in progress. Nothing was saved; please retry.',
      409,
      { retryable: true },
      true,
    )
  }
}

/**
 * Row-locks one booking (`SELECT … FOR UPDATE`) until the transaction ends, so its status
 * can't change between a check and the write that depends on it.
 *
 * Lock order across the app is: booking row → item locks → booking-number lock. Every path
 * that row-locks a booking does it before `lockItems` (see `validateBookingAvailability` and
 * `confirmBookingWithLock`), so the two can't deadlock.
 */
export async function lockBooking(db: Db, bookingId: number): Promise<void> {
  await db.execute(sql`SELECT 1 FROM bookings WHERE id = ${bookingId} FOR UPDATE`)
}

/** Serializes booking-number generation. Take it last: it is held until COMMIT. */
export async function lockBookingNumber(db: Db): Promise<void> {
  await db.execute(
    sql`SELECT pg_advisory_xact_lock(${MISC_NAMESPACE}::int, ${MISC_KEYS.bookingNumber}::int)`,
  )
}

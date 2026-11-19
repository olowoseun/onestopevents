/**
 * Public quote requests from the storefront (Milestone 5).
 *
 * An anonymous visitor submits contact details, event dates and a cart; this creates (or
 * reuses) a Customer and a Booking in `quote` status. The Bookings hooks assign the booking
 * number, buffer dates, price snapshots and totals, exactly as for staff-created quotes.
 *
 * Quotes never reserve stock (CLAUDE.md Rule 1), so the availability check here is advisory:
 * it tells the visitor now if something sold out while they browsed. Confirmation later runs
 * the authoritative transactional check.
 */
import { APIError, createLocalReq, ValidationError, type Payload } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import { toDay, toDayNoonISO } from '@/lib/dates'
import { getDb } from '@/lib/db'
import { num, rows, str } from '@/lib/sql'
import type { Booking, Customer } from '@/payload-types'
import {
  checkItemsAvailability,
  toPublicCheck,
  type RequestedLine,
  type Shortfall,
} from './availability'
import { computeBlockedDates } from './bookings'
import { rentalDays } from './pricing'

export type QuoteLine = { lineType: 'item' | 'bundle'; id: number; quantity: number }

export type QuoteRequest = {
  fullName: string
  companyName?: string
  /** Already trimmed and lowercased by the caller's validation. */
  email: string
  phone: string
  deliveryAddress: string
  notes?: string
  /** `YYYY-MM-DD` */
  eventStartDate: string
  /** `YYYY-MM-DD` */
  eventEndDate: string
  lines: QuoteLine[]
}

export type QuoteSuccess = {
  success: true
  bookingNumber: string
  subtotal: number
  totalAmount: number
  rentalDays: number
}

export type QuoteFailure = {
  success: false
  error: string
  /** Per-item shortfalls when stock ran out for the dates (public-safe names). */
  shortfalls?: Shortfall[]
  /** Validation messages keyed by field path. */
  fieldErrors?: Record<string, string[]>
}

export type QuoteResult = QuoteSuccess | QuoteFailure

type ExistingCustomer = Pick<Customer, 'id' | 'fullName' | 'companyName' | 'phone'>

/** Oldest customer with this email, case-insensitively (older rows may be mixed case). */
const findCustomerByEmail = async (
  payload: Payload,
  req: Parameters<typeof getDb>[1],
  email: string,
): Promise<ExistingCustomer | null> => {
  const [row] = await rows(
    await getDb(payload, req),
    sql`
      SELECT id, full_name, company_name, phone
      FROM customers
      WHERE lower(email) = ${email}
      ORDER BY id
      LIMIT 1
    `,
  )
  if (!row) return null
  return {
    id: num(row.id),
    fullName: str(row.full_name),
    companyName: row.company_name == null ? null : str(row.company_name),
    phone: str(row.phone),
  }
}

/**
 * Contact details that differ from the stored customer. An anonymous form must never overwrite
 * an existing customer's record (anyone could type someone else's email), so differences are
 * recorded on the booking for staff to review instead.
 */
const contactDifferences = (stored: ExistingCustomer, request: QuoteRequest): string[] => {
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
  return [
    same(stored.fullName, request.fullName) ? null : `Name: ${request.fullName}`,
    same(stored.companyName, request.companyName) || !request.companyName
      ? null
      : `Company: ${request.companyName}`,
    same(stored.phone, request.phone) ? null : `Phone: ${request.phone}`,
  ].filter((line): line is string => line !== null)
}

const bookingNotes = (request: QuoteRequest, differences: string[]): string | undefined => {
  const parts = [
    request.notes?.trim() || null,
    differences.length > 0
      ? `Contact details submitted with this quote (differ from the customer record):\n${differences.join('\n')}`
      : null,
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join('\n\n') : undefined
}

/** Shortfalls with internal names masked for items outside the public catalog. */
const publicShortfalls = async (payload: Payload, shortfalls: Shortfall[]) => {
  const { docs } = await payload.find({
    collection: 'items',
    where: { id: { in: shortfalls.map((s) => s.itemId) } },
    depth: 0,
    pagination: false,
    select: { sku: true },
    overrideAccess: false, // the public's view: archived items are invisible
  })
  const visible = new Set(docs.map((d) => d.id))
  return toPublicCheck({ isAvailable: false, shortfalls }, visible).shortfalls
}

/** Payload reports a unique-index violation on `customers.email` as a field ValidationError. */
const isDuplicateEmail = (error: unknown): boolean =>
  error instanceof ValidationError && error.data.errors.some((e) => e.path === 'email')

/** One attempt: customer lookup/creation and booking creation in a single transaction. */
async function createQuoteOnce(payload: Payload, request: QuoteRequest): Promise<Booking> {
  const transactionID = await payload.db.beginTransaction()
  if (transactionID == null) {
    throw new APIError('Database transactions are disabled; cannot save the quote safely.', 500)
  }
  const req = await createLocalReq({}, payload)
  req.transactionID = transactionID

  try {
    const existing = await findCustomerByEmail(payload, req, request.email)
    const customerId =
      existing?.id ??
      (
        await payload.create({
          collection: 'customers',
          data: {
            fullName: request.fullName,
            companyName: request.companyName || undefined,
            email: request.email,
            phone: request.phone,
          },
          overrideAccess: true, // public visitors can't create customers themselves
          depth: 0,
          req,
        })
      ).id

    const eventStartDate = toDayNoonISO(request.eventStartDate)
    const eventEndDate = toDayNoonISO(request.eventEndDate)
    const blocked = computeBlockedDates({ eventStartDate, eventEndDate })
    if (!blocked) throw new APIError('Invalid event dates.', 400, undefined, true)

    const booking = await payload.create({
      collection: 'bookings',
      data: {
        customer: customerId,
        status: 'quote',
        eventStartDate,
        eventEndDate,
        ...blocked,
        deliveryAddress: request.deliveryAddress,
        notes: bookingNotes(request, existing ? contactDifferences(existing, request) : []),
        lineItems: request.lines.map((line) =>
          line.lineType === 'bundle'
            ? { lineType: 'bundle' as const, bundle: line.id, quantity: line.quantity }
            : { lineType: 'item' as const, item: line.id, quantity: line.quantity },
        ),
      },
      overrideAccess: true, // no user: hooks treat this as trusted server code
      depth: 0,
      req,
    })
    await payload.db.commitTransaction(transactionID)
    return booking
  } catch (error) {
    await payload.db.rollbackTransaction(transactionID)
    throw error
  }
}

/**
 * Validated quote request → availability check → customer + quote booking.
 * Input must already be validated (see `src/actions/quotes.ts`).
 */
export async function submitQuote(payload: Payload, request: QuoteRequest): Promise<QuoteResult> {
  const blocked = computeBlockedDates({
    eventStartDate: toDayNoonISO(request.eventStartDate),
    eventEndDate: toDayNoonISO(request.eventEndDate),
  })
  if (!blocked) return { success: false, error: 'Please choose valid event dates.' }

  const requested: RequestedLine[] = request.lines.map((line) =>
    line.lineType === 'bundle'
      ? { bundleId: line.id, quantity: line.quantity }
      : { itemId: line.id, quantity: line.quantity },
  )

  let check
  try {
    check = await checkItemsAvailability(
      toDay(blocked.blockedStartDate),
      toDay(blocked.blockedEndDate),
      requested,
      { payload, activeBundlesOnly: true },
    )
  } catch (error) {
    // Unknown or inactive bundle, bad quantities: the visitor's cart is stale.
    if (error instanceof RangeError || error instanceof TypeError) {
      return {
        success: false,
        error: 'Some items in your quote are no longer available. Please refresh and try again.',
      }
    }
    throw error
  }

  if (!check.isAvailable) {
    return {
      success: false,
      error: 'Some items are no longer available for your dates. Please adjust your quote.',
      shortfalls: await publicShortfalls(payload, check.shortfalls),
    }
  }

  // Two first-time submissions with the same new email can race on the unique email index;
  // the loser's transaction rolls back and the retry finds the winner's customer.
  let booking: Booking
  try {
    booking = await createQuoteOnce(payload, request)
  } catch (error) {
    if (!isDuplicateEmail(error)) throw error
    booking = await createQuoteOnce(payload, request)
  }

  return {
    success: true,
    bookingNumber: booking.bookingNumber ?? '',
    subtotal: booking.subtotal ?? 0,
    totalAmount: booking.totalAmount ?? 0,
    rentalDays: rentalDays(request.eventStartDate, request.eventEndDate),
  }
}

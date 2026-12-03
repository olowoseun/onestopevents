/**
 * Milestone 5 — public quote requests (`submitCustomerQuote`).
 *
 * Runs the real Server Action as an anonymous visitor would: validation, the buffered
 * availability check, customer lookup/creation and the quote booking created through the
 * Bookings hooks.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { submitCustomerQuote, type SubmitCustomerQuoteInput } from '@/actions/quotes'
import { addDays, toDay } from '@/lib/dates'
import { PUBLIC_MAX_EVENT_DAYS, UNAVAILABLE_ITEM_NAME } from '@/services/availability'
import {
  createTestBooking,
  createTestBundle,
  createTestCustomer,
  createTestItem,
  getTestPayload,
  resetTestDatabase,
  testDay,
  TEST_EMAIL_DOMAIN,
} from './helpers/payload-test-env'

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

const EMAIL = `test-customer${TEST_EMAIL_DOMAIN}`

/** A valid 2-day request (12-20 … 12-21) for `lines`. */
const request = (
  lines: SubmitCustomerQuoteInput['lines'],
  overrides: Partial<SubmitCustomerQuoteInput> = {},
): SubmitCustomerQuoteInput => ({
  fullName: 'Test Customer',
  companyName: 'Test Weddings',
  email: EMAIL,
  phone: '+000 7700 900123',
  deliveryAddress: 'The Old Barn, Testville ZZ99 9ZZ',
  notes: 'Access via the side gate.',
  eventStartDate: testDay('12-20'),
  eventEndDate: testDay('12-21'),
  lines,
  ...overrides,
})

const countDocs = async (collection: 'bookings' | 'customers') =>
  (await payload.count({ collection })).totalDocs

describe('submitCustomerQuote: happy path', () => {
  it('creates a customer and a priced quote booking through the booking hooks', async () => {
    const chairs = await createTestItem({ name: 'Chiavari Chair', totalOwned: 50, dailyRate: 2.5 })
    const table = await createTestItem({ name: 'Round Table', totalOwned: 10, dailyRate: 12 })
    const set = await createTestBundle(
      [
        { item: chairs.id, quantityPerBundle: 10 },
        { item: table.id, quantityPerBundle: 1 },
      ],
      { name: 'Dinner Set', bundleDailyRate: 100 },
    )

    const result = await submitCustomerQuote(
      request([
        { lineType: 'item', id: String(chairs.id), quantity: 20 }, // 20 × 2.50 × 2 = 100
        { lineType: 'bundle', id: String(set.id), quantity: 1 }, //   1 × 100 × 2 = 200
      ]),
    )

    expect(result).toEqual({
      success: true,
      bookingNumber: expect.stringMatching(/^ORD-\d{4}-\d{4}$/),
      subtotal: 300,
      totalAmount: 300,
      rentalDays: 2,
    })
    if (!result.success) throw new Error(result.error)

    const { docs } = await payload.find({
      collection: 'bookings',
      where: { bookingNumber: { equals: result.bookingNumber } },
      depth: 1,
    })
    const [booking] = docs
    if (!booking) throw new Error('booking not created')

    expect(booking.status).toBe('quote')
    expect(booking.assignedAgent ?? null).toBeNull()
    expect(toDay(booking.eventStartDate)).toBe(testDay('12-20'))
    expect(toDay(booking.eventEndDate)).toBe(testDay('12-21'))
    expect(toDay(booking.blockedStartDate)).toBe(testDay('12-19'))
    expect(toDay(booking.blockedEndDate)).toBe(testDay('12-22'))
    expect(booking.deliveryAddress).toBe('The Old Barn, Testville ZZ99 9ZZ')
    expect(booking.notes).toBe('Access via the side gate.')
    expect(booking.lineItems.map((l) => [l.unitPriceSnapshot, l.lineTotal])).toEqual([
      [2.5, 100],
      [100, 200],
    ])
    expect(booking.totalAmount).toBe(300)

    expect(booking.customer).toMatchObject({
      fullName: 'Test Customer',
      companyName: 'Test Weddings',
      email: EMAIL,
      phone: '+000 7700 900123',
    })
  })

  it('reuses the customer for the same email (any case) without overwriting their details', async () => {
    const chairs = await createTestItem({ totalOwned: 50 })
    const line = [{ lineType: 'item' as const, id: String(chairs.id), quantity: 1 }]

    const first = await submitCustomerQuote(request(line))
    const second = await submitCustomerQuote(
      request(line, {
        email: `  TEST-Customer${TEST_EMAIL_DOMAIN.toUpperCase()} `,
        phone: '+000 117 496 0000',
      }),
    )
    expect(first.success && second.success).toBe(true)
    expect(await countDocs('customers')).toBe(1)

    const { docs } = await payload.find({ collection: 'bookings', depth: 0, sort: 'id' })
    expect(docs).toHaveLength(2)
    expect(docs[0]?.customer).toBe(docs[1]?.customer)

    const customer = await payload.findByID({
      collection: 'customers',
      id: Number(docs[0]?.customer),
    })
    expect(customer.phone).toBe('+000 7700 900123') // stored record untouched
    expect(docs[1]?.notes).toContain('Phone: +000 117 496 0000') // difference recorded for staff
  })

  it('matches an existing customer whose email was stored in mixed case', async () => {
    const existing = await createTestCustomer()
    // Simulate a row saved before emails were normalized.
    await payload.db.updateOne({
      collection: 'customers',
      id: existing.id,
      data: { email: existing.email.toUpperCase() },
    })
    const chairs = await createTestItem({ totalOwned: 50 })

    const result = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(chairs.id), quantity: 1 }], {
        email: existing.email,
        fullName: existing.fullName,
        companyName: undefined,
      }),
    )
    expect(result).toMatchObject({ success: true })
    expect(await countDocs('customers')).toBe(1)
  })
})

describe('submitCustomerQuote: availability', () => {
  it('returns shortfalls (buffer days included) and creates nothing', async () => {
    const chairs = await createTestItem({ name: 'Chiavari Chair', totalOwned: 10 })
    const customer = await createTestCustomer()
    // Event 12-23…12-24 is blocked from 12-22; the quote's buffer reaches 12-22 too.
    await createTestBooking({
      customer: customer.id,
      eventStartDate: testDay('12-23'),
      eventEndDate: testDay('12-24'),
      status: 'confirmed',
      lines: [{ lineType: 'item', item: chairs.id, quantity: 8 }],
    })
    const [bookingsBefore, customersBefore] = [
      await countDocs('bookings'),
      await countDocs('customers'),
    ]

    const result = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(chairs.id), quantity: 5 }]),
    )

    expect(result).toEqual({
      success: false,
      error: expect.any(String),
      shortfalls: [{ itemId: chairs.id, name: 'Chiavari Chair', requested: 5, available: 2 }],
    })
    expect(await countDocs('bookings')).toBe(bookingsBefore)
    expect(await countDocs('customers')).toBe(customersBefore)
  })

  it('masks archived items and rejects inactive bundles', async () => {
    const archived = await createTestItem({ name: 'Secret Prototype Tent', isArchived: true })
    const archivedResult = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(archived.id), quantity: 1 }]),
    )
    expect(archivedResult).toMatchObject({
      success: false,
      shortfalls: [{ itemId: archived.id, name: UNAVAILABLE_ITEM_NAME, available: 0 }],
    })
    expect(JSON.stringify(archivedResult)).not.toContain('Secret Prototype Tent')

    const chairs = await createTestItem({ totalOwned: 50 })
    const retired = await createTestBundle([{ item: chairs.id, quantityPerBundle: 2 }], {
      isActive: false,
    })
    const bundleResult = await submitCustomerQuote(
      request([{ lineType: 'bundle', id: String(retired.id), quantity: 1 }]),
    )
    expect(bundleResult).toMatchObject({ success: false, error: expect.any(String) })
    expect(await countDocs('bookings')).toBe(0)
  })
})

describe('submitCustomerQuote: validation', () => {
  it('rejects an end date before the start date without writing anything', async () => {
    const chairs = await createTestItem({ totalOwned: 50 })
    const result = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(chairs.id), quantity: 1 }], {
        eventStartDate: testDay('12-21'),
        eventEndDate: testDay('12-20'),
      }),
    )
    expect(result).toMatchObject({
      success: false,
      fieldErrors: { eventEndDate: [expect.stringContaining('on or after')] },
    })
    expect(await countDocs('bookings')).toBe(0)
    expect(await countDocs('customers')).toBe(0)
  })

  it.each<[string, Partial<SubmitCustomerQuoteInput>, string]>([
    [
      'a past start date',
      { eventStartDate: '2020-01-01', eventEndDate: '2020-01-02' },
      'eventStartDate',
    ],
    ['an invalid email', { email: 'not-an-email' }, 'email'],
    ['an empty cart', { lines: [] }, 'lines'],
    [
      'a zero quantity',
      { lines: [{ lineType: 'item', id: '1', quantity: 0 }] },
      'lines.0.quantity',
    ],
    [
      `a ${PUBLIC_MAX_EVENT_DAYS + 1}-day event`,
      { eventEndDate: addDays(testDay('12-20'), PUBLIC_MAX_EVENT_DAYS) },
      'eventEndDate',
    ],
  ])('rejects %s', async (_case, overrides, field) => {
    const chairs = await createTestItem({ totalOwned: 50 })
    const result = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(chairs.id), quantity: 1 }], overrides),
    )
    expect(result.success).toBe(false)
    if (result.success) return
    expect(Object.keys(result.fieldErrors ?? {})).toContain(field)
    expect(await countDocs('bookings')).toBe(0)
  })

  it('answers a filled honeypot like a success but writes nothing', async () => {
    const chairs = await createTestItem({ totalOwned: 50 })
    const result = await submitCustomerQuote(
      request([{ lineType: 'item', id: String(chairs.id), quantity: 1 }], {
        website: 'https://spam.example',
      }),
    )
    expect(result.success).toBe(true)
    expect(await countDocs('bookings')).toBe(0)
    expect(await countDocs('customers')).toBe(0)
  })
})

describe('Customers email normalization', () => {
  it('stores emails trimmed and lowercase (admin and API writes too)', async () => {
    const customer = await payload.create({
      collection: 'customers',
      data: {
        fullName: 'Case Test',
        email: `  Mixed.Case${TEST_EMAIL_DOMAIN.toUpperCase()} `,
        phone: '000',
      },
    })
    expect(customer.email).toBe(`mixed.case${TEST_EMAIL_DOMAIN}`)
  })
})

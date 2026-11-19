'use server'

import { getPayload } from 'payload'
import { z } from 'zod'

import config from '@payload-config'
import { addDays, daysInRange, toDay } from '@/lib/dates'
import { PUBLIC_MAX_EVENT_DAYS } from '@/services/availability'
import { rentalDays } from '@/services/pricing'
import { submitQuote, type QuoteResult } from '@/services/quotes'

/** Longest cart a single public quote may contain. */
const MAX_QUOTE_LINES = 50
const MAX_LINE_QUANTITY = 10_000

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((v) => {
    try {
      toDay(v)
      return true
    } catch {
      return false
    }
  }, 'Invalid calendar date')

const text = (max: number) => z.string().trim().min(1, 'Required').max(max)
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => v || undefined)

const quoteSchema = z
  .object({
    fullName: text(120),
    companyName: optionalText(120),
    email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
    phone: z
      .string()
      .trim()
      .min(6, 'Enter a valid phone number')
      .max(32)
      .regex(/^[0-9+()\-.\s]+$/, 'Enter a valid phone number'),
    deliveryAddress: text(500),
    notes: optionalText(2000),
    eventStartDate: day,
    eventEndDate: day,
    lines: z
      .array(
        z.object({
          lineType: z.enum(['item', 'bundle']),
          id: z.coerce.number().int().positive(),
          quantity: z.coerce.number().int().min(1).max(MAX_LINE_QUANTITY),
        }),
      )
      .min(1, 'Add at least one item to your quote')
      .max(MAX_QUOTE_LINES),
    /** Honeypot: a hidden field real visitors leave empty. */
    website: z.string().optional(),
  })
  .refine((v) => v.eventEndDate >= v.eventStartDate, {
    message: 'Event end date must be on or after the start date',
    path: ['eventEndDate'],
  })
  .refine((v) => v.eventStartDate >= addDays(toDay(new Date()), 1), {
    message: 'Event must start tomorrow or later',
    path: ['eventStartDate'],
  })
  .refine(
    (v) =>
      v.eventEndDate < v.eventStartDate ||
      daysInRange(v.eventStartDate, v.eventEndDate) <= PUBLIC_MAX_EVENT_DAYS,
    { message: `Events can last at most ${PUBLIC_MAX_EVENT_DAYS} days`, path: ['eventEndDate'] },
  )

export type SubmitCustomerQuoteInput = z.input<typeof quoteSchema>

/**
 * Public quote request from the storefront: validates the form and cart, checks live
 * availability for the buffered dates, then creates (or reuses) the Customer and a `quote`
 * Booking. Never throws for expected problems; returns `{ success: false, ... }` instead.
 */
export async function submitCustomerQuote(input: SubmitCustomerQuoteInput): Promise<QuoteResult> {
  const parsed = quoteSchema.safeParse(input)
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || '_'
      ;(fieldErrors[key] ??= []).push(issue.message)
    }
    return { success: false, error: 'Please check the highlighted fields.', fieldErrors }
  }

  const { website, ...request } = parsed.data
  if (website) {
    // Bot filled the honeypot: answer like a success so it learns nothing, but write nothing.
    return {
      success: true,
      bookingNumber: 'RECEIVED',
      subtotal: 0,
      totalAmount: 0,
      rentalDays: rentalDays(request.eventStartDate, request.eventEndDate),
    }
  }

  try {
    const payload = await getPayload({ config })
    return await submitQuote(payload, request)
  } catch (error) {
    console.error('submitCustomerQuote failed', error)
    return { success: false, error: 'We could not save your quote. Please try again.' }
  }
}

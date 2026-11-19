'use server'

import { headers } from 'next/headers'
import { getPayload } from 'payload'
import { z } from 'zod'

import config from '@payload-config'
import { hasRole, ROLES } from '@/access/roles'
import { daysInRange, toDay } from '@/lib/dates'
import {
  checkItemsAvailability,
  MAX_RANGE_DAYS,
  PUBLIC_MAX_RANGE_DAYS,
  toPublicCheck,
  getAvailableBundles,
  getAvailableInventory,
  type AvailabilityCheck,
  type BundleAvailability,
  type ItemAvailability,
} from '@/services/availability'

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

const id = z.coerce.number().int().positive()

const inputSchema = z
  .object({
    startDate: day,
    endDate: day,
    requestedItems: z
      .array(
        z
          .object({
            itemId: id.optional(),
            bundleId: id.optional(),
            quantity: z.coerce.number().int().min(1).max(100_000),
          })
          .refine((l) => (l.itemId == null) !== (l.bundleId == null), {
            message: 'Provide exactly one of itemId or bundleId',
          }),
      )
      .max(200)
      .optional(),
  })
  .refine((v) => v.endDate >= v.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  })
  .refine((v) => v.endDate < v.startDate || daysInRange(v.startDate, v.endDate) <= MAX_RANGE_DAYS, {
    message: `Date range cannot exceed ${MAX_RANGE_DAYS} days`,
    path: ['endDate'],
  })

export type FetchAvailabilityInput = z.input<typeof inputSchema>

/** Public view: availability only — no internal stock, reservation or maintenance counts. */
export type PublicItemAvailability = Pick<
  ItemAvailability,
  'itemId' | 'sku' | 'name' | 'categoryId' | 'availableQty'
>
export type PublicBundleAvailability = Pick<
  BundleAvailability,
  'bundleId' | 'sku' | 'name' | 'availableBundles'
>

type Ok<T> = { ok: true; startDate: string; endDate: string } & T
type Err = { ok: false; error: string; fieldErrors?: Record<string, string[]> }

export type FetchAvailabilityResult =
  | Ok<{
      view: 'staff'
      items: ItemAvailability[]
      bundles: BundleAvailability[]
      check?: AvailabilityCheck
    }>
  | Ok<{
      view: 'public'
      items: PublicItemAvailability[]
      bundles: PublicBundleAvailability[]
      check?: AvailabilityCheck
    }>
  | Err

/**
 * Live item + bundle availability for an inclusive date range, optionally checking a
 * specific set of requested lines. Callable from Server and Client Components.
 */
export async function fetchAvailabilityForDates(
  input: FetchAvailabilityInput,
): Promise<FetchAvailabilityResult> {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path.join('.') || '_'
      ;(fieldErrors[key] ??= []).push(issue.message)
    }
    return { ok: false, error: 'Invalid input', fieldErrors }
  }

  const { startDate, endDate, requestedItems } = parsed.data

  try {
    const payload = await getPayload({ config })
    const { user } = await payload.auth({ headers: await headers() })
    const isStaff = hasRole(user, ...ROLES)

    // Anonymous visitors get a shorter range (each call scans every day in it) and can't
    // query inactive bundles.
    if (!isStaff && daysInRange(startDate, endDate) > PUBLIC_MAX_RANGE_DAYS) {
      const message = `Date range cannot exceed ${PUBLIC_MAX_RANGE_DAYS} days`
      return { ok: false, error: 'Invalid input', fieldErrors: { endDate: [message] } }
    }

    const items = await getAvailableInventory(startDate, endDate, { payload })
    const [bundles, check] = await Promise.all([
      getAvailableBundles(startDate, endDate, { payload }, items),
      requestedItems?.length
        ? checkItemsAvailability(
            startDate,
            endDate,
            requestedItems,
            { payload, activeBundlesOnly: !isStaff },
            items,
          )
        : Promise.resolve(undefined),
    ])

    if (isStaff) {
      return { ok: true, view: 'staff', startDate, endDate, items, bundles, check }
    }

    return {
      ok: true,
      view: 'public',
      startDate,
      endDate,
      items: items.map(({ itemId, sku, name, categoryId, availableQty }) => ({
        itemId,
        sku,
        name,
        categoryId,
        availableQty,
      })),
      bundles: bundles.map(({ bundleId, sku, name, availableBundles }) => ({
        bundleId,
        sku,
        name,
        availableBundles,
      })),
      check: check && toPublicCheck(check, new Set(items.map((i) => i.itemId))),
    }
  } catch (error) {
    if (error instanceof RangeError) {
      return { ok: false, error: error.message }
    }
    console.error('fetchAvailabilityForDates failed', error)
    return { ok: false, error: 'Could not load availability. Please try again.' }
  }
}

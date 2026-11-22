import type { Access, CollectionConfig } from 'payload'

import { can, hasPermission, isSuperAdminRequest, writableWith } from '@/access/roles'
import { dayDateField } from '@/fields/day-date'
import { integerValidate } from '@/fields/integer'
import type { Booking } from '@/payload-types'
import {
  applyPricing,
  assertStatusTransition,
  assertValidDates,
  computeBlockedDates,
  generateBookingNumber,
  needsAvailabilityCheck,
  validateBookingAvailability,
} from '@/services/bookings'

/**
 * Row-level update access, from the role's `bookings` permissions:
 * - Super Admin: any booking
 * - `canEditQuoteDetails`: bookings currently `quote` or `confirmed`
 * - `canConfirmBooking`: bookings currently `quote` (to confirm them)
 * - `canManageDispatch`: bookings currently `confirmed` or `dispatched` (to move them along)
 * Allowed status transitions are enforced in `assertStatusTransition`.
 */
const canUpdateBooking: Access = async ({ req }) => {
  if (await isSuperAdminRequest(req)) return true
  const statuses = new Set<Booking['status']>()
  if (await hasPermission(req, 'bookings', 'canEditQuoteDetails')) {
    statuses.add('quote').add('confirmed')
  }
  if (await hasPermission(req, 'bookings', 'canConfirmBooking')) statuses.add('quote')
  if (await hasPermission(req, 'bookings', 'canManageDispatch')) {
    statuses.add('confirmed').add('dispatched')
  }
  return statuses.size > 0 ? { status: { in: [...statuses] } } : false
}

/** Super Admin may hard-delete any booking; `bookings.canDelete` allows deleting quotes only. */
const canDeleteBooking: Access = async ({ req }) => {
  if (await isSuperAdminRequest(req)) return true
  if (await hasPermission(req, 'bookings', 'canDelete')) return { status: { equals: 'quote' } }
  return false
}

/** Quote details: set by whoever creates the booking, edited later with `canEditQuoteDetails`. */
const quoteDetailsAccess = writableWith(['bookings', 'canCreate'], ['bookings', 'canEditQuoteDetails'])

/** Computed by hooks; always set before validation, so skip client-side "required" checks. */
const computedRequired = { required: true, validate: () => true as const }

export const Bookings: CollectionConfig = {
  slug: 'bookings',
  admin: {
    useAsTitle: 'bookingNumber',
    defaultColumns: [
      'bookingNumber',
      'customer',
      'status',
      'eventStartDate',
      'eventEndDate',
      'totalAmount',
    ],
    group: 'Sales',
  },
  access: {
    read: can(['bookings', 'canRead']),
    create: can(['bookings', 'canCreate']),
    update: canUpdateBooking,
    delete: canDeleteBooking,
  },
  hooks: {
    beforeValidate: [
      async ({ data, operation, originalDoc, req }) => {
        if (!data) return data
        const original = operation === 'update' ? (originalDoc as Booking | undefined) : undefined
        let next: Partial<Booking> = { ...data }

        await assertStatusTransition({
          req,
          operation: operation === 'create' ? 'create' : 'update',
          from: original?.status,
          to: next.status ?? 'quote',
        })

        const blocked = computeBlockedDates(next, original)
        if (blocked) next = { ...next, ...blocked }
        assertValidDates(next)

        next = await applyPricing(next, original, req)
        return next
      },
    ],
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        const original = operation === 'update' ? (originalDoc as Booking | undefined) : undefined

        if (operation === 'create') {
          if (!data.assignedAgent && req.user) data.assignedAgent = req.user.id
        } else if (original?.bookingNumber) {
          // Booking numbers are server-assigned once and never change.
          data.bookingNumber = original.bookingNumber
        }

        if (needsAvailabilityCheck(data, original)) {
          // Locks the booked items + checks stock inside this write's transaction.
          await validateBookingAvailability(req.payload, data, {
            req,
            excludeBookingId: original?.id,
          })
        }

        // Last step before the insert (client values are overwritten). The number lock is
        // held until COMMIT, so it's taken after the item locks and stock check: otherwise
        // every create would queue behind any other create's item-lock wait.
        if (operation === 'create') {
          data.bookingNumber = await generateBookingNumber(req.payload, req)
        }
        return data
      },
    ],
  },
  fields: [
    {
      name: 'bookingNumber',
      type: 'text',
      unique: true,
      index: true,
      // Cleared on duplicate (returning undefined would keep the copied value); a new number
      // is always assigned on create anyway.
      hooks: { beforeDuplicate: [() => null] },
      admin: { readOnly: true, position: 'sidebar', description: 'Assigned automatically.' },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'quote',
      index: true,
      options: [
        { label: 'Quote', value: 'quote' },
        { label: 'Confirmed', value: 'confirmed' },
        { label: 'Dispatched', value: 'dispatched' },
        { label: 'Returned', value: 'returned' },
        { label: 'Cancelled', value: 'cancelled' },
      ],
      // A duplicated booking always starts as a fresh quote.
      hooks: { beforeDuplicate: [() => 'quote'] },
      admin: { position: 'sidebar' },
    },
    {
      name: 'assignedAgent',
      type: 'relationship',
      relationTo: 'users',
      access: quoteDetailsAccess,
      admin: { position: 'sidebar', description: 'Defaults to the staff member who created it.' },
    },
    {
      name: 'customer',
      type: 'relationship',
      relationTo: 'customers',
      required: true,
      index: true,
      access: quoteDetailsAccess,
    },
    {
      type: 'row',
      fields: [
        // Indexed for the dashboard's date filters (MTD revenue, quotes, logistics).
        dayDateField('eventStartDate', {
          required: true,
          index: true,
          access: quoteDetailsAccess,
        }),
        dayDateField('eventEndDate', { required: true, index: true, access: quoteDetailsAccess }),
      ],
    },
    {
      type: 'row',
      fields: [
        dayDateField('blockedStartDate', {
          ...computedRequired,
          index: true,
          access: quoteDetailsAccess,
          admin: { description: 'Defaults to 1 day before the event (transit). Edit to override.' },
        }),
        dayDateField('blockedEndDate', {
          ...computedRequired,
          index: true,
          access: quoteDetailsAccess,
          admin: { description: 'Defaults to 1 day after the event (cleaning). Edit to override.' },
        }),
      ],
    },
    { name: 'deliveryAddress', type: 'textarea', access: quoteDetailsAccess },
    {
      name: 'lineItems',
      type: 'array',
      required: true,
      minRows: 1,
      access: quoteDetailsAccess,
      labels: { singular: 'Line Item', plural: 'Line Items' },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'lineType',
              type: 'select',
              required: true,
              defaultValue: 'item',
              options: [
                { label: 'Item', value: 'item' },
                { label: 'Bundle', value: 'bundle' },
              ],
            },
            {
              name: 'item',
              type: 'relationship',
              relationTo: 'items',
              admin: { condition: (_, siblingData) => siblingData?.lineType !== 'bundle' },
            },
            {
              name: 'bundle',
              type: 'relationship',
              relationTo: 'bundles',
              admin: { condition: (_, siblingData) => siblingData?.lineType === 'bundle' },
            },
            {
              name: 'quantity',
              type: 'number',
              required: true,
              min: 1,
              validate: integerValidate,
            },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'unitPriceSnapshot',
              type: 'number',
              min: 0,
              admin: {
                readOnly: true,
                description: 'Daily rate captured when the line was added.',
              },
            },
            {
              name: 'lineTotal',
              type: 'number',
              min: 0,
              admin: { readOnly: true, description: 'Quantity × unit price × rental days.' },
            },
          ],
        },
        {
          // Bundle contents captured when the line was added, so later bundle edits never
          // change what an existing booking reserves. Always set server-side.
          name: 'bundleComponentsSnapshot',
          type: 'array',
          labels: { singular: 'Component', plural: 'Bundle Contents (snapshot)' },
          admin: {
            readOnly: true,
            initCollapsed: true,
            condition: (_, siblingData) => siblingData?.lineType === 'bundle',
          },
          fields: [
            {
              type: 'row',
              fields: [
                { name: 'item', type: 'relationship', relationTo: 'items', required: true },
                {
                  name: 'quantityPerBundle',
                  type: 'number',
                  required: true,
                  min: 1,
                  validate: integerValidate,
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        { name: 'subtotal', type: 'number', min: 0, admin: { readOnly: true } },
        {
          name: 'securityDeposit',
          type: 'number',
          min: 0,
          defaultValue: 0,
          access: quoteDetailsAccess,
        },
        { name: 'totalAmount', type: 'number', min: 0, admin: { readOnly: true } },
      ],
    },
    {
      // Deliberately writable by every staff role that can update the booking, including
      // dispatch-only roles (dispatch/return notes such as access codes or damage).
      name: 'notes',
      type: 'textarea',
    },
    {
      // Idempotency key for the seed script. Requests that enforce access can only set it on
      // create without a user and can never change it; trusted server code using
      // `overrideAccess: true` (the Local API default) bypasses field access and can.
      name: 'seedKey',
      type: 'text',
      unique: true,
      index: true,
      access: { create: ({ req }) => !req.user, update: () => false },
      // Must be cleared on duplicate: it's unique.
      hooks: { beforeDuplicate: [() => null] },
      admin: { hidden: true },
    },
  ],
}

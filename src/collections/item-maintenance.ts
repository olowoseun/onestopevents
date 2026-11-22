import { ValidationError, type CollectionConfig } from 'payload'

import { can } from '@/access/roles'
import { dayDateField } from '@/fields/day-date'
import { integerValidate } from '@/fields/integer'
import { toDay } from '@/lib/dates'
import { relationId } from '@/lib/relations'
import type { ItemMaintenance as ItemMaintenanceDoc } from '@/payload-types'
import {
  assertStockCoversMaintenance,
  lockStock,
  maintenanceReducesStock,
} from '@/services/inventory'

/**
 * Maintenance holdbacks. Unresolved records overlapping a date range reduce availability
 * (see CLAUDE.md Core Domain Rule 1 and `src/services/availability.ts`).
 * They never modify `items.totalOwned`.
 */
export const ItemMaintenance: CollectionConfig = {
  slug: 'item-maintenance',
  labels: { singular: 'Maintenance Record', plural: 'Item Maintenance' },
  admin: {
    defaultColumns: ['item', 'quantity', 'reason', 'startDate', 'endDate', 'isResolved'],
    group: 'Inventory',
  },
  access: {
    read: can(['maintenance', 'canRead']),
    create: can(['maintenance', 'canCreate']),
    update: can(['maintenance', 'canUpdate']),
    delete: can(['maintenance', 'canDelete']),
  },
  hooks: {
    beforeValidate: [
      async ({ data, originalDoc, req }) => {
        // On update `data` may be partial; validate against the merged result.
        const merged: Partial<ItemMaintenanceDoc> = { ...originalDoc, ...data }
        const errors: { path: string; message: string }[] = []

        if (merged.startDate && merged.endDate && toDay(merged.endDate) < toDay(merged.startDate)) {
          errors.push({ path: 'endDate', message: 'End date must be on or after the start date.' })
        }

        const itemId = relationId(merged.item)
        if (itemId !== undefined && typeof merged.quantity === 'number') {
          // disableErrors: null only when the item doesn't exist; real DB errors still throw.
          const item = await req.payload.findByID({
            collection: 'items',
            id: itemId,
            depth: 0,
            req,
            disableErrors: true,
          })
          if (!item) {
            errors.push({ path: 'item', message: 'Selected item does not exist.' })
          } else if (merged.quantity > item.totalOwned) {
            errors.push({
              path: 'quantity',
              message: `Quantity (${merged.quantity}) exceeds total owned for "${item.name}" (${item.totalOwned}).`,
            })
          }
        }

        if (errors.length > 0) throw new ValidationError({ collection: 'item-maintenance', errors })
        return data
      },
    ],
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        // Always attribute new records to the signed-in user (prevents spoofing reportedBy).
        if (operation === 'create' && req.user) data.reportedBy = req.user.id

        // Holdbacks that take stock away must not over-allocate confirmed bookings: lock the
        // item now (same locks as booking confirmation), re-check after the write.
        const original = operation === 'update' ? (originalDoc as ItemMaintenanceDoc) : undefined
        const itemId = relationId(data.item ?? original?.item)
        if (itemId !== undefined && maintenanceReducesStock(data, original)) {
          await lockStock(req, [itemId])
        }

        const isResolved: unknown = data.isResolved ?? originalDoc?.isResolved
        if (isResolved === true) {
          if (originalDoc?.isResolved !== true || !originalDoc?.resolvedAt) {
            data.resolvedAt = new Date().toISOString()
          }
        } else {
          data.resolvedAt = null
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc, operation, previousDoc, req }) => {
        // Same condition as beforeChange, re-derived from the written row (no shared state,
        // so parallel writes on one request can't skip each other's check). Throwing a 409
        // here rolls the whole write back.
        const previous = operation === 'update' ? previousDoc : undefined
        if (maintenanceReducesStock(doc, previous)) await assertStockCoversMaintenance(req, doc)
        return doc
      },
    ],
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'item', type: 'relationship', relationTo: 'items', required: true, index: true },
        { name: 'quantity', type: 'number', required: true, min: 1, validate: integerValidate },
        {
          name: 'reason',
          type: 'select',
          required: true,
          options: [
            { label: 'Damaged', value: 'damaged' },
            { label: 'Cleaning', value: 'cleaning' },
            { label: 'Lost', value: 'lost' },
            { label: 'Repair', value: 'repair' },
          ],
        },
      ],
    },
    {
      type: 'row',
      fields: [
        dayDateField('startDate', { required: true, index: true }),
        dayDateField('endDate', { required: true, index: true }),
      ],
    },
    { name: 'notes', type: 'textarea' },
    {
      name: 'isResolved',
      type: 'checkbox',
      defaultValue: false,
      index: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'resolvedAt',
      type: 'date',
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Set automatically when marked resolved.',
      },
    },
    {
      name: 'reportedBy',
      type: 'relationship',
      relationTo: 'users',
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'Set automatically to the user who created the record.',
      },
    },
  ],
}

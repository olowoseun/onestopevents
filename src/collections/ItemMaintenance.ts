import { ValidationError, type CollectionConfig, type FieldHook } from 'payload'

import { isAuthenticated, isSuperAdmin, isWarehouseOrAdmin } from '@/access/roles'
import { toDay, toDayNoonISO } from '@/lib/dates'
import type { ItemMaintenance as ItemMaintenanceDoc } from '@/payload-types'

/** Store day-only dates as 12:00 UTC, matching the admin `dayOnly` picker. */
const normalizeDay: FieldHook = ({ value }) =>
  typeof value === 'string' || value instanceof Date ? toDayNoonISO(value) : value

const relationId = (value: unknown): number | string | undefined => {
  if (typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && 'id' in value) {
    const { id } = value
    if (typeof id === 'number' || typeof id === 'string') return id
  }
  return undefined
}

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
    read: isAuthenticated,
    create: isWarehouseOrAdmin,
    update: isWarehouseOrAdmin,
    delete: isSuperAdmin,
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
          const item = await req.payload
            .findByID({ collection: 'items', id: itemId, depth: 0, req })
            .catch(() => null)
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
      ({ data, operation, originalDoc, req }) => {
        // Always attribute new records to the signed-in user (prevents spoofing reportedBy).
        if (operation === 'create' && req.user) data.reportedBy = req.user.id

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
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'item', type: 'relationship', relationTo: 'items', required: true, index: true },
        { name: 'quantity', type: 'number', required: true, min: 1 },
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
        {
          name: 'startDate',
          type: 'date',
          required: true,
          index: true,
          admin: { date: { pickerAppearance: 'dayOnly', displayFormat: 'd MMM yyyy' } },
          hooks: { beforeValidate: [normalizeDay] },
        },
        {
          name: 'endDate',
          type: 'date',
          required: true,
          index: true,
          admin: { date: { pickerAppearance: 'dayOnly', displayFormat: 'd MMM yyyy' } },
          hooks: { beforeValidate: [normalizeDay] },
        },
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

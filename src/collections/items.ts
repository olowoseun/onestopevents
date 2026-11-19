import type { Access, CollectionConfig } from 'payload'

import {
  fieldIsStaff,
  hasRole,
  isSuperAdmin,
  isWarehouseOrAdmin,
  ROLES,
  superAdminWriteOnly,
  warehouseOrAdminWriteOnly,
} from '@/access/roles'
import { integerValidate } from '@/fields/integer'
import type { Item } from '@/payload-types'
import {
  assertItemDeletable,
  assertNotReservedInFuture,
  assertStockCoversFuture,
  itemArchived,
  itemStockReduced,
  lockStock,
} from '@/services/inventory'

/** Staff see everything; the public only sees non-archived items. */
const staffOrNotArchived: Access = ({ req: { user } }) => {
  if (hasRole(user, ...ROLES)) return true
  return { isArchived: { not_equals: true } }
}

/**
 * Rental items.
 *
 * `totalOwned` is the physical count owned. It must NEVER be decremented by bookings:
 * availability is calculated by date-range overlap (see CLAUDE.md, Core Domain Rule 1).
 *
 * Access: collection `update` admits super_admin + warehouse_manager, then every field is
 * write-locked to super_admin except `totalOwned`. Payload silently drops writes to fields
 * the user can't access, so a warehouse_manager can only change stock.
 */
export const Items: CollectionConfig = {
  slug: 'items',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'sku', 'category', 'totalOwned', 'dailyRate', 'isArchived'],
    group: 'Catalog',
  },
  access: {
    read: staffOrNotArchived,
    create: isSuperAdmin,
    update: isWarehouseOrAdmin,
    delete: isSuperAdmin,
  },
  hooks: {
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        // Lowering stock or archiving must not leave confirmed bookings short: lock the item
        // now (same locks as booking confirmation) and re-check in afterChange.
        const original = operation === 'update' ? (originalDoc as Item) : undefined
        if (original && (itemStockReduced(data, original) || itemArchived(data, original))) {
          await lockStock(req, [original.id])
        }
        return data
      },
    ],
    afterChange: [
      async ({ doc, operation, previousDoc, req }) => {
        // Same conditions as beforeChange, re-derived from the written row (no shared state).
        // Throwing a 409 here rolls the whole write back.
        if (operation !== 'update') return doc
        if (itemArchived(doc, previousDoc)) await assertNotReservedInFuture(req, doc.id)
        if (itemStockReduced(doc, previousDoc)) await assertStockCoversFuture(req, doc.id)
        return doc
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        // References are ON DELETE SET NULL: refuse instead of silently dropping reservations.
        await lockStock(req, [Number(id)])
        await assertItemDeletable(req, Number(id))
      },
    ],
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'sku', type: 'text', required: true, unique: true, access: superAdminWriteOnly },
        { name: 'name', type: 'text', required: true, access: superAdminWriteOnly },
      ],
    },
    {
      name: 'category',
      type: 'relationship',
      relationTo: 'categories',
      required: true,
      index: true,
      access: superAdminWriteOnly,
    },
    { name: 'description', type: 'textarea', access: superAdminWriteOnly },
    {
      name: 'totalOwned',
      type: 'number',
      required: true,
      min: 0,
      validate: integerValidate,
      // Internal stock: the public sees availability (via the availability action), not counts.
      access: { ...warehouseOrAdminWriteOnly, read: fieldIsStaff },
      admin: {
        description:
          'Physical units owned. Never adjust for bookings; availability is calculated by date.',
      },
    },
    {
      type: 'row',
      fields: [
        { name: 'dailyRate', type: 'number', required: true, min: 0, access: superAdminWriteOnly },
        { name: 'weekendRate', type: 'number', min: 0, access: superAdminWriteOnly },
        {
          name: 'replacementCost',
          type: 'number',
          required: true,
          min: 0,
          access: { ...superAdminWriteOnly, read: fieldIsStaff },
        },
      ],
    },
    { name: 'dimensions', type: 'text', access: superAdminWriteOnly },
    {
      name: 'images',
      type: 'upload',
      relationTo: 'media',
      hasMany: true,
      access: superAdminWriteOnly,
    },
    {
      name: 'isArchived',
      type: 'checkbox',
      defaultValue: false,
      index: true,
      access: superAdminWriteOnly,
      admin: { position: 'sidebar', description: 'Archived items are hidden from the public catalog.' },
    },
  ],
}

import type { Access, CollectionConfig } from 'payload'

import { can, hasPermission, writableWith } from '@/access/roles'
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

/** Roles with `items.canRead` see everything; everyone else only non-archived items. */
const readersOrNotArchived: Access = async ({ req }) => {
  if (await hasPermission(req, 'items', 'canRead')) return true
  return { isArchived: { not_equals: true } }
}

/** Item details (name, SKU, category, images…) are part of `canCreate` ("create & edit details"). */
const detailsAccess = writableWith(['items', 'canCreate'])
/** Whoever creates an item sets its initial stock/pricing; later edits need the specific permission. */
const stockAccess = writableWith(['items', 'canCreate'], ['items', 'canUpdateStock'])
const pricingAccess = writableWith(['items', 'canCreate'], ['items', 'canUpdatePricing'])
const internalRead = can(['items', 'canRead'])

/**
 * Rental items.
 *
 * `totalOwned` is the physical count owned. It must NEVER be decremented by bookings:
 * availability is calculated by date-range overlap (see CLAUDE.md, Core Domain Rule 1).
 *
 * Access (Roles permissions matrix): collection `update` admits any role that can edit details,
 * stock or pricing; field access then limits each group of fields to its permission. Payload
 * silently drops writes to fields the user can't access, so e.g. a role with only
 * `canUpdateStock` can only change `totalOwned`.
 */
export const Items: CollectionConfig = {
  slug: 'items',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'sku', 'category', 'totalOwned', 'dailyRate', 'isArchived'],
    group: 'Catalog',
  },
  access: {
    read: readersOrNotArchived,
    create: can(['items', 'canCreate']),
    update: can(['items', 'canCreate'], ['items', 'canUpdateStock'], ['items', 'canUpdatePricing']),
    delete: can(['items', 'canDelete']),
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
        { name: 'sku', type: 'text', required: true, unique: true, access: detailsAccess },
        { name: 'name', type: 'text', required: true, access: detailsAccess },
      ],
    },
    {
      name: 'category',
      type: 'relationship',
      relationTo: 'categories',
      required: true,
      index: true,
      access: detailsAccess,
    },
    { name: 'description', type: 'textarea', access: detailsAccess },
    {
      name: 'totalOwned',
      type: 'number',
      required: true,
      min: 0,
      validate: integerValidate,
      // Internal stock: the public sees availability (via the availability action), not counts.
      access: { ...stockAccess, read: internalRead },
      admin: {
        description:
          'Physical units owned. Never adjust for bookings; availability is calculated by date.',
      },
    },
    {
      type: 'row',
      fields: [
        { name: 'dailyRate', type: 'number', required: true, min: 0, access: pricingAccess },
        { name: 'weekendRate', type: 'number', min: 0, access: pricingAccess },
        {
          name: 'replacementCost',
          type: 'number',
          required: true,
          min: 0,
          access: { ...pricingAccess, read: internalRead },
        },
      ],
    },
    { name: 'dimensions', type: 'text', access: detailsAccess },
    {
      name: 'images',
      type: 'upload',
      relationTo: 'media',
      hasMany: true,
      access: detailsAccess,
    },
    {
      name: 'isArchived',
      type: 'checkbox',
      defaultValue: false,
      index: true,
      access: detailsAccess,
      admin: { position: 'sidebar', description: 'Archived items are hidden from the public catalog.' },
    },
  ],
}

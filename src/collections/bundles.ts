import type { Access, CollectionConfig } from 'payload'

import { hasRole, isSuperAdmin, ROLES, superAdminWriteOnly } from '@/access/roles'
import { integerValidate } from '@/fields/integer'
import { assertBundleDeletable } from '@/services/inventory'

/** Staff see everything; the public only sees active bundles. */
const staffOrActive: Access = ({ req: { user } }) => {
  if (hasRole(user, ...ROLES)) return true
  return { isActive: { equals: true } }
}

/**
 * Bundles hold no independent stock. Availability is bottlenecked by the lowest
 * available / quantityPerBundle ratio across `bundleItems` (CLAUDE.md, Core Domain Rule 4).
 * Booking lines snapshot a bundle's contents, so editing `bundleItems` never changes what
 * existing bookings reserve.
 */
export const Bundles: CollectionConfig = {
  slug: 'bundles',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'sku', 'bundleDailyRate', 'isActive'],
    group: 'Catalog',
  },
  access: {
    read: staffOrActive,
    create: isSuperAdmin,
    update: isSuperAdmin,
    delete: isSuperAdmin,
  },
  hooks: {
    // Booking lines reference bundles ON DELETE SET NULL: refuse instead of breaking them.
    beforeDelete: [({ id, req }) => assertBundleDeletable(req, Number(id))],
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'sku', type: 'text', required: true, unique: true },
        { name: 'name', type: 'text', required: true },
      ],
    },
    { name: 'description', type: 'textarea' },
    {
      name: 'bundleDailyRate',
      type: 'number',
      required: true,
      min: 0,
      access: superAdminWriteOnly,
    },
    {
      name: 'bundleItems',
      type: 'array',
      required: true,
      minRows: 1,
      labels: { singular: 'Bundle Item', plural: 'Bundle Items' },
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
    { name: 'images', type: 'upload', relationTo: 'media', hasMany: true },
    {
      name: 'isActive',
      type: 'checkbox',
      defaultValue: true,
      index: true,
      admin: { position: 'sidebar' },
    },
  ],
}

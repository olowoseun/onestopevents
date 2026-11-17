import type { Access, CollectionConfig } from 'payload'

import {
  hasRole,
  isSuperAdmin,
  isWarehouseOrAdmin,
  ROLES,
  superAdminWriteOnly,
  warehouseOrAdminWriteOnly,
} from '@/access/roles'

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
      access: warehouseOrAdminWriteOnly,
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
          access: superAdminWriteOnly,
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

import type { CollectionConfig } from 'payload'

import { can } from '@/access/roles'
import { assertCustomerDeletable } from '@/services/customers'

/** Access from the Roles `customers` permissions; customers with bookings can't be deleted. */
export const Customers: CollectionConfig = {
  slug: 'customers',
  admin: {
    useAsTitle: 'fullName',
    defaultColumns: ['fullName', 'companyName', 'email', 'phone'],
    group: 'Sales',
  },
  access: {
    read: can(['customers', 'canRead']),
    create: can(['customers', 'canCreate']),
    update: can(['customers', 'canUpdate']),
    delete: can(['customers', 'canDelete']),
  },
  hooks: {
    beforeDelete: [({ id, req }) => assertCustomerDeletable(req, Number(id))],
  },
  fields: [
    {
      type: 'row',
      fields: [
        { name: 'fullName', type: 'text', required: true },
        { name: 'companyName', type: 'text' },
      ],
    },
    {
      type: 'row',
      fields: [
        {
          name: 'email',
          type: 'email',
          required: true,
          unique: true,
          index: true,
          // Stored trimmed + lowercase, so uniqueness (and public quote lookups) ignore case.
          hooks: {
            beforeValidate: [
              ({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
            ],
          },
        },
        { name: 'phone', type: 'text', required: true },
      ],
    },
    { name: 'billingAddress', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
    {
      name: 'bookings',
      type: 'join',
      collection: 'bookings',
      on: 'customer',
      admin: { allowCreate: false },
    },
  ],
}

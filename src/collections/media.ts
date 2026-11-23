import type { CollectionConfig } from 'payload'

import { anyone, can, isSuperAdmin } from '@/access/roles'

/** Roles that can edit catalog entries (and so attach images to them). */
const catalogEditors = can(['items', 'canCreate'], ['bundles', 'canCreate'], ['bundles', 'canUpdate'])

/**
 * Catalog images. Public read (the storefront shows them). Catalog editors may upload and
 * edit them; only Super Admin may delete, since deleting a file breaks every catalog entry
 * that uses it.
 */
export const Media: CollectionConfig = {
  slug: 'media',
  admin: {
    useAsTitle: 'alt',
  },
  access: {
    read: anyone,
    create: catalogEditors,
    update: catalogEditors,
    delete: isSuperAdmin,
  },
  fields: [
    {
      name: 'alt',
      type: 'text',
      required: true,
    },
  ],
  upload: {
    mimeTypes: ['image/*'],
  },
}

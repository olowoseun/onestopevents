import type { CollectionConfig } from 'payload'

import { anyone, isSuperAdmin } from '@/access/roles'

/**
 * Catalog images. Public read (the storefront shows them); only super_admin manages them,
 * since only super_admin can attach images to Items/Bundles and deleting a file breaks
 * every catalog entry that uses it.
 */
export const Media: CollectionConfig = {
  slug: 'media',
  admin: {
    useAsTitle: 'alt',
  },
  access: {
    read: anyone,
    create: isSuperAdmin,
    update: isSuperAdmin,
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

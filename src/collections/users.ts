import type { Access, CollectionConfig } from 'payload'

import { hasRole, isSuperAdmin, ROLE_LABELS, ROLES, superAdminWriteOnly } from '@/access/roles'

/** super_admin can read/update any user; everyone else only their own account. */
const isSuperAdminOrSelf: Access = ({ req: { user } }) => {
  if (!user) return false
  if (hasRole(user, 'super_admin')) return true
  return { id: { equals: user.id } }
}

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'fullName',
    defaultColumns: ['fullName', 'email', 'role'],
  },
  auth: true,
  access: {
    admin: ({ req: { user } }) => hasRole(user, ...ROLES),
    create: isSuperAdmin,
    read: isSuperAdminOrSelf,
    update: isSuperAdminOrSelf,
    delete: isSuperAdmin,
  },
  hooks: {
    beforeChange: [
      // Bootstrap: the very first account (created via /admin/create-first-user) has no
      // authenticated super_admin to assign its role, so promote it automatically.
      async ({ data, operation, req }) => {
        if (operation !== 'create') return data
        const { totalDocs } = await req.payload.count({ collection: 'users', req })
        return totalDocs === 0 ? { ...data, role: 'super_admin' } : data
      },
    ],
  },
  fields: [
    // Email added by default
    {
      name: 'fullName',
      type: 'text',
      required: true,
    },
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'sales_agent',
      options: ROLES.map((value) => ({ label: ROLE_LABELS[value], value })),
      saveToJWT: true,
      access: superAdminWriteOnly,
      admin: { position: 'sidebar' },
    },
  ],
}

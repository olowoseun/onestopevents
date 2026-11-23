import { validations, type Access, type CollectionConfig, type Where } from 'payload'

import { SUPER_ADMIN_SLUG } from '@/access/permissions'
import { can, hasPermission, isStaffUser, isSuperAdminRequest } from '@/access/roles'
import { relationId } from '@/lib/relations'
import type { User } from '@/payload-types'
import { assertCanAssignRole, ensureSystemRoles } from '@/services/roles'

const canManageUsers = can(['adminSecurity', 'canManageUsers'])

/**
 * Row-level access for reading/updating/deleting users:
 * - Super Admin: anyone;
 * - user managers: anyone except Super Admins (who could otherwise be locked out or taken
 *   over by changing their email/password), plus themselves;
 * - everyone else: their own account only (`selfOnly`).
 */
const manageableUsers =
  (selfOnly: boolean): Access =>
  async ({ req }) => {
    const { user } = req
    if (!user) return false
    if (await isSuperAdminRequest(req)) return true
    const self: Where = { id: { equals: user.id } }
    if (await hasPermission(req, 'adminSecurity', 'canManageUsers')) {
      return { or: [self, { 'role.slug': { not_equals: SUPER_ADMIN_SLUG } }] }
    }
    return selfOnly ? self : false
  }

/** True while the users table is empty, i.e. while creating the very first account. */
const isFirstUser = async (req: Parameters<Access>[0]['req']): Promise<boolean> =>
  (await req.payload.count({ collection: 'users', req, overrideAccess: true })).totalDocs === 0

export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'fullName',
    defaultColumns: ['fullName', 'email', 'role'],
    group: 'Admin & Security',
  },
  // Populate `role` on `req.user`, so permission checks read the matrix without a query.
  auth: { depth: 1 },
  access: {
    admin: ({ req: { user } }) => isStaffUser(user),
    create: canManageUsers,
    read: manageableUsers(true),
    update: manageableUsers(true),
    delete: manageableUsers(false),
  },
  hooks: {
    beforeValidate: [
      // Bootstrap: the very first account (created via /admin/create-first-user) has nobody to
      // assign its role, so create the system roles if needed and make it a Super Admin.
      async ({ data, operation, req }) => {
        if (operation !== 'create' || !(await isFirstUser(req))) return data
        const roles = await ensureSystemRoles(req.payload, { req })
        return { ...data, role: roles.get(SUPER_ADMIN_SLUG) }
      },
    ],
    beforeChange: [
      async ({ data, operation, originalDoc, req }) => {
        // Users without `canManageUsers` have `role` dropped by field access; for managers,
        // only Super Admins may hand out the Super Admin role.
        const original = operation === 'update' ? (originalDoc as User | undefined) : undefined
        const changed =
          data.role !== undefined && relationId(data.role) !== relationId(original?.role)
        if (changed && (await hasPermission(req, 'adminSecurity', 'canManageUsers'))) {
          await assertCanAssignRole(req, data.role)
        }
        return data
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
      type: 'relationship',
      relationTo: 'roles',
      required: true,
      hasMany: false,
      maxDepth: 2,
      index: true,
      saveToJWT: true,
      access: { create: canManageUsers, update: canManageUsers },
      // The first account may be submitted without a role: the bootstrap hook assigns one.
      validate: async (value, args) => {
        if (value == null && args.operation === 'create' && (await isFirstUser(args.req))) {
          return true
        }
        return validations.relationship(value, args)
      },
      admin: {
        position: 'sidebar',
        description: 'Controls what this user can do. Manage roles under Admin & Security → Roles.',
      },
    },
  ],
}
